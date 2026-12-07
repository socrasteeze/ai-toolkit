"""Opt-in fixed-timestep validation loss.

Train loss on a flow-matching step is mostly whichever timestep that step drew.
This replays one frozen set of cached latents, text-encoder embeddings, noise,
and timesteps under ``torch.no_grad`` and logs the mean as ``loss/val``.

Weights are the EMA shadow when EMA is on, because ``save()`` copies that shadow
in before writing the checkpoint. Otherwise the live weights are used. The LoRA
multiplier is 1, the same value the checkpoint is saved with.

Cached latents and cached text embeddings are required. The text encoder is
never loaded or moved for this pass. A missing cache, or an out-of-memory
forward, disables the pass for the rest of the run and leaves training going.
"""

from __future__ import annotations

import random
import time
from types import SimpleNamespace
from typing import Iterable, List, Optional, Sequence

import numpy as np
import torch

from toolkit.models.base_model import BlankNetwork
from toolkit.print import print_acc
from toolkit.samplers.custom_flowmatch_sampler import calculate_shift
from toolkit.train_tools import get_torch_dtype


SHIFT_TYPES = ("shift", "flux_shift", "lumina2_shift")
_ELEMENT_LOSSES = ("mse", "mae", "pseudo_huber")


class FixedValLossConfig:
    def __init__(self, raw=None):
        raw = raw if isinstance(raw, dict) else {}
        self.enabled = bool(raw.get("enabled", False))
        every = raw.get("every", None)
        self.every = None if every is None else int(every)
        self.num_images = max(1, int(raw.get("num_images", 8)))
        self.num_timesteps = max(1, int(raw.get("num_timesteps", 5)))
        timesteps = raw.get("timesteps", None)
        self.timesteps = None if timesteps is None else [float(t) for t in timesteps]
        self.seed = int(raw.get("seed", 42))


class rng_guard:
    """Put the training RNG streams back how they were, including on error."""

    def __enter__(self):
        self._py = random.getstate()
        self._np = np.random.get_state()
        self._torch = torch.get_rng_state()
        self._cuda = torch.cuda.get_rng_state_all() if torch.cuda.is_available() else None
        return self

    def __exit__(self, exc_type, exc, tb):
        random.setstate(self._py)
        np.random.set_state(self._np)
        torch.set_rng_state(self._torch)
        if self._cuda is not None:
            torch.cuda.set_rng_state_all(self._cuda)
        return False


def even_indices(n: int, k: int) -> List[int]:
    if n <= 0 or k <= 0:
        return []
    if k >= n:
        return list(range(n))
    if k == 1:
        return [0]
    return [int(i * (n - 1) / (k - 1)) for i in range(k)]


def fixed_noise(shape: Sequence[int], seed: int, dtype=torch.float32) -> torch.Tensor:
    generator = torch.Generator(device="cpu")
    generator.manual_seed(int(seed))
    return torch.randn(tuple(shape), generator=generator, dtype=dtype)


def flow_add_noise(latents: torch.Tensor, noise: torch.Tensor, timestep: torch.Tensor) -> torch.Tensor:
    """Same mix ``CustomFlowMatchEulerDiscreteScheduler.add_noise`` uses."""
    t = (timestep.to(dtype=latents.dtype) / 1000.0)
    while t.ndim < latents.ndim:
        t = t.unsqueeze(-1)
    return (1.0 - t) * latents + t * noise


def choose_records(records: Iterable[tuple], n: int) -> List[str]:
    """Stable subset: drop flips, regs, and duplicate paths, then sort."""
    seen = set()
    kept = []
    for path, flip, reg in records:
        if flip or reg or path in seen:
            continue
        seen.add(path)
        kept.append(path)
    kept.sort()
    return kept[: max(0, int(n))]


def train_patch_size(sd) -> int:
    patch_size = 1
    if getattr(sd, "is_flux", False) or "flex" in (getattr(sd, "arch", None) or ""):
        patch_size = 2
    elif isinstance(getattr(sd, "patch_size", None), int):
        patch_size = int(sd.patch_size)
    else:
        unet = getattr(sd, "unet", None)
        cfg = getattr(unet, "config", None)
        raw = getattr(cfg, "patch_size", None) if cfg is not None else None
        if isinstance(raw, (list, tuple)) and raw:
            patch_size = int(raw[0])
        elif isinstance(raw, int):
            patch_size = int(raw)
    return max(1, patch_size)


