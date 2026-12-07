// Fork-only (see FORK_NOTES.md). Checkpoint Compare's candidate picker: scores each save on how
// low and steady the loss was just before it. Loss only narrows the field; renders and CLIP decide.
import fs from 'fs';
import path from 'path';
import sqlite3 from 'sqlite3';
import { isForbiddenPath, listCheckpoints } from './compare';

export const FRACTIONS = [0.5, 0.75, 1.0];

const MAX_HEADER_BYTES = 100 * 1024 * 1024;
const MIN_WINDOW_ROWS = 10;
// the final save lands one step past the last row and the logger buffers about 0.25 s
const LOG_TAIL_TOLERANCE = 5;
const SPARKLINE_POINTS = 300;
const NO_ROWS = 'no loss rows near this save';
const EARLY = 'early pick (at plateau onset)';
const LOW_CONF_REASON = 'low confidence: loss is flat';
const FLAT_NOTE =
  'Loss never bottomed out; this run may not be learning the subject, so picks are unreliable.';
// A clear bottom is a late window that sits under the others, or a real drop from the
// opening of the curve down to where it later sits. Warm-up wiggle fails both.
// Late window: after the first 15% of the logged span (plus a window on the final logged
// step when no save already covers that step). It counts when its mean is at least 10%
// and 4 median standard errors below the median of those windows, so one noisy dip does
// not count. Early drop: smoothed loss at 5% of the span is at least 12% above the median
// smoothed loss after 15%. That is a curve that fell and then flattened, where every late
// window sits on the floor and none of them looks lower.
const BOTTOM_SKIP = 0.15;
const BOTTOM_REL = 0.1;
const BOTTOM_SE = 4;
const EARLY_AT = 0.05;
const EARLY_DROP = 0.12;

export interface CheckpointInput {
  file: string;
  step: number | null;
  stepSource: 'metadata' | 'filename' | null;
}

export interface CandidateRow extends CheckpointInput {
  score: number | null;
  reasons: string[];
  recommended: boolean;
  /** Set on a row that would have been recommended when the loss never bottoms out. */
  lowConfidence?: boolean;
  isFinal: boolean;
}

export type LossSignal = 'shaped' | 'flat';

export interface ScoreResult {
  interval: number;
  window: number;
  plateauStep: number | null;
  ema: number[];
  lossSignal: LossSignal;
  lossSignalNote: string | null;
  /** How far the lowest late window sits under the median late window. Null when there are not two windows. */
  saveDepthRel: number | null;
  saveDepthSe: number | null;
  /** How far the smoothed loss at 5% of the span sits above the later median. */
  earlyDropRel: number | null;
  checkpoints: CandidateRow[];
}

