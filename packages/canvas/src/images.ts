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
