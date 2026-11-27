// Compares two stills of the same screen and says where they differ, for before and after.
import sharp, { type Sharp } from 'sharp';
import type { Rect } from '@avec/protocol';

export interface Pixels {
  width: number;
  height: number;
  /** Bytes per pixel in `data`. Only the first three are compared. */
  channels: number;
  /** Bytes per row. */
  stride: number;
  /** True when the first row in `data` is the top of the picture. */
  topDown: boolean;
  data: Buffer;
}

/** `image`: a file, or a picture sharp already has open. */
export async function readPixels(image: string | Sharp): Promise<Pixels> {
  const { data, info } = await (typeof image === 'string' ? sharp(image) : image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, channels: info.channels, stride: info.width * info.channels, topDown: true, data };
}

export interface Difference {
  /** Share of pixels that differ, 0 to 1. */
  ratio: number;
  /** Areas that differ, in pixels of the picture, top-left origin. Empty when the pictures match. */
  boxes: Rect[];
}

/**
 * Where two pictures differ. A pixel differs when any channel is off by more than `tolerance`, which
 * ignores the faint noise two renders of the same screen can have. Differences are gathered on a grid
 * of `cell` pixels and neighbouring cells are merged into boxes.
 */
export function difference(a: Pixels, b: Pixels, tolerance = 10, cell = 24, skipTop = 0): Difference {
  if (a.width !== b.width || a.height !== b.height) return { ratio: 1, boxes: [{ x: 0, y: 0, width: b.width, height: b.height }] };
  const { width, height } = a;
  const columns = Math.ceil(width / cell), rows = Math.ceil(height / cell);
  const changed = new Uint8Array(columns * rows);
  let count = 0;
  for (let y = Math.min(height, Math.max(0, Math.round(skipTop))); y < height; y++) {
    const rowA = (a.topDown ? y : height - 1 - y) * a.stride, rowB = (b.topDown ? y : height - 1 - y) * b.stride;
    for (let x = 0; x < width; x++) {
      const i = rowA + x * a.channels, j = rowB + x * b.channels;
      if (Math.abs(a.data[i]! - b.data[j]!) > tolerance || Math.abs(a.data[i + 1]! - b.data[j + 1]!) > tolerance || Math.abs(a.data[i + 2]! - b.data[j + 2]!) > tolerance) {
        count++;
        changed[Math.floor(y / cell) * columns + Math.floor(x / cell)] = 1;
      }
    }
  }
  if (!count) return { ratio: 0, boxes: [] };

  // Merge touching changed cells (sides or corners) into one box each.
  const boxes: Rect[] = [];
  for (let start = 0; start < changed.length; start++) {
    if (changed[start] !== 1) continue;
    let minC = columns, maxC = 0, minR = rows, maxR = 0;
    const stack = [start];
    changed[start] = 2;
    while (stack.length) {
      const at = stack.pop()!;
      const c = at % columns, r = Math.floor(at / columns);
      minC = Math.min(minC, c); maxC = Math.max(maxC, c); minR = Math.min(minR, r); maxR = Math.max(maxR, r);
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= columns || nr >= rows) continue;
        const next = nr * columns + nc;
        if (changed[next] === 1) { changed[next] = 2; stack.push(next); }
      }
    }
    boxes.push({ x: minC * cell, y: minR * cell, width: Math.min(width, (maxC + 1) * cell) - minC * cell, height: Math.min(height, (maxR + 1) * cell) - minR * cell });
  }
  return { ratio: count / (width * height), boxes };
}

/** Height of the band at the top of an iPhone screen that belongs to the system: the status bar and the Dynamic Island. */
export const statusBarPoints = 62;

/**
 * Compares two stored stills. Boxes come back in points. `skipTopPoints` leaves a band at the top out:
 * the status bar is the system's, and what it shows (a location arrow, a call in the island) is not a change to the app.
 */
export async function compareStills(was: string | Sharp, is: string | Sharp, scale: number, skipTopPoints = 0): Promise<Difference> {
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('A still comparison needs a finite, positive scale.');
  const [before, after] = await Promise.all([readPixels(was), readPixels(is)]);
  const found = difference(before, after, 10, 24, skipTopPoints * scale);
  const points = (n: number) => Math.round((n / scale) * 100) / 100;
  return { ratio: found.ratio, boxes: found.boxes.map((b) => ({ x: points(b.x), y: points(b.y), width: points(b.width), height: points(b.height) })) };
}
