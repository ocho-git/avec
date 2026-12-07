import { own } from '@avec/protocol';
// Looking after the stills on this Mac: moving ones stored the old way (a file each) into the tile store,
// and, when the owner has switched it on, letting go of old ones.
import { rmSync, statSync } from 'node:fs';
import sharp from 'sharp';
import type { CanvasState } from '@avec/protocol';
import type { Store } from './store.ts';
import { Tiles } from './tiles.ts';

export interface Converted {
  converted: number;
  /** Left as files: a kind of picture the tile store does not keep exactly. */
  left: number;
  /** Did not come back identical, so the file stays and the tiles are dropped. Should always be 0. */
  failed: number;
  /** Bytes of files removed. */
  bytes: number;
}

/**
 * Moves every still that is still a file of its own into the tile store. Each one is read back and compared
 * pixel for pixel with its file before the file is removed, and it keeps its name, so nothing that points at
 * it changes. Safe to stop at any point and run again.
 */
export async function convertStills(store: Store, each?: (done: number, of: number) => void): Promise<Converted> {
  const result: Converted = { converted: 0, left: 0, failed: 0, bytes: 0 };
  const hashes = [...new Set(Object.values(store.state.frames).map((f) => f.image.hash))].filter((hash) => store.filePath(hash));
  let done = 0;
  for (const hash of hashes) {
    each?.(done++, hashes.length);
    const path = store.filePath(hash);
    if (!path) continue;
    try {
      if (!(await Tiles.fits(path))) {
        result.left++;
        continue;
      }
      const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
      if (!store.tiles.has(hash)) await store.tiles.putPixels({ data, width: info.width, height: info.height, channels: info.channels as 3 | 4 }, hash);
      const back = store.tiles.pixels(hash);
      if (!back || back.width !== info.width || back.height !== info.height || back.channels !== info.channels || !back.data.equals(data)) {
        store.tiles.remove([hash]);
        result.failed++;
        continue;
      }
      const size = statSync(path).size;
      rmSync(path);
      result.converted++;
      result.bytes += size;
    } catch {
      result.failed++;
    }
  }
  return result;
}

const DAY = 86_400_000;

/**
 * Which stills may go when old ones are cleared. Kept, whatever their age: the current still of every screen
 * and state of every lane, and the still each of those is compared with. Kept besides: anything captured in
 * the last `days` days. The rest are stills of old versions that nothing on the canvas shows any more.
 */
export function oldStills(state: CanvasState, now: number, days: number): string[] {
  const keep = new Set<string>();
  for (const lane of Object.values(state.current)) {
    for (const id of Object.values(lane)) {
      const frame = own(state.frames, id);
      if (!frame) continue;
      keep.add(frame.image.hash);
      const before = frame.change && own(state.frames, frame.change.fromFrameId);
      if (before) keep.add(before.image.hash);
    }
  }
  // A comment promises its original reference even after normal history retention expires.
  for (const thread of Object.values(state.threads ?? {})) {
    const reference = own(state.frames, thread.anchor.web?.referenceFrameId ?? '');
    if (reference) keep.add(reference.image.hash);
  }
  for (const media of Object.values(state.media)) keep.add(media.image.hash);
  const old = new Set<string>();
  for (const frame of Object.values(state.frames)) {
    if (now - frame.capturedAt < days * DAY) keep.add(frame.image.hash);
    else old.add(frame.image.hash);
  }
  return [...old].filter((hash) => !keep.has(hash));
}

/** What clearing old stills would free right now, or frees when `really`. Only stills in the tile store count. */
export function clearOldStills(store: Store, days: number, really: boolean, now = Date.now()): { stills: number; tiles: number; bytes: number } {
  const going = oldStills(store.state, now, days).filter((hash) => store.tiles.has(hash));
  if (!really) return store.tiles.wouldFree(going);
  const freed = store.tiles.remove(going);
  if (freed.tiles > 0) store.tiles.compact();
  return freed;
}
