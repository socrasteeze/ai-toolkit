// fork addition, see FORK_NOTES.md
// Jobs with no readable config.process[0].model.arch. Empty so it cannot collide
// with a real arch id (those are trimmed and rejected when blank).
export const UNKNOWN_ARCH = '';

export const ARCH_FILTER_STORAGE_KEY = 'aitk_jobs_arch_filter';

export type ArchOption = { id: string; label: string; count: number };

const ARCH_LABELS: Record<string, string> = {
  anima: 'Anima',
  krea2: 'Krea 2',
  'krea2:turbo': 'Krea 2 Turbo',
  'krea2:o_edit': 'Krea 2 Edit',
  'krea2:o_edit_turbo': 'Krea 2 Turbo Edit',
  flux: 'FLUX.1',
  flux2: 'FLUX.2',
  flux2_klein_4b: 'Klein 4B',
  flux2_klein_9b: 'Klein 9B',
  k4b: 'Klein 4B',
  k9b: 'Klein 9B',
  flux_kontext: 'FLUX.1 Kontext',
  flux3: 'FLUX.3',
  sdxl: 'SDXL',
  sd15: 'SD 1.5',
  chroma: 'Chroma',
  flex1: 'Flex.1',
  flex2: 'Flex.2',
  zimage: 'Z-Image',
  'zimage:turbo': 'Z-Image Turbo',
  ideogram4: 'Ideogram 4',
  qwen_image: 'Qwen Image',
  hidream: 'HiDream',
  lumina2: 'Lumina2',
  omnigen2: 'OmniGen2',
};

const TOKEN_LABELS: Record<string, string> = {
  flux: 'FLUX',
  flux2: 'FLUX.2',
  sdxl: 'SDXL',
  sd15: 'SD 1.5',
  i2v: 'I2V',
  t2v: 'T2V',
  ti2v: 'TI2V',
  klein: 'Klein',
  krea2: 'Krea 2',
};

type JobLike = { job_config?: unknown } | null | undefined;

function readJobConfig(jobConfig: unknown): { config?: { process?: { model?: { arch?: unknown } }[] } } | undefined {
  let value = jobConfig;
  if (typeof value === 'string') {
    if (value.trim() === '') return undefined;
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== 'object') return undefined;
  return value as { config?: { process?: { model?: { arch?: unknown } }[] } };
}

export function extractJobArch(job: JobLike): string {
  const arch = readJobConfig(job?.job_config)?.config?.process?.[0]?.model?.arch;
  if (typeof arch !== 'string') return UNKNOWN_ARCH;
  const trimmed = arch.trim();
  return trimmed.length > 0 ? trimmed : UNKNOWN_ARCH;
}

export function archLabel(archId: string): string {
  if (archId === UNKNOWN_ARCH) return 'Unknown';
  const known = ARCH_LABELS[archId];
  if (known) return known;
  const klein = /^k(\d+)b$/i.exec(archId);
  if (klein) return `Klein ${klein[1]}B`;
  return archId
    .split(/[:_]+/)
    .filter(Boolean)
    .map(token => {
      const mapped = TOKEN_LABELS[token.toLowerCase()];
      if (mapped) return mapped;
      if (/^\d+b$/i.test(token)) return token.toUpperCase();
      if (/^\d/.test(token)) return token;
      return token.charAt(0).toUpperCase() + token.slice(1);
    })
    .join(' ');
}

export function archFilterOptions(jobs: readonly JobLike[]): ArchOption[] {
  const counts: Record<string, number> = {};
  for (const job of jobs) {
    const id = extractJobArch(job);
    counts[id] = (counts[id] ?? 0) + 1;
  }
  const options: ArchOption[] = [];
  for (const id of Object.keys(counts)) {
    options.push({ id, label: archLabel(id), count: counts[id] });
  }
  options.sort((a, b) => {
    if (a.id === UNKNOWN_ARCH) return 1;
    if (b.id === UNKNOWN_ARCH) return -1;
    return a.label.localeCompare(b.label);
  });
  return options;
}

// Empty selection is All. Ids that are not on a current job are dropped.
// If every saved id is stale, the result is All rather than an empty list.
export function resolveArchSelection(selected: readonly string[] | null | undefined, presentIds: readonly string[]): string[] {
  if (!selected || selected.length === 0) return [];
  const present = new Set(presentIds);
  return selected.filter(id => present.has(id));
}

export function parseStoredArchFilter(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) return [];
    return parsed;
  } catch {
    return [];
  }
}

// `selected` is already resolved. Empty matches every job.
export function matchesArchFilter(job: JobLike, selected: readonly string[]): boolean {
  if (selected.length === 0) return true;
  return selected.includes(extractJobArch(job));
}

export function filterJobsByArch<T extends { job_config?: unknown }>(jobs: readonly T[], selected: readonly string[] | null | undefined): T[] {
  const active = resolveArchSelection(selected, jobs.map(extractJobArch));
  if (active.length === 0) return [...jobs];
  return jobs.filter(job => matchesArchFilter(job, active));
}