def _shifted_schedule(scheduler, n: int, latent: torch.Tensor, patch_size: int) -> torch.Tensor:
    # Mirrors CustomFlowMatchEulerDiscreteScheduler.set_train_timesteps for the
    # shift types. Those branches are deterministic; sigmoid is not, and is
    # handled by the linear support instead.
    hi = scheduler._sigma_to_t(scheduler.sigma_max)
    lo = scheduler._sigma_to_t(scheduler.sigma_min)
    grid = np.linspace(hi, lo, n)
    sigmas = grid / float(scheduler.config.num_train_timesteps)
    if scheduler.config.use_dynamic_shifting:
        height = int(latent.shape[-2])
        width = int(latent.shape[-1])
        image_seq_len = (height * width) // (patch_size ** 2)
        mu = calculate_shift(
            image_seq_len,
            scheduler.config.get("base_image_seq_len", 256),
            scheduler.config.get("max_image_seq_len", 4096),
            scheduler.config.get("base_shift", 0.5),
            scheduler.config.get("max_shift", 1.16),
        )
        shifted = scheduler.time_shift(float(mu), 1.0, torch.tensor(sigmas, dtype=torch.float32))
        sigmas = shifted.detach().float().cpu().numpy()
    else:
        shift = float(scheduler.shift)
        sigmas = shift * sigmas / (1.0 + (shift - 1.0) * sigmas)
    if getattr(scheduler.config, "shift_terminal", None):
        stretched = scheduler.stretch_shift_to_terminal(torch.tensor(sigmas, dtype=torch.float32))
        sigmas = stretched.detach().float().cpu().numpy()
    return torch.tensor(sigmas * float(scheduler.config.num_train_timesteps), dtype=torch.float32)


def schedule_timesteps(
    scheduler,
    timestep_type: str,
    num_points: int,
    latent: torch.Tensor,
    patch_size: int,
    num_train_timesteps: int,
    explicit: Optional[Sequence[float]],
) -> torch.Tensor:
    if explicit:
        return torch.tensor([float(t) for t in explicit], dtype=torch.float32)
    n = max(1, int(num_train_timesteps))
    if timestep_type in SHIFT_TYPES and scheduler is not None and hasattr(scheduler, "time_shift"):
        full = _shifted_schedule(scheduler, n, latent, patch_size)
    else:
        # linear, weighted, and sigmoid training all draw from this support.
        # sigmoid's draw is random; the val grid is the even spread so the
        # line does not move when the training RNG does.
        full = torch.linspace(1000, 1, n)
    idx = even_indices(int(full.shape[0]), int(num_points))
    return full[idx].float().cpu().contiguous()


def pair_loss(pred: torch.Tensor, target: torch.Tensor, loss_type: str) -> torch.Tensor:
    pred = pred.float()
    target = target.float()
    if loss_type == "mae":
        return torch.nn.functional.l1_loss(pred, target)
    if loss_type == "pseudo_huber":
        diff = pred - target
        c = 0.01
        return (torch.sqrt(diff.pow(2) + c * c) - c).mean()
    return torch.nn.functional.mse_loss(pred, target)


def aggregate_metrics(per_item: List[List[float]]) -> dict:
    """``loss/val`` is the mean of every image/timestep pair. ``loss/val_t{i}`` is the mean at that grid index."""
    flat = [v for row in per_item for v in row]
    metrics = {"loss/val": float(sum(flat) / len(flat))}
    width = max(len(row) for row in per_item)
    for i in range(width):
        col = [row[i] for row in per_item if i < len(row)]
        metrics[f"loss/val_t{i}"] = float(sum(col) / len(col))
    return metrics


def _as_batch(latent: torch.Tensor) -> torch.Tensor:
    if latent.ndim == 3:
        return latent.unsqueeze(0)
    if latent.ndim >= 4 and latent.shape[0] != 1:
        return latent[:1]
    return latent


def _datasets_of(loader):
    dataset = getattr(loader, "dataset", None)
    if dataset is None:
        return []
    nested = getattr(dataset, "datasets", None)
    if nested is not None:
        return list(nested)
    return [dataset]


