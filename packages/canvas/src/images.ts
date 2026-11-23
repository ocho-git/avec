// Image addresses and which size to ask for. Pure.
// Images are named by the hash of their bytes: `/images/<hash>`, or `?w=<pixels>` for a scaled copy.
// The daemon serves the same addresses, so nothing here knows where the image comes from.
import { thumbnailWidths, type StoredImage } from '@avec/protocol';

/**
 * The width to ask for when an image is drawn `devicePixels` wide, or undefined for the stored image.
 * Picks the smallest copy that is at least as wide as it is drawn, so it is never scaled up.
 */
export function pickWidth(devicePixels: number, image: StoredImage): number | undefined {
  for (const w of thumbnailWidths) {
    if (w >= image.width) return undefined;
    if (w >= devicePixels) return w;
  }
  return undefined;
}

export function imageUrl(base: string, hash: string, width?: number): string {
  return `${base}/images/${hash}${width === undefined ? '' : `?w=${width}`}`;
}

/** The density pictures are picked for: a phone's 3x looks the same at canvas sizes at 2x, for 44% fewer pixels. */
export function pickDensity(devicePixelRatio: number): number {
  return Math.min(2, Math.max(1, devicePixelRatio || 1));
}

/** Bytes a picture takes once decoded, at the width it is asked for (undefined: the stored picture). */
export function decodedBytes(image: StoredImage, width: number | undefined): number {
  const w = Math.min(width ?? image.width, image.width);
  return w * Math.round((w * image.height) / image.width) * 4;
}

export interface Wanted {
  key: string;
  image: StoredImage;
  /** How wide it is drawn, in device pixels. */
  devicePixels: number;
  /** How far from the middle of the view (any unit): the farthest give way first. */
  distance: number;
}

/**
 * The width to ask for each picture, keeping all of them together within `budget` decoded bytes: each gets what it is
 * drawn at, and while the total is over, the farthest from the middle steps down one size, then the next. Never below
 * the smallest size. This is what keeps a phone from holding hundreds of MB of pictures.
 */
export function withinBudget(items: readonly Wanted[], budget: number): Map<string, number | undefined> {
  const out = new Map<string, number | undefined>();
  for (const i of items) out.set(i.key, pickWidth(i.devicePixels, i.image));
  const total = () => items.reduce((a, i) => a + decodedBytes(i.image, out.get(i.key)), 0);
  let sum = total();
  if (sum <= budget) return out;
  const steps = (image: StoredImage) => [...thumbnailWidths.filter((w) => w < image.width), undefined] as (number | undefined)[];
  const far = [...items].sort((a, b) => b.distance - a.distance);
  // Round after round, farthest first, one size down each, until within the budget or all are as small as they go.
  for (let moved = true; sum > budget && moved; ) {
    moved = false;
    for (const i of far) {
      if (sum <= budget) break;
      const ladder = steps(i.image);
      const at = ladder.indexOf(out.get(i.key));
      if (at <= 0) continue;
      const next = ladder[at - 1];
      sum += decodedBytes(i.image, next) - decodedBytes(i.image, out.get(i.key));
      out.set(i.key, next);
      moved = true;
    }
  }
  return out;
}

/** How many decoded bytes the canvas may hold in pictures: less on a touch device, where Safari closes heavy tabs. */
export function pictureBudget(coarsePointer: boolean): number {
  return (coarsePointer ? 150 : 400) * 1_000_000;
}
