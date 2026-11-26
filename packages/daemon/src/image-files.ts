import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { thumbnailWidths } from '@avec/protocol';
import { WorkQueue } from '../../protocol/src/work-queue.ts';
import type { Store } from './store.ts';

const queue = new WorkQueue(2);
export interface ImageRequest { tile?: number; top?: number; height?: number; priority?: number; signal?: AbortSignal }

/** Cached copies bypass the work queue. Region copies never rebuild the full tiled source. */
export async function imageFile(store: Store, hash: string, width?: number, request: ImageRequest = {}): Promise<string | undefined> {
  if (!store.hasImage(hash)) return undefined;
  const bucket = width ? thumbnailWidths.find(w => w >= width) : undefined;
  const { tile, top, height, signal } = request;
  const region = tile !== undefined || top !== undefined;
  if (!bucket && !region) return store.exactFile(hash);
  const dir = join(store.dir, 'images', 'scaled');
  const suffix = tile !== undefined ? `-tile${tile}` : top !== undefined ? `-crop${top}-${height}` : '';
  const cached = join(dir, `${hash}@${bucket ?? 'full'}${suffix}q.webp`);
  if (existsSync(cached)) return cached;
  return queue.run(async () => {
    signal?.throwIfAborted();
    if (existsSync(cached)) return cached;
    let making: string | undefined;
    try {
      const metadata = await store.imageMetadata(hash);
      if (!metadata) return undefined;
      if (!region && bucket! >= metadata.width) return store.exactFile(hash);
      const y = tile !== undefined ? tile * 1024 : top ?? 0;
      if (y >= metadata.height) return undefined;
      const h = Math.min(tile !== undefined ? 1024 : height ?? metadata.height, metadata.height - y);
      const picture = region ? store.imageRegion(hash, { left: 0, top: y, width: metadata.width, height: h }) : store.image(hash);
      if (!picture) return undefined;
      signal?.throwIfAborted();
      mkdirSync(dir, { recursive: true });
      making = `${cached}.${process.pid}.${crypto.randomUUID()}.making`;
      await picture.resize({ width: Math.min(bucket ?? metadata.width, metadata.width) }).webp({ quality: 82, effort: 4 }).toFile(making);
      renameSync(making, cached);
      return cached;
    } catch (error) {
      if (making) rmSync(making, { force: true });
      if (signal?.aborted) throw error;
      return region ? undefined : store.exactFile(hash);
    }
  }, request.priority ?? 10, signal);
}
