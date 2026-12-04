# Training profiles: `performance` vs `background` vs `laptop16gb`

The Anima presets in `presets/` ship in two desktop profiles (spec
`ANIMA_INTEGRATION_SPEC.md` Workstream C — Anima is the only arch with a
`performance`/`background` pair; the other archs ship a single recipe plus, where
one exists, a `_laptop16gb` memory profile), plus a third tier added 2026-07-28 for
a 16 GB laptop GPU. Hardware tuning lives only in these preset files — never in
model classes.

**Both original profiles assume the 32 GB desktop RTX 5090.** On a 16 GB card the
two-profile framing collapses: `background` becomes the *performance* option and
`performance`/`5090_fast` are simply out of reach. That is what the third tier is for.

## `performance`

Tuned for the full RTX 5090: bf16, no quantization (Anima 2B / Klein 4B / SDXL),
batch size sized to use most of the 32 GB. Use when the machine is dedicated to
the run.

Krea 2 on the 5090: `krea2_5090_char_lora` (added 2026-10-11) is the one Krea 2
preset here that runs the 12B transformer **unquantized** (bf16, ~26 GB of weights) at
1024 only, rank 32/32 @ 1e-4 adamw8bit, EMA 0.98, 1800 steps for ~30 images (community
table: 20 ~1500 / 30 ~1800 / 50 ~2500 / 100 ~3500, carried as `meta.step_table` so the
Step Suggestion panel follows it when this preset is loaded). Its values are community-reported,
not fork-measured, and the 32 GB fit is unverified - if it OOMs, re-enable `quantize`
(qfloat8) or layer offloading first.

## `background` (default for Anima/SDXL)

Deliberately leaves headroom for concurrent desktop use: batch 1 with gradient
accumulation 2 (same effective batch as `performance`), latent + text-embed
caching on, `low_vram` so idle components park on CPU. Expect roughly 2–3× the
wall-clock of `performance`.

Switching mid-project is safe: profiles only change batch/accumulation/caching/
placement, not the training math — resume from the latest checkpoint with the
other preset if you need the machine back (or a faster finish).

## Measured VRAM — Anima 2B `background` (gate C, 2026-07-12)

Live 120-step run of `presets/anima_background_gen_lora.json` settings
(res [512, 768, 1024] buckets, batch 1 + accum 4, caching on, low_vram,
*measured before the 2026-07-29 effective-batch reduction — the preset now ships
accum 2, which only lowers these figures*,
1024×1024/30-step preview sampling) on the 5090, sampled every 2 s via
nvidia-smi (total GPU memory, including the ~2.6 GB desktop baseline):

| phase | VRAM | % of 32 GB |
|---|---|---|
| steady-state training (median) | 9.9 GB | 30% |
| steady-state training (p95) | 10.7 GB | 33% |
| peak (1024×1024 sample generation) | 14.1 GB | 43% |

**Target ≤60–70% (19.6–22.9 GB): PASS** — worst case leaves ~18 GB free for
desktop use. Wall-clock: ~2.6 s per accumulated step (120 steps in 5:07,
caches warm).

## `laptop16gb` (added 2026-07-28)

Second machine: RTX 5080 Laptop (16 GB, ~15.9 GB usable), Core Ultra 9 275HX,
96 GB system RAM, native Windows. Presets: `anima_laptop_gen_lora`,
`flux_laptop_gen_lora`, `sdxl_laptop_char_lora`,
`illxl_laptop_char_lora`, `krea2_laptop_automagic_char_lora`
(added 2026-07-29; parent is `krea2_16gb_automagic_char_lora`, which already targeted 16 GB —
the laptop variant adds RAM-served latents, 768 preview sampling and the
sqlite poll throttle, and changes no recipe value), and
`krea2_laptop_adamw_char_lora` (added 2026-09-19; parent is the field-proven
`krea2_char_lora`), and `krea2_laptop_char_lora` (added 2026-12-04; the 5090
character LoRA shape at 768, qfloat8, layer offload 45% transformer / 100% text
encoder, compile off, measured ~4.86 s/it and about 15.0 GB on this laptop).
That adamw file carries a SECOND deliberate exception to the
inherit-everything rule below: **resolution 512 against its parent's 1024**. Both are
resolutions Krea 2 was actually trained at, so it is a different legitimate recipe
rather than a degraded one — but it is not the resolution the field runs used, and the
preset says so in place. 1024 is the faithful reproduction if the card holds it.

