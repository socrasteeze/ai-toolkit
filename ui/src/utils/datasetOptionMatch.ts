// fork addition, see FORK_NOTES.md
// Which top-level Target Dataset option a saved folder_path belongs to.
// Comparison only: do not write the normalized form back onto the job.

export type DatasetPathOption = { value: string };

const normalizeSeparators = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '');

// Trainer paths and the browser posix path.join can disagree on drive-letter case.
// Fold only that letter. The rest of the path stays case-sensitive.
const foldDriveLetter = (p: string): string =>
  p.replace(/^([A-Za-z]):/, (_, letter: string) => `${letter.toLowerCase()}:`);

const comparable = (p: string): string => foldDriveLetter(normalizeSeparators(p));

export const datasetOptionForFolder = <T extends DatasetPathOption>(
  folderPath: unknown,
  options: readonly T[] | null | undefined,
): { option: T; subPath: string } | null => {
  if (typeof folderPath !== 'string' || options == null) return null;
  const folder = comparable(folderPath);
  if (!folder) return null;

  let best: { option: T; subPath: string; length: number } | null = null;
  for (const option of options) {
    if (!option || typeof option.value !== 'string') continue;
    const base = comparable(option.value);
    if (!base) continue;
    if (folder !== base && !folder.startsWith(`${base}/`)) continue;
    if (best && base.length <= best.length) continue;
    best = {
      option,
      subPath: folder.slice(base.length).replace(/^\/+/, ''),
      length: base.length,
    };
  }
  return best ? { option: best.option, subPath: best.subPath } : null;
};
