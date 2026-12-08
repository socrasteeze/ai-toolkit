// Fork-only (see FORK_NOTES.md). Aspect-preserving JPEG thumbs for Checkpoint Compare
// grids. Cached beside the source under .compare-thumbs. Never writes the original.
import fs from 'fs';
import path from 'path';

export const COMPARE_THUMB_WIDTHS = [160, 256, 384, 512] as const;

const ALLOWED = new Set<number>(COMPARE_THUMB_WIDTHS);
const MAX_GEN = 2;

let activeGen = 0;
const genWaiters: Array<() => void> = [];
const inFlight = new Map<string, Promise<string | null>>();
let sharpPromise: Promise<any | null> | null = null;

export function isCompareThumbPath(filePath: string): boolean {
  return filePath.split(/[\\/]/).includes('.compare-thumbs');
}

/** Nearest allowed width, ties toward the smaller file. Null when the query is not a pixel width. */
export function snapCompareThumbWidth(raw: string | null): number | null {
  if (raw == null || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  if (n < 64 || n > 1024) return null;
  let best: number = COMPARE_THUMB_WIDTHS[0];
  let bestDist = Infinity;
  for (const w of COMPARE_THUMB_WIDTHS) {
    const d = Math.abs(w - n);
    if (d < bestDist || (d === bestDist && w < best)) {
      best = w;
      bestDist = d;
    }
  }
  return best;
}

/** Cache path for one source. Throws if it would leave the source folder or replace the file. */
export function compareThumbPath(sourcePath: string, width: number): string {
  if (!ALLOWED.has(width)) throw new Error('unsupported thumb width');
  const dir = path.resolve(path.dirname(sourcePath));
  const dest = path.resolve(dir, '.compare-thumbs', `w${width}`, `${path.basename(sourcePath)}.jpg`);
  if (path.resolve(dest) === path.resolve(sourcePath)) throw new Error('thumb would replace the original');
  const root = dir.endsWith(path.sep) ? dir : dir + path.sep;
  if (!dest.startsWith(root)) throw new Error('thumb path escaped its folder');
  return dest;
}

function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const run = () => {
      activeGen += 1;
      fn().then(resolve, reject).finally(() => {
        activeGen -= 1;
        genWaiters.shift()?.();
      });
    };
    if (activeGen < MAX_GEN) run();
    else genWaiters.push(run);
  });
}

function loadSharp(): Promise<any | null> {
  if (!sharpPromise) {
    sharpPromise = (async () => {
      try {
        // webpack rewrites a static createRequire. Load the builtin the same way as extensionUi.ts.
        const nodeModule = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ 'module');
        const req = nodeModule.createRequire(path.join(process.cwd(), 'package.json'));
        let nextPkg: string;
        try {
          nextPkg = req.resolve('next/package.json');
        } catch {
          nextPkg = path.join(process.cwd(), 'ui', 'node_modules', 'next', 'package.json');
        }
        return req(req.resolve('sharp', { paths: [path.dirname(nextPkg)] }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`compare thumb encoder unavailable: ${message}`);
        return null;
      }
    })();
  }
  return sharpPromise;
}

async function isFresh(sourcePath: string, dest: string): Promise<boolean> {
  try {
    const [source, thumb] = await Promise.all([fs.promises.stat(sourcePath), fs.promises.stat(dest)]);
    return thumb.isFile() && thumb.size > 0 && thumb.mtimeMs >= source.mtimeMs;
  } catch {
    return false;
  }
}

async function writeThumb(sourcePath: string, dest: string, width: number): Promise<string | null> {
  if (await isFresh(sourcePath, dest)) return dest;
  const sharp = await loadSharp();
  if (!sharp) return null;
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.${process.pid}.tmp`);
  try {
    await sharp(sourcePath, { animated: false, limitInputPixels: 80_000_000 })
      .rotate()
      .resize({ width, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 75 })
      .toFile(tmp);
    try {
      await fs.promises.rename(tmp, dest);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM') throw err;
      await fs.promises.unlink(dest).catch(() => {});
      await fs.promises.rename(tmp, dest);
    }
    return dest;
  } catch (err) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw err;
  }
}

/** Resolved thumb path, or null when no thumb can be made. The source file is not modified. */
export function ensureCompareThumb(sourcePath: string, width: number): Promise<string | null> {
  if (isCompareThumbPath(sourcePath)) return Promise.resolve(null);
  let dest: string;
  try {
    dest = compareThumbPath(sourcePath, width);
  } catch {
    return Promise.resolve(null);
  }
  const pending = inFlight.get(dest);
  if (pending) return pending;
  const job = withSlot(() => writeThumb(sourcePath, dest, width))
    .catch(err => {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`compare thumb failed: ${message}`);
      return null;
    })
    .finally(() => inFlight.delete(dest));
  inFlight.set(dest, job);
  return job;
}