export interface CandidatesResponse {
  lossAvailable: boolean;
  lossKey: string | null;
  interval: number;
  window: number;
  plateauStep: number | null;
  lossSignal: LossSignal;
  lossSignalNote: string | null;
  sparkline: { steps: number[]; values: number[] };
  valSparkline?: { steps: number[]; values: number[] } | null;
  checkpoints: CandidateRow[];
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const slope = (x: number[], y: number[]) => {
  const mx = mean(x);
  const my = mean(y);
  let num = 0;
  let den = 0;
  for (let i = 0; i < x.length; i++) {
    num += (x[i] - mx) * (y[i] - my);
    den += (x[i] - mx) ** 2;
  }
  return den ? num / den : 0;
};

// first index whose step is past x; steps are sorted and unique (primary key)
const upperBound = (steps: number[], x: number) => {
  let lo = 0;
  let hi = steps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (steps[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

// same zero-phase EMA as JobLossGraph.tsx, which is client-only so cannot be imported here
const zeroPhaseEma = (values: number[], alpha: number) => {
  const pass = (v: number[]) => {
    let acc = 0;
    return v.map((y, i) => {
      acc = alpha * y + (1 - alpha) * acc;
      return acc / (1 - (1 - alpha) ** (i + 1));
    });
  };
  const n = values.length;
  const forward = pass(values);
  const backward = pass([...values].reverse()).reverse();
  const weight = (i: number) => 1 - (1 - alpha) ** (i + 1);
  return forward.map((f, i) => (weight(i) * f + weight(n - 1 - i) * backward[i]) / (weight(i) + weight(n - 1 - i)));
};

type Save = CheckpointInput & { step: number };
interface Scored {
  score: number;
  reasons: string[];
}
interface WindowLevel {
  step: number;
  level: number;
  se: number;
}

const nearestIndex = (steps: number[], frac: number) => {
  const target = steps[0] + frac * (steps[steps.length - 1] - steps[0] || 1);
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < steps.length; i++) {
    const d = Math.abs(steps[i] - target);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
};

const windowLevel = (steps: number[], values: number[], step: number, W: number): WindowLevel | null => {
  const last = steps[steps.length - 1];
  const s = Math.min(step, last);
  const from = upperBound(steps, s - W);
  const to = upperBound(steps, s);
  const n = to - from;
  if (n < MIN_WINDOW_ROWS) return null;
  const raw = values.slice(from, to);
  const level = mean(raw);
  const noise = Math.sqrt(mean(raw.map(v => (v - level) ** 2)));
  return { step, level, se: noise / Math.sqrt(n) };
};

/** Shaped when the curve falls, or a late window is clearly lower than the others. Otherwise flat. */
export const assessLossCurve = (
  steps: number[],
  values: number[],
  ema: number[],
  stats: WindowLevel[],
  W: number,
): { lossSignal: LossSignal; lossSignalNote: string | null; saveDepthRel: number | null; saveDepthSe: number | null; earlyDropRel: number | null } => {
  const none = { lossSignal: 'shaped' as const, lossSignalNote: null, saveDepthRel: null, saveDepthSe: null, earlyDropRel: null };
  if (steps.length < 2 || ema.length !== steps.length) return none;
  const span = steps[steps.length - 1] - steps[0] || 1;
  const cut = steps[0] + BOTTOM_SKIP * span;
  const lateEma = ema.filter((_, i) => steps[i] >= cut);
  if (lateEma.length < 2) return none;

  const windows = stats.slice();
  const lastStep = steps[steps.length - 1];
  if (!windows.some(t => t.step >= lastStep)) {
    const end = windowLevel(steps, values, lastStep, W);
    if (end) windows.push(end);
  }
  let pool = windows.filter(t => t.step >= cut);
  if (pool.length < 2) pool = windows.slice(1);
  const seMed = median(windows.map(t => t.se));
  let saveDepthRel: number | null = null;
  let saveDepthSe: number | null = null;
  let saveBottom = false;
  if (pool.length >= 2 && seMed > 0) {
    const levels = pool.map(t => t.level);
    const mid = median(levels);
    const depth = mid - Math.min(...levels);
    saveDepthRel = mid > 0 ? depth / mid : 0;
    saveDepthSe = depth / seMed;
    saveBottom = mid > 0 && saveDepthRel >= BOTTOM_REL && saveDepthSe >= BOTTOM_SE;
  }
  const early = ema[nearestIndex(steps, EARLY_AT)];
  const lateMed = median(lateEma);
  const earlyDropRel = early > 0 ? (early - lateMed) / early : 0;
  const shaped = saveBottom || earlyDropRel >= EARLY_DROP;
  return {
    lossSignal: shaped ? 'shaped' : 'flat',
    lossSignalNote: shaped ? null : FLAT_NOTE,
    saveDepthRel,
    saveDepthSe,
    earlyDropRel,
  };
};

const scoreWindow = (
  cks: Save[],
  steps: number[],
  values: number[],
  ema: number[],
  W: number,
  f: number,
): { plateau: number | null; scores: Map<string, Scored>; stats: WindowLevel[] } => {
  const lastLogged = steps.length ? steps[steps.length - 1] : -Infinity;
  // a log written every N steps legitimately ends up to N steps before the final save
  const tailTolerance = Math.max(LOG_TAIL_TOLERANCE, median(steps.slice(1).map((s, i) => s - steps[i])));
  const stats = cks.flatMap(c => {
    if (c.step - lastLogged > tailTolerance) return [];
    const s = Math.min(c.step, lastLogged);
    const from = upperBound(steps, s - W * f);
    const to = upperBound(steps, s);
    const n = to - from;
    if (n < MIN_WINDOW_ROWS) return [];
    const raw = values.slice(from, to);
    const level = mean(raw);
    const noise = Math.sqrt(mean(raw.map(v => (v - level) ** 2)));
    const slopeRel = n > 10 && level ? (slope(steps.slice(from, to), ema.slice(from, to)) * W) / level : 0;
    return [{ c, level, noise, se: noise / Math.sqrt(n), slopeRel }];
  });
  const scores = new Map<string, Scored>();
  const levelsOf = stats.map(t => ({ step: t.c.step, level: t.level, se: t.se }));
  if (!stats.length) return { plateau: null, scores, stats: levelsOf };

  // a perfectly constant log has no spread to divide by
  const SE = median(stats.map(t => t.se)) || 1;
  const noiseMed = median(stats.map(t => t.noise)) || 1;
  const levels = stats.map(t => t.level);
  const best = Math.min(...levels);
  const lastStep = stats[stats.length - 1].c.step;
  const onset = stats.find((t, i) => Math.abs(t.slopeRel) < 0.02 && t.level - Math.min(...levels.slice(i)) < 3 * SE);
  const plateau = onset ? onset.c.step : lastStep;

  stats.forEach((t, i) => {
    const reasons: string[] = [];
    const gap = (t.level - best) / SE;
    let score = -gap;
    if (gap < 1.5) reasons.push('loss within noise of the lowest save');
    const near = [levels[i - 1], levels[i + 1]].filter(v => v !== undefined);
    const bump = near.length ? (t.level - mean(near)) / SE : 0;
    if (bump > 2) {
      score -= 1.5 * (bump - 2);
      reasons.push(`loss bump vs neighbours (+${bump.toFixed(1)} SE)`);
    }
    if (t.slopeRel > 0.02) {
      score -= 40 * (t.slopeRel - 0.02);
      reasons.push('loss trending up into this save');
    } else if (t.slopeRel < -0.04) {
      score -= 40 * (-t.slopeRel - 0.04);
      reasons.push('still dropping fast (undertrained?)');
    } else {
      reasons.push('flat trailing slope');
    }
    const ratio = t.noise / noiseMed;
    if (ratio > 1.15) {
      score -= 3 * (ratio - 1.15);
      reasons.push('noisier than usual window');
    }
    if (t.c.step < plateau) {
      score -= 2;
      reasons.push('before plateau');
    } else {
      // past the plateau lower loss mostly means memorising the set, so near-ties go to the earlier save
      score -= (0.6 * (t.c.step - plateau)) / Math.max(1, lastStep - plateau);
    }
    scores.set(t.c.file, { score, reasons });
  });
  return { plateau, scores, stats: levelsOf };
};

export const scoreCheckpoints = (
  checkpoints: CheckpointInput[],
  steps: number[],
  values: number[],
  fractions: number[] = FRACTIONS,
): ScoreResult => {
  const nameCarriesStep = (file: string) => (/_(?:s\d+|\d{6,})\.safetensors$/.test(file) ? 1 : 0);
  const known = checkpoints
    .filter((c): c is Save => c.step !== null)
    .sort((a, b) => a.step - b.step || nameCarriesStep(a.file) - nameCarriesStep(b.file) || a.file.localeCompare(b.file));
  const cks = known.filter((c, i) => i === 0 || c.step !== known[i - 1].step);

  const interval = Math.floor(median(cks.slice(1).map((c, i) => c.step - cks[i].step)));
  const W = Math.min(500, Math.max(100, interval));
  const ema = zeroPhaseEma(values, 2 / (W / 2 + 1));
  const runs = fractions.map(f => scoreWindow(cks, steps, values, ema, W, f));
  const primary = runs[fractions.indexOf(Math.max(...fractions))];

  const finalFile = cks.length ? cks[cks.length - 1].file : null;
  const rows = new Map<string, CandidateRow & { exact: number | null }>();
  for (const c of checkpoints) {
    const kept = cks.includes(c as Save);
    const got = runs.flatMap(r => r.scores.get(c.file)?.score ?? []);
    const exact = kept && got.length ? mean(got) : null;
    const reasons = !kept
      ? [c.step === null ? 'unknown step' : 'same step as another save']
      : exact === null
        ? [NO_ROWS]
        : [...(primary.scores.get(c.file) as Scored).reasons];
    rows.set(c.file, { ...c, score: exact, exact, reasons, recommended: false, isFinal: c.file === finalFile });
  }

  const ranked = cks.map(c => rows.get(c.file)!).filter(r => r.exact !== null);
  ranked.sort((a, b) => (b.exact as number) - (a.exact as number));
  const picks: typeof ranked = [];
  for (const r of ranked) {
    if (picks.length < 3 && picks.every(p => Math.abs((r.step as number) - (p.step as number)) >= interval)) picks.push(r);
  }
  if (primary.plateau !== null) {
    const earlyBy = primary.plateau + interval;
    const isEarly = (r: CandidateRow) => (r.step as number) <= earlyBy;
    const early = ranked.find(r => isEarly(r) && !picks.includes(r));
    if (early && !picks.some(isEarly)) {
      early.reasons.push(EARLY);
      picks.push(early);
    }
  }
  const would = new Set(picks.map(r => r.file));
  if (cks.length < 4) ranked.forEach(r => would.add(r.file));
  const shape = assessLossCurve(steps, values, ema, primary.stats, W);
  if (finalFile) rows.get(finalFile)!.reasons.push('final save');
  if (shape.lossSignal === 'flat') {
    would.forEach(file => {
      const row = rows.get(file);
      if (!row) return;
      row.lowConfidence = true;
      row.reasons.push(LOW_CONF_REASON);
    });
  } else {
    would.forEach(file => {
      const row = rows.get(file);
      if (row) row.recommended = true;
    });
  }

  return {
    interval,
    window: W,
    plateauStep: primary.plateau,
    ema,
    lossSignal: shape.lossSignal,
    lossSignalNote: shape.lossSignalNote,
    saveDepthRel: shape.saveDepthRel,
    saveDepthSe: shape.saveDepthSe,
    earlyDropRel: shape.earlyDropRel,
    checkpoints: checkpoints.map(c => {
      const { exact, ...row } = rows.get(c.file)!;
      return { ...row, score: exact === null ? null : Math.round(exact * 1000) / 1000 };
    }),
  };
};

/** Off-limits on the path as written or where a link really points; a missing file also fails. */
const allowedFile = (p: string) => {
  if (isForbiddenPath(p)) return false;
  try {
    return !isForbiddenPath(fs.realpathSync.native(p));
  } catch {
    return false;
  }
};

/** The step saved in a safetensors header. Reads the header only, never the tensors. */
export const readHeaderStep = (file: string): number | null => {
  if (!allowedFile(file)) return null;
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = Buffer.alloc(8);
    if (fs.readSync(fd, size, 0, 8, 0) !== 8) return null;
    const n = Number(size.readBigUInt64LE(0));
    if (n > MAX_HEADER_BYTES || 8 + n > fs.fstatSync(fd).size) return null;
    const header = Buffer.alloc(n);
    if (fs.readSync(fd, header, 0, n, 8) !== n) return null;
    // training_info is a JSON string inside the JSON header
    const step = JSON.parse(JSON.parse(header.toString('utf-8')).__metadata__.training_info).step;
    return Number.isInteger(step) && step >= 0 ? step : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
};

/** A promoted folder holds no log, so fall back to the run it came from. */
export const findLossDb = (folder: string, trainingRoot: string): string | null =>
  [folder, path.join(trainingRoot, path.basename(folder))].map(d => path.join(d, 'loss_log.db')).find(allowedFile) ?? null;

const all = <T>(db: sqlite3.Database, sql: string, params: unknown[] = []) =>
  new Promise<T[]>((resolve, reject) => db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows as T[]))));

const loadLoss = async (file: string) => {
  let db: sqlite3.Database | undefined;
  try {
    // read-only: the trainer may be writing this log (WAL) right now
    db = await new Promise<sqlite3.Database>((resolve, reject) => {
      const opened = new sqlite3.Database(file, sqlite3.OPEN_READONLY, err => (err ? reject(err) : resolve(opened)));
    });
    db.configure('busyTimeout', 30_000);
    const database = db;
    const keys = (await all<{ key: string }>(database, 'SELECT key FROM metric_keys')).map(r => r.key);
    const key = ['loss/loss', 'loss'].find(k => keys.includes(k)) ?? keys.find(k => k.toLowerCase().includes('loss'));
    if (!key) return null;
    const readKey = async (metric: string) => {
      // plain rows, not json_group_array: JSON cannot carry an Infinity back reliably
      const rows = await all<{ step: number; value_real: number }>(
        database,
        'SELECT step, value_real FROM metrics WHERE key = ? AND value_real IS NOT NULL ORDER BY step',
        [metric],
      );
      const finite = rows.filter(r => Number.isFinite(r.value_real));
      if (!finite.length) return null;
      return { steps: finite.map(r => r.step), values: finite.map(r => r.value_real) };
    };
    const series = await readKey(key);
    if (!series) return null;
    // Scoring stays on the train loss. loss/val is an overlay only, and only when it is a different key.
    const val = key === 'loss/val' || !keys.includes('loss/val') ? null : await readKey('loss/val');
    return { key, steps: series.steps, values: series.values, val };
  } catch {
    return null;
  } finally {
    const open = db;
    if (open) await new Promise<void>(resolve => open.close(() => resolve()));
  }
};

export const loadCandidates = async (
  folder: string,
  trainingRoot: string,
  fractions: number[] = FRACTIONS,
): Promise<CandidatesResponse> => {
  const inputs = listCheckpoints(folder).map((c): CheckpointInput => {
    const header = readHeaderStep(c.path);
    return {
      file: c.file,
      step: header ?? c.step,
      stepSource: header !== null ? 'metadata' : c.step !== null ? 'filename' : null,
    };
  });
  const dbFile = findLossDb(folder, trainingRoot);
  const loss = dbFile ? await loadLoss(dbFile) : null;
  const steps = loss?.steps ?? [];
  const result = scoreCheckpoints(inputs, steps, loss?.values ?? [], fractions);
  const thin = (seriesSteps: number[], seriesValues: number[]) => {
    const stride = Math.max(1, Math.ceil(seriesSteps.length / SPARKLINE_POINTS));
    const keep = (_: number, i: number) => i % stride === 0 || i === seriesSteps.length - 1;
    return { steps: seriesSteps.filter(keep), values: seriesValues.filter(keep) };
  };
  const val = loss?.val;
  return {
    lossAvailable: !!loss,
    lossKey: loss?.key ?? null,
    interval: result.interval,
    window: result.window,
    plateauStep: result.plateauStep,
    lossSignal: result.lossSignal,
    lossSignalNote: result.lossSignalNote,
    sparkline: thin(steps, result.ema),
    valSparkline: val ? thin(val.steps, val.values) : null,
    checkpoints: result.checkpoints,
  };
};
