// Where the fixture lives on disk, and how its images are read back.
// Used by the build script and by the dev server, which serves them the way the daemon will.
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const OUT_DIR = join(here, 'out');
export const IMAGE_DIR = join(OUT_DIR, 'images');
export const SCALED_DIR = join(OUT_DIR, 'scaled');
export const LOG_FILE = join(OUT_DIR, 'log.json');

export function hashOf(bytes: Uint8Array): string {
  // The first half of a SHA-256, as the daemon names its images.
  return createHash('sha256').update(bytes).digest('hex').slice(0, 32);
}

export function isHash(text: string): boolean {
  return /^[0-9a-f]{32}$/.test(text);
}

/** Width and height of a PNG, read from its header. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 24 || view.getUint32(0) !== 0x89504e47 || view.getUint32(12) !== 0x49484452) {
    throw new Error('Not a PNG.');
  }
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

export interface ServedImage {
  bytes: Uint8Array;
  type: string;
}

const inFlight = new Map<string, Promise<ServedImage | null>>();

/**
 * The stored image, or a copy scaled to `width` pixels. Scaled copies are made once and kept.
 * Returns null when there is no image with that hash.
 */
export async function readImage(hash: string, width?: number): Promise<ServedImage | null> {
  if (!isHash(hash)) return null;
  const original = join(IMAGE_DIR, `${hash}.png`);
  if (!(await exists(original))) return null;
  if (width === undefined) return { bytes: await readFile(original), type: 'image/png' };

  const w = Math.max(16, Math.min(4096, Math.round(width)));
  const key = `${hash}-${w}`;
  const running = inFlight.get(key);
  if (running) return running;
  const job = (async (): Promise<ServedImage | null> => {
    const cached = join(SCALED_DIR, `${key}.webp`);
    if (await exists(cached)) return { bytes: await readFile(cached), type: 'image/webp' };
    const bytes = await readFile(original);
    if (w >= pngSize(bytes).width) return { bytes, type: 'image/png' };
    const { default: sharp } = await import('sharp');
    const scaled = await sharp(bytes).resize({ width: w }).webp({ quality: 82 }).toBuffer();
    await mkdir(SCALED_DIR, { recursive: true });
    await writeFile(cached, scaled);
    return { bytes: scaled, type: 'image/webp' };
  })();
  inFlight.set(key, job);
  try {
    return await job;
  } finally {
    inFlight.delete(key);
  }
}
