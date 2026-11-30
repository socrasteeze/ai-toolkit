# Fork-only. Resume copies an un-numbered final to the step-numbered name
# before a later save() overwrites it. See FORK_NOTES.md.

import json
import os
import re
import shutil
from collections import OrderedDict

import torch
import yaml

from toolkit.metadata import load_metadata_from_safetensors
from toolkit.print import print_acc

# save() uses _ + 9 digits. run_LoRA is not a step; run_000003000 is.
_NUMBERED_STEP = re.compile(r'_\d{9}$')
_CHECKPOINT_EXTS = ('.safetensors', '.pt')
_ORDERED_DICT_TAG = 'tag:yaml.org,2002:python/object/apply:collections.OrderedDict'


class _AitkMetaLoader(yaml.SafeLoader):
    pass


def _construct_ordered_dict(loader, node):
    # yaml.dump(OrderedDict) emits this tag. SafeLoader and FullLoader both reject it.
    args = loader.construct_sequence(node, deep=True)
    if len(args) == 1 and isinstance(args[0], list):
        return OrderedDict(args[0])
    return OrderedDict(args)


_AitkMetaLoader.add_constructor(_ORDERED_DICT_TAG, _construct_ordered_dict)


def load_aitk_meta(path):
    """Read aitk_meta.yaml. Accepts a plain mapping or an OrderedDict dump."""
    with open(path, 'r') as handle:
        meta = yaml.load(handle, Loader=_AitkMetaLoader)
    return meta if isinstance(meta, dict) else None


def _norm(path):
    return os.path.normcase(os.path.normpath(os.path.abspath(path)))


def _same_file(a, b):
    if not a or not b:
        return False
    return _norm(a) == _norm(b)


def _stem(path):
    if os.path.isdir(path):
        return os.path.basename(os.path.normpath(path))
    return os.path.splitext(os.path.basename(path))[0]


def _usable_step(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, float) and value.is_integer() and value >= 0:
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


def _step_from_meta(meta):
    if not isinstance(meta, dict):
        return None
    info = meta.get('training_info')
    if isinstance(info, str):
        try:
            info = json.loads(info)
        except (TypeError, ValueError):
            info = None
    if isinstance(info, dict):
        step = _usable_step(info.get('step'))
        if step is not None:
            return step
    return _usable_step(meta.get('step'))


def _checkpoint_step(path):
    """Step stored on the checkpoint. None when metadata has no usable step."""
    if os.path.isdir(path):
        meta_path = os.path.join(path, 'aitk_meta.yaml')
        if not os.path.isfile(meta_path):
            return None
        try:
            meta = load_aitk_meta(meta_path)
        except (OSError, yaml.YAMLError):
            return None
        return _step_from_meta(meta)
    lower = path.lower()
    if lower.endswith('.safetensors'):
        return _step_from_meta(load_metadata_from_safetensors(path))
    if lower.endswith('.pt'):
        data = None
        try:
            data = torch.load(path, map_location='cpu', weights_only=True)
        except TypeError:
            try:
                data = torch.load(path, map_location='cpu')
            except Exception:
                return None
        except Exception:
            try:
                data = torch.load(path, map_location='cpu', weights_only=False)
            except Exception:
                return None
        return _step_from_meta(data)
    return None


def is_unnumbered_final(path, save_root):
    """True when path is this job's un-numbered checkpoint directly in save_root.

    A numbered save ends with _ and nine digits before the extension, or as the
    folder suffix. ``run_LoRA.safetensors`` is un-numbered.
    ``run_000003000.safetensors`` is numbered. Sidecars and files outside
    save_root are not finals.
    """
    if not path or not save_root or not os.path.exists(path):
        return False
    path = os.path.abspath(path)
    save_root = os.path.abspath(save_root)
    if os.path.normcase(os.path.dirname(path)) != os.path.normcase(save_root):
        return False
    if os.path.isfile(path):
        if not path.lower().endswith(_CHECKPOINT_EXTS):
            return False
    elif not os.path.isdir(path):
        return False
    return _NUMBERED_STEP.search(_stem(path)) is None


