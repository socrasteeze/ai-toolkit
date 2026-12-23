'use client';
// Fork-only component (see FORK_NOTES.md). Inline guidance under the Optimizer select
// on the new-job form, shown only when an Automagic-family optimizer is selected —
// these optimizers reinterpret the surrounding fields (LR becomes a launch point, no
// scheduler is needed, weight decay defaults differ) and their most important knobs
// (optimizer_params.min_lr/max_lr) have no UI field anywhere, so without this hint the
// form silently misleads. Guidance sourced from the optimizer author's own docstrings
// (toolkit/optimizers/automagic3.py) — see PLAN.md's Automagic v3 research entry.

import { JobConfig } from '@/types';

type Props = {
  jobConfig: JobConfig;
  setJobConfig: (value: any, key: string) => void;
};

export default function OptimizerHint({ jobConfig, setJobConfig }: Props) {
  const train = jobConfig.config.process[0].train;
  const optimizer = (train.optimizer || '').toLowerCase();
  const params = (train.optimizer_params || {}) as { [key: string]: any };

  if (!optimizer.startsWith('automagic')) {
    // min_lr/max_lr are Automagic-only kwargs. Switching the optimizer away from an
    // *_automagic preset leaves them behind and the optimizer constructor rejects them
    // (e.g. "AdamW8bit.__init__() got an unexpected keyword argument 'min_lr'").
    if (params.min_lr === undefined && params.max_lr === undefined) return null;
    return (
      <div className="text-xs pt-1">
        <div className="rounded-md bg-red-950/60 border border-red-800 px-2 py-1.5 text-red-200">
          <span className="font-semibold">Leftover Automagic params:</span> optimizer_params has min_lr/max_lr, which
          only Automagic accepts. This config will fail to start.{' '}
          <button
            type="button"
            className="text-blue-400 hover:text-blue-300 underline"
            onClick={() => {
              const { min_lr, max_lr, ...rest } = params;
              setJobConfig(rest, 'config.process[0].train.optimizer_params');
            }}
          >
            Remove them
          </button>
        </div>
      </div>
    );
  }
  // gradient_accumulation_steps is legacy (no UI field, config-import only) but still
  // reachable via an imported config, so it's read defensively off the raw object.
  const gradAccum = (train as any).gradient_accumulation;
  const gradAccumSteps = (train as any).gradient_accumulation_steps;
  const isAccumulating = gradAccum > 1 || gradAccumSteps > 1 || gradAccumSteps === -1;
  const isFused = params.fused !== false;
  const hasUnfusedMode = ['automagic3', 'automagic4', 'automagic5'].includes(optimizer);

  // fork addition (see FORK_NOTES.md): fused Automagic (all versions default to fused;
  // v1/v2 have no unfused mode) steps once per micro-batch instead of once per
  // accumulation cycle and bypasses the trainer's post-backward grad clipping/nan-skip.
  // toolkit/config_modules.py hard-errors on this combination at config-parse time —
  // this mirrors that guard here so the conflict is visible before Create Job.
  const accumulationWarning = isAccumulating && isFused && (
    <div className="rounded-md bg-red-950/60 border border-red-800 px-2 py-1.5 text-red-200 mb-1">
      <div>
        <span className="font-semibold">Incompatible with gradient accumulation:</span> fused Automagic steps every
        micro-batch instead of once per accumulation cycle, and bypasses grad clipping / nan-skip. This config will
        fail to start.
      </div>
      <div className="pt-1 flex flex-wrap gap-x-3 gap-y-1">
        {hasUnfusedMode && (
          <button
            type="button"
            className="text-blue-400 hover:text-blue-300 underline"
            onClick={() => setJobConfig(false, 'config.process[0].train.optimizer_params.fused')}
          >
            Un-fuse it
          </button>
        )}
        <button
          type="button"
          className="text-blue-400 hover:text-blue-300 underline"
          title="Reach the same effective batch size by raising Batch Size instead — possible on a 32GB+ desktop, usually not on 16GB, where the honest options are effective batch 1 or optimizer_params.fused: false"
          onClick={() => {
            setJobConfig(1, 'config.process[0].train.gradient_accumulation');
            setJobConfig(1, 'config.process[0].train.gradient_accumulation_steps');
          }}
        >
          Reset accumulation to 1
        </button>
      </div>
    </div>
  );

  if (optimizer === 'automagic' || optimizer === 'automagic2') {
    return (
      <div className="text-xs text-gray-400 pt-1">
        {accumulationWarning}
        {optimizer === 'automagic'
          ? 'Automagic v1 (legacy): self-adjusting per-tensor LR; forces LR to 1e-6 if set above 1e-3. Superseded by v3.'
          : 'Automagic v2: known runaway-LR behavior on long runs (static per-tensor LR, no equilibrium). Superseded by v3.'}{' '}
        <button
          type="button"
          className="text-blue-400 hover:text-blue-300 underline"
          onClick={() => setJobConfig('automagic3', 'config.process[0].train.optimizer')}
        >
          Switch to v3
        </button>
      </div>
    );
  }

  // automagic3 / automagic4 / automagic5 (v4 and v5 subclass v3: same min_lr/max_lr and fused params)
  const lr = train.lr;
  const boundsSet = params.min_lr !== undefined && params.max_lr !== undefined;

  return (
    <div className="text-xs text-gray-400 pt-1">
      {accumulationWarning}
      {optimizer === 'automagic4' && (
        <div className="pb-0.5">
          Automagic v4 is experimental, and its author removed it from the upstream UI as not working right: v3 plus per-element
          sensitivity-balanced updates and an LR vote whose fixed point is set by optimizer_params.step_target (default
          0.1). The v3 notes below still apply.
        </div>
      )}
      <div>
        Automagic v3 self-adapts one LR per group — the LR above is a launch point, not a target (author default 1e-6),
        and no LR scheduler is needed. Weight decay is decoupled (optimizer default 0). Not a Prodigy variant: Prodigy's
        step-size estimate only ever grows (d = max(d_max, d_hat)), which is why it is paired with a decaying scheduler;
        Automagic votes the LR down as well as up and needs none. Arch-agnostic by construction, unverified per arch.
      </div>
      <div className="pt-0.5">
        {boundsSet ? (
          <span className="text-green-400">
            ✓ LR bounded: {String(params.min_lr)} – {String(params.max_lr)}
          </span>
        ) : (
          <>
            <span className="text-orange-400">Unbounded:</span> default min/max LR are only overflow guards — the
            controller can run far above your LR.{' '}
            <button
              type="button"
              className="text-blue-400 hover:text-blue-300 underline"
              title={`Sets optimizer_params.min_lr = 1e-6 and max_lr = ${lr} (your current LR becomes the ceiling; the controller can only adapt downward)`}
              onClick={() => {
                setJobConfig(0.000001, 'config.process[0].train.optimizer_params.min_lr');
                setJobConfig(lr, 'config.process[0].train.optimizer_params.max_lr');
              }}
            >
              Bound it (min 1e-6 · max = LR)
            </button>
          </>
        )}
      </div>
    </div>
  );
}
