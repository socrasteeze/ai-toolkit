import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getTrainingFolder } from '@/server/settings';
import { getCompareOutputFolder } from '@/server/compareOutput';
import { readRunInfo, resolveReference, resolveRenderFile, resolveRunFolder } from '@/server/compare';
import { ensureCompareThumb, snapCompareThumbWidth } from '@/server/compareThumbs';

// Fork-only (see FORK_NOTES.md). Public in middleware.ts like /api/img, because <img> cannot
// send the bearer token. Serves only cached renders and images in a run's own dataset.
export const dynamic = 'force-dynamic';

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const locate = async (q: URLSearchParams): Promise<string | null> => {
  const file = q.get('file');
  if (file) return resolveRenderFile(await getCompareOutputFolder(), file);
  const run = q.get('run');
  const reference = q.get('reference');
  if (!run || !reference) return null;
  const trainingRoot = await getTrainingFolder();
  const info = readRunInfo(resolveRunFolder(run, trainingRoot), trainingRoot, await getCompareOutputFolder());
  const full = resolveReference(info, reference);
  // ?w= is an aspect-preserving thumb (applied after locate). ?thumb stays the old square crop.
  if (q.has('w') || q.has('width') || !q.has('thumb')) return full;
  const thumb = path.join(path.dirname(full), '.thumbs', path.basename(full));
  return [`${thumb}.png`, `${thumb}.jpg`].find(p => fs.existsSync(p)) ?? full;
};

export async function GET(request: NextRequest) {
  try {
    const q = request.nextUrl.searchParams;
    const full = await locate(q);
    if (!full || !fs.existsSync(full)) return new NextResponse('Not found', { status: 404 });
    const width = snapCompareThumbWidth(q.get('w') ?? q.get('width'));
    const thumb = width ? await ensureCompareThumb(full, width) : null;
    const serve = thumb && fs.existsSync(thumb) ? thumb : full;
    const bytes = await fs.promises.readFile(serve);
    return new NextResponse(bytes, {
      headers: {
        'Content-Type': TYPES[path.extname(serve).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': serve === full ? 'no-store' : 'private, max-age=3600',
      },
    });
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }
}
