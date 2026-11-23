// Compares two stills of the same screen and says where they differ, for before and after.
// Pixels are read by converting to BMP with macOS's own `sips`, so no image library is needed.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Rect } from '@avec/protocol';

const run = promisify(execFile);

export interface Pixels {
  width: number;
  height: number;
  /** Bytes per pixel in `data`: 3 or 4. Blue, green, red first, as BMP stores them. */
  channels: number;
  /** Bytes per row, rows padded to four bytes. */
  stride: number;
  /** True when the first row in `data` is the top of the picture. */
  topDown: boolean;
  data: Buffer;
}

export async function readPixels(imagePath: string): Promise<Pixels> {
  const dir = mkdtempSync(join(tmpdir(), 'avec-diff-'));
  try {
    const bmp = join(dir, 'p.bmp');
    await run('sips', ['-s', 'format', 'bmp', imagePath, '--out', bmp]);
    return parseBmp(readFileSync(bmp));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function parseBmp(file: Buffer): Pixels {
  if (file.toString('latin1', 0, 2) !== 'BM') throw new Error('Not a BMP file.');
  const offset = file.readUInt32LE(10), width = file.readInt32LE(18), rawHeight = file.readInt32LE(22), bits = file.readUInt16LE(28);
  if (bits !== 24 && bits !== 32) throw new Error(`Unsupported BMP depth: ${bits} bits.`);
  const channels = bits / 8, stride = Math.ceil((width * channels) / 4) * 4;
  return { width, height: Math.abs(rawHeight), channels, stride, topDown: rawHeight < 0, data: file.subarray(offset) };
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
export async function compareStills(beforePath: string, afterPath: string, scale: number, skipTopPoints = 0): Promise<Difference> {
  const [before, after] = await Promise.all([readPixels(beforePath), readPixels(afterPath)]);
  const found = difference(before, after, 10, 24, skipTopPoints * scale);
  const points = (n: number) => Math.round((n / scale) * 100) / 100;
  return { ratio: found.ratio, boxes: found.boxes.map((b) => ({ x: points(b.x), y: points(b.y), width: points(b.width), height: points(b.height) })) };
}
