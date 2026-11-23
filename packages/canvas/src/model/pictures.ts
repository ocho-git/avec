// Pictures pasted or dropped onto the canvas. Pure.

/** Points: a phone screenshot comes in at the size of the stills beside it. */
const PHONE_WIDTH = 402;

/**
 * How wide to place a picture, in layout units. A phone screenshot (tall, wider than a still) gets the
 * width of a still; anything else half its pixel width, kept between 240 and 640, and never wider than it is.
 */
export function pictureWidth(width: number, height: number): number {
  if (width <= 0 || height <= 0) return PHONE_WIDTH;
  if (height / width >= 1.7 && width >= PHONE_WIDTH) return PHONE_WIDTH;
  return Math.round(Math.min(width, Math.max(240, Math.min(640, width / 2))));
}

/** The place for a picture centred on a point, in layout units, and the image record that goes with it. */
export function placePicture(at: { x: number; y: number }, image: { hash: string; width: number; height: number }) {
  const width = pictureWidth(image.width, image.height);
  const height = (width * image.height) / image.width;
  return {
    place: { x: Math.round(at.x - width / 2), y: Math.round(at.y - height / 2), width },
    // Only the image's own fields: whatever else came with the answer (such as `ok`) stays out of the log.
    image: { hash: image.hash, width: image.width, height: image.height, scale: image.width / width },
  };
}

export const PICTURE_TYPES = ['image/png', 'image/jpeg'] as const;
export const PICTURE_LIMIT = 20_000_000;

/** Why a file cannot be added, or null when it can. */
export function pictureProblem(file: { type: string; size: number }): string | null {
  if (!(PICTURE_TYPES as readonly string[]).includes(file.type)) return 'Only PNG and JPEG pictures can be added.';
  if (file.size > PICTURE_LIMIT) return 'A picture can be at most 20 MB.';
  return null;
}