def numbered_save_path(path, step):
    """``run.safetensors`` -> ``run_000003000.safetensors``. Same padding as save()."""
    step_num = f"_{str(int(step)).zfill(9)}"
    if os.path.isdir(path):
        parent = os.path.dirname(os.path.abspath(path))
        name = os.path.basename(os.path.normpath(path))
        return os.path.join(parent, name + step_num)
    base, ext = os.path.splitext(path)
    return f"{base}{step_num}{ext}"


def _sidecar_dest(sidecar_path, stem, step):
    name = os.path.basename(sidecar_path)
    prefix = stem + '.'
    if not name.startswith(prefix):
        return None
    step_num = f"_{str(int(step)).zfill(9)}"
    # run.swarm.json -> run_000003000.swarm.json; run.yaml -> run_000003000.yaml
    new_name = stem + step_num + name[len(stem):]
    return os.path.join(os.path.dirname(sidecar_path), new_name)


def _matching_sidecars(path):
    """Same-stem siblings (``run.yaml``, ``run.swarm.json``). Not the checkpoint,
    not another .safetensors/.pt, and not the job-level config.yaml or optimizer.pt.
    """
    stem = _stem(path)
    prefix = stem + '.'
    parent = os.path.dirname(os.path.abspath(path))
    found = []
    try:
        names = os.listdir(parent)
    except OSError:
        return found
    source = _norm(path)
    for name in names:
        if not name.startswith(prefix):
            continue
        lower = name.lower()
        if lower == 'config.yaml' or lower == 'optimizer.pt':
            continue
        if lower.endswith(_CHECKPOINT_EXTS):
            continue
        full = os.path.join(parent, name)
        if not os.path.isfile(full) or _norm(full) == source:
            continue
        found.append(full)
    return found


def archive_unnumbered_final(path, save_root, skip_path=None, is_main_process=True):
    """Copy an un-numbered final to the step-numbered name. Leave the original.

    save() with no step writes ``{name}.safetensors`` (or ``.pt``, a diffusers
    folder, or a suffixed name such as ``{name}_LoRA``). The next extended run
    saves that same path and would overwrite the step-N weights. Copy first so
    resume can still load the un-numbered file.

    The copy is a normal step save. ``clean_up_saves()`` keeps only the newest
    ``max_step_saves_to_keep`` files by ctime and is not special-cased here, so
    a small keep count can prune this archived file on a later save in the
    extended run, the same as any other step save.

    Only the main process should call this (``is_main_process=False`` no-ops).
    Skips a path outside save_root, an already-numbered save, ``skip_path``
    (a config ``pretrained_lora_path``), a destination that already exists, and
    a checkpoint whose metadata has no usable step. Matching same-stem sidecars
    are copied the same way, each skipped when its own destination exists.
    Optimizer state is not step-numbered and is not copied.
    """
    if not is_main_process:
        return None
    if not path or not save_root:
        return None
    if skip_path and _same_file(path, skip_path):
        return None
    if not is_unnumbered_final(path, save_root):
        return None

    step = _checkpoint_step(path)
    if step is None:
        print_acc(f"Skip archive of {os.path.basename(path)}: no step in metadata")
        return None

    dest = numbered_save_path(path, step)
    copied = None
    if os.path.exists(dest):
        print_acc(
            f"Skip archive of {os.path.basename(path)}: {os.path.basename(dest)} already exists"
        )
    else:
        if os.path.isdir(path):
            shutil.copytree(path, dest)
        else:
            shutil.copy2(path, dest)
        copied = dest
        print_acc(
            f"Archived un-numbered final {os.path.basename(path)} "
            f"to {os.path.basename(dest)} (step {step})"
        )

    for sidecar in _matching_sidecars(path):
        side_dest = _sidecar_dest(sidecar, _stem(path), step)
        if side_dest is None or _same_file(side_dest, dest):
            continue
        if os.path.exists(side_dest):
            print_acc(
                f"Skip archive of {os.path.basename(sidecar)}: "
                f"{os.path.basename(side_dest)} already exists"
            )
            continue
        shutil.copy2(sidecar, side_dest)
        print_acc(
            f"Archived sidecar {os.path.basename(sidecar)} to {os.path.basename(side_dest)}"
        )
    return copied