Klein 9B on the laptop: `k9b_laptop_char_lora` (added 2026-10-12) is the
first Klein preset for this tier. It keeps `k9b_char_lora`'s recipe unchanged
(1e-4 adamw8bit, sigmoid, batch 1 x accum 1) except rank, raised to 32/32 (v1.1: matches the operator's earlier
9B runs and BFL's complex-subject guidance; not compared against 16 at 1024), and trains at **1024 only** - the parent's
768 bucket is dropped, a third deliberate exception to the inherit-everything rule. Memory:
quantize + quantize_te (qfloat8, rewritten to torchao float8 by layer_offloading), low_vram,
layer offloading TE 100% / transformer 80%, cached text embeddings with the TE unloaded,
RAM-served latents, sampling off by default (1024 [trigger] prompts pre-set). These are
COMMUNITY-DERIVED 16 GB settings (ostris #653/#669), not measured on the laptop; the fork's
only laptop Klein record is an OOM without offloading. OOM order: sampling off -> transformer
offload 1.0 -> cache_latents false -> 768 last. Set Windows' CUDA Sysmem Fallback Policy to
Prefer No Sysmem Fallback so a near-ceiling run errors instead of spilling. Its
`meta.step_table` is the existing 9B rule (60/image, 1000-2500) written out, so the panel's
numbers match the parent's. The batch plan treats batch 1 as an unmeasured attempt when
layer_offloading is on (`batchAdvisor.ts`); without offloading Klein stays OOM on this tier.
Its LoKr twin `k9b_laptop_char_lokr` (2026-10-12) is the same setup with lokr / full rank /
factor 8 (linear 32/32 + conv 16/16, ignored under full rank) at LR 5e-5 - community-derived,
unmeasured; factor 4 trades memory for likeness, factor 16 is the OOM step.

**Every recipe value is inherited unchanged from the parent preset, with TWO exceptions:
effective batch on the SDXL-family presets** (lever 4 below — `sdxl_laptop_char_lora`
and `illxl_laptop_char_lora` run batch 1 + `gradient_accumulation: 2` where
their desktop parents are effective batch 1). That exception is deliberate: it moves those
presets INTO agreement with the advisor, which recommends batch 2 for SDXL/SD1.5/Illustrious/
Pony. Corrected 2026-09-11 — the unqualified claim contradicted lever 4 in this same
document. **The second exception is `krea2_laptop_adamw_char_lora`'s 512 resolution**
(2026-09-19), described above. Otherwise these files change only how a run fits in memory
and how it feeds the GPU.
LoRA weights stay interchangeable with the desktop profiles; note that resuming across the two
SDXL-family profiles changes effective batch mid-run, so exposure per step changes with it.
The four levers:

1. **`cache_latents: true` alongside `cache_latents_to_disk: true`** — latents are
   written once and then served from RAM. Disk-only caching re-reads *and deep-copies*
   every latent from disk on every fetch, every step (`toolkit/dataloader_mixins.py
   get_latent`). This matters more here than on the desktop because `num_workers` is
   hardcoded to 0 on native Windows (`toolkit/data_loader.py`), so every disk read is
   serialized with GPU compute. The 96 GB pool is what makes a resident cache free.
2. **`low_vram: true`** — parks idle components on CPU. Generic to all archs
   (`toolkit/stable_diffusion_model.py:199`), not just the low-VRAM-first ones.
   `flux_24gb_gen_lora` leaves it unset, which is the single biggest gap for this card.
3. **Preview sampling at 768** (flux/anima) — on the gate-C run above, the *peak* was
   sample generation (14.1 GB), not the training loop (9.9–10.7 GB). Sampling is the
   binding constraint on 16 GB. SDXL-family presets keep 1024 sampling: it is their
   native resolution and cheap relative to the flux-family models.
4. **Batch discipline on SDXL/Illustrious** — batch 1 + `gradient_accumulation: 2`,
   trading wall-clock for VRAM. As of 2026-07-29 the advisor also recommends **batch 2**
   for vanilla SDXL/SD1.5/Illustrious/Pony (`ui/src/utils/stepSuggestion.ts`), so preset
   and advisor now agree on effective batch; the advisor still has no VRAM awareness at
   all, so on this machine reach that effective batch through accumulation rather than
   batch size. Its rank/alpha/LR/scheduler buttons are hardware-independent and safe.
   The drop from effective batch 4 to 2 was an overfitting fix, not a VRAM one — see
   PLAN.md's 2026-07-29 entry: the step suggestion divides by effective batch, and at 4
   the quotient falls under the arch step floor on small/medium datasets and is clamped
   back up, inflating real per-image exposure 2–3× past target.

**Status: NOT MEASURED.** No run has been made on the 16 GB machine — every number
above is either a 32 GB measurement or an inference from config values. The gate-C
figures suggest Anima has roughly 4 GB of headroom here, and that FLUX.1-dev (12B
params, fp8) is the genuinely risky one. Documented OOM fallback order, in each
preset's `meta.description`: drop training resolution first, then `layer_offloading`
(see `krea2_16gb_automagic_char_lora` for the pattern; note it silently rewrites `qfloat8` →
`float8`, `toolkit/config_modules.py:721`), and change batch/accum last since that
changes the recipe rather than the profile.
