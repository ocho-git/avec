// The exact still of a state, from its size preview and one picture on screen (docs/FAST-CAPTURE.md).
//
// The preview drawn off screen at the project's own size is the whole state, a scrolling one included, and matches the
// simulator except for the status bar, which it does not draw. So the exact still is that preview with the status bar
// taken from one picture of the first screen on screen, and only after the rest of that first screen has been checked
// against the top of the preview. Where they differ, the preview stays, marked as one. Nothing is scrolled or stitched.
//
// Live content (a map, Look Around, a web view, video) loads and moves on its own and never matches pixel for pixel.
// The host says where it is; there the comparison looks away, and the exact still shows what was on screen.
import sharp, { type Sharp } from 'sharp';

/** How much of the compared part may differ before the screen is taken not to show what the preview shows. */
export const MATCH = 0.002;

export type Joined = { png: Buffer; differing: number } | { differing: number; why: string };

/** A rectangle in pixels of the pictures. */
export interface PixelRect { x: number; y: number; width: number; height: number }

/**
 * `screen`: the picture on screen. `whole`: the preview, as wide, and as high or higher. `barPx`: the status bar's
 * band at the top, taken from the screen. `pinnedBottomPx`: a bar at the bottom of the screen that stays put while
 * the rest scrolls; in a whole preview it is at the very bottom, so it is left out of the comparison. `live`: where
 * live content is, on screen and in the preview: not compared; inside the ones `fromScreen` names, the screen's pixels
 * go into the exact still.
 */
export async function joinStatusBar(screen: Buffer, whole: Sharp | Buffer, barPx: number, pinnedBottomPx = 0, live: { ignore: PixelRect[]; fromScreen: PixelRect[] } = { ignore: [], fromScreen: [] }): Promise<Joined> {
  const [a, b] = await Promise.all([
    sharp(screen).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    (Buffer.isBuffer(whole) ? sharp(whole) : whole.clone()).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  const { width, height } = a.info;
  if (b.info.width !== width || b.info.height < height) return { differing: 1, why: `the screen is ${width}×${height} and its preview ${b.info.width}×${b.info.height}` };
  const from = Math.max(0, barPx), to = height - Math.max(0, pinnedBottomPx);
  // Rows of the compared band, each with the spans live content takes, left out.
  const away = (x: number, y: number) => live.ignore.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
  // A pixel differs when one channel is more than 24 apart: edges drawn a little differently do not count.
  let differ = 0, compared = 0;
  for (let y = from; y < to; y++) {
    const row = y * width * 4;
    const rowAway = live.ignore.some((r) => y >= r.y && y < r.y + r.height);
    for (let x = 0; x < width; x++) {
      if (rowAway && away(x, y)) continue;
      compared++;
      const i = row + x * 4;
      if (Math.abs(a.data[i]! - b.data[i]!) > 24 || Math.abs(a.data[i + 1]! - b.data[i + 1]!) > 24 || Math.abs(a.data[i + 2]! - b.data[i + 2]!) > 24) differ++;
    }
  }
  const differing = compared ? differ / compared : 0;
  if (differing > MATCH) return { differing, why: `the screen differed from its preview in ${(differing * 100).toFixed(1)}% of it` };
  // The status bar, and live content as it was on screen, within the first screen below the bar.
  const parts = [{ left: 0, top: 0, width, height: Math.min(barPx, height) }, ...live.fromScreen.map((r) => {
    const top = Math.max(from, Math.round(r.y)), bottom = Math.min(to, Math.round(r.y + r.height));
    const left = Math.max(0, Math.round(r.x)), right = Math.min(width, Math.round(r.x + r.width));
    return { left, top, width: right - left, height: bottom - top };
  })].filter((p) => p.width > 0 && p.height > 0);
  const inputs = await Promise.all(parts.map(async (p) => ({ input: await sharp(screen).extract(p).png().toBuffer(), left: p.left, top: p.top })));
  const png = await (Buffer.isBuffer(whole) ? sharp(whole) : whole.clone()).composite(inputs).png().toBuffer();
  return { png, differing };
}