def _iter_records(process):
    loader = getattr(process, "data_loader", None)
    if loader is None:
        return
    for dataset in _datasets_of(loader):
        file_list = getattr(dataset, "file_list", None)
        if file_list is None or not hasattr(file_list, "get_rid"):
            continue
        latents_cached = bool(file_list.shared.get("is_latent_cached")) or bool(
            getattr(dataset, "is_caching_latents", False)
        )
        text_cached = bool(getattr(file_list, "te_cached", False)) or bool(
            getattr(dataset, "is_caching_text_embeddings", False)
        )
        if not latents_cached or not text_cached:
            continue
        for pos in range(len(file_list)):
            rid = file_list.get_rid(pos)
            flip = bool(file_list.flip_x[rid] or file_list.flip_y[rid])
            reg = bool(getattr(file_list.config(rid), "is_reg", False))
            yield file_list.path(rid), flip, reg, dataset, pos


def _load_item(dataset, pos, cfg: FixedValLossConfig, ordinal: int, scheduler, timestep_type, patch_size, num_train):
    from toolkit.prompt_utils import PromptEmbeds

    item = dataset.file_list[pos]
    if not getattr(item, "is_latent_cached", False) or not getattr(item, "is_text_embedding_cached", False):
        return None
    embed_path = item.get_text_embedding_path()
    latent = item.get_latent()
    if latent is None or not hasattr(latent, "shape"):
        return None
    latent = _as_batch(latent.detach().float().cpu())
    if latent.ndim < 4:
        return None
    embeds = PromptEmbeds.load(embed_path).detach()
    timesteps = schedule_timesteps(
        scheduler,
        timestep_type,
        cfg.num_timesteps,
        latent,
        patch_size,
        num_train,
        cfg.timesteps,
    )
    noise = fixed_noise(latent.shape, cfg.seed + ordinal)
    if not getattr(item, "is_caching_to_memory", False):
        item.cleanup_latent()
        item.cleanup_text_embedding()
    return SimpleNamespace(latent=latent, noise=noise, embeds=embeds, timesteps=timesteps)


def _build_cache(process, cfg: FixedValLossConfig):
    records = list(_iter_records(process))
    if not records:
        return []
    chosen = set(choose_records(((path, flip, reg) for path, flip, reg, _ds, _pos in records), cfg.num_images))
    scheduler = process.sd.noise_scheduler
    timestep_type = process.train_config.timestep_type
    patch_size = train_patch_size(process.sd)
    num_train = int(process.train_config.num_train_timesteps)
    loaded = []
    ordinal = 0
    # records were not sorted; walk the chosen paths in the same order choose_records returns
    order = {path: i for i, path in enumerate(sorted(chosen))}
    pending = []
    seen = set()
    for path, flip, reg, dataset, pos in records:
        if path not in chosen or path in seen or flip or reg:
            continue
        seen.add(path)
        pending.append((order[path], dataset, pos))
    pending.sort(key=lambda row: row[0])
    for _index, dataset, pos in pending:
        try:
            built = _load_item(dataset, pos, cfg, ordinal, scheduler, timestep_type, patch_size, num_train)
        except Exception:
            built = None
        if built is None:
            continue
        loaded.append(built)
        ordinal += 1
        if len(loaded) >= cfg.num_images:
            break
    return loaded


def _loss_target(sd, noise, latents, timesteps):
    batch = SimpleNamespace(latents=latents)
    if hasattr(sd, "get_loss_target"):
        return sd.get_loss_target(noise=noise, batch=batch, timesteps=timesteps).detach()
    if getattr(sd, "is_flow_matching", False):
        return (noise - latents).detach()
    if getattr(sd, "prediction_type", None) == "v_prediction":
        return sd.noise_scheduler.get_velocity(latents, noise, timesteps)
    return noise


def _disable(process, message: str) -> bool:
    process._fixed_val_disabled = True
    print_acc(message)
    return False


def _oom(exc: BaseException) -> bool:
    text = str(exc).lower()
    return "out of memory" in text or isinstance(exc, torch.cuda.OutOfMemoryError)


def run_fixed_validation(process, step: int) -> bool:
    """Log ``loss/val`` at ``step``. Returns True when a value was logged."""
    cfg = getattr(process.train_config, "fixed_val_loss", None)
    if cfg is None or not cfg.enabled or getattr(process, "_fixed_val_disabled", False):
        return False
    accelerator = getattr(process, "accelerator", None)
    if accelerator is not None and not accelerator.is_main_process:
        return False
    if getattr(process.sd, "is_llm", False):
        return _disable(process, "Fixed val loss skipped: text models have no flow-matching timestep. Training continues.")

    try:
        with rng_guard():
            return _run_fixed_validation(process, cfg, step)
    except Exception as exc:
        if _oom(exc):
            return _disable(
                process,
                "Fixed val loss disabled for this run: not enough memory for the extra forward. "
                "Training continues. low_vram and layer offload are the usual cause.",
            )
        return _disable(
            process,
            f"Fixed val loss disabled for this run after {type(exc).__name__}: {exc}. Training continues.",
        )


def _run_fixed_validation(process, cfg: FixedValLossConfig, step: int) -> bool:
    sd = process.sd
    if getattr(process, "_fixed_val_cache", None) is None:
        cache = _build_cache(process, cfg)
        if not cache:
            return _disable(
                process,
                "Fixed val loss skipped: it needs cached latents and cached text embeddings, "
                "and does not reload the text encoder. Leaving it off for this run.",
            )
        process._fixed_val_cache = cache
        if cfg.num_images > len(cache):
            print_acc(f"Fixed val loss is using {len(cache)} cached images; {cfg.num_images} were requested.")

    cache = process._fixed_val_cache
    loss_type = process.train_config.loss_type
    if loss_type not in _ELEMENT_LOSSES:
        if not getattr(process, "_fixed_val_loss_type_noted", False):
            print_acc(f"Fixed val loss uses mse; loss_type {loss_type} is not replayed on this pass.")
            process._fixed_val_loss_type_noted = True
        loss_type = "mse"
    pred_scaler = float(getattr(process.train_config, "pred_scaler", 1.0) or 1.0)
    device = process.device_torch
    dtype = get_torch_dtype(process.train_config.dtype)
    network = process.network if process.network is not None else BlankNetwork()
    start_multiplier = network.multiplier
    was_training = bool(sd.unet.training) if sd.unet is not None else False
    use_ema = process.ema is not None
    if getattr(process.model_config, "compile", False) and not getattr(process, "_fixed_val_noted", False):
        print_acc("Fixed val loss: the first pass can compile a separate eval graph.")
        process._fixed_val_noted = True

    started = time.perf_counter()
    per_item: List[List[float]] = []
    try:
        network.multiplier = 1.0
        if sd.unet is not None:
            sd.unet.eval()
        if use_ema:
            process.ema.eval()
        with torch.no_grad(), network:
            for item in cache:
                row = []
                latent = item.latent.to(device, dtype=dtype)
                noise = item.noise.to(device, dtype=dtype)
                for timestep in item.timesteps:
                    t = timestep.to(device=device, dtype=torch.float32).view(1)
                    noisy = sd.add_noise(latent, noise, t)
                    embeds = item.embeds.clone().to(device, dtype=dtype)
                    pred = sd.predict_noise(
                        latents=noisy,
                        conditional_embeddings=embeds,
                        timestep=t,
                        guidance_scale=1.0,
                        guidance_embedding_scale=process.train_config.cfg_scale,
                        bypass_guidance_embedding=process.train_config.bypass_guidance_embedding,
                    )
                    if pred_scaler != 1.0:
                        pred = pred * pred_scaler
                    target = _loss_target(sd, noise, latent, t)
                    value = pair_loss(pred, target, loss_type)
                    try:
                        value = sd.scale_loss(value)
                    except Exception:
                        pass
                    row.append(float(value.detach().float().mean()))
                    del noisy, embeds, pred, target, value, t
                per_item.append(row)
                del latent, noise
    finally:
        network.multiplier = start_multiplier
        if use_ema:
            process.ema.train()
        if was_training and sd.unet is not None:
            sd.unet.train()

    if not per_item:
        return False
    metrics = aggregate_metrics(per_item)
    for key, value in metrics.items():
        process.logger.log({key: value})
    elapsed = time.perf_counter() - started
    weights = "ema" if use_ema else "live"
    print_acc(
        f"Fixed val loss {metrics['loss/val']:.4f} at step {step} "
        f"({len(per_item)} images, {len(per_item[0])} timesteps, {weights}, {elapsed:.1f}s)"
    )
    return True
