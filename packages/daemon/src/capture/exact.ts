// The exact still of a state, from its size preview and one picture on screen (docs/FAST-CAPTURE.md).
//
// The preview drawn off screen at the project's own size is the whole state, a scrolling one included, and matches the
// simulator except for the status bar, which it does not draw. So the exact still is that preview with the status bar
// taken from one picture of the first screen on screen, and only after the rest of that first screen has been checked
// against the top of the preview. Where they differ, the preview stays, marked as one. Nothing is scrolled or stitched.
import sharp, { type Sharp } from 'sharp';

/** How much of the compared part may differ before the screen is taken not to show what the preview shows. */
export const MATCH = 0.002;

export type Joined = { png: Buffer; differing: number } | { differing: number; why: string };

/**
 * `screen`: the picture on screen. `whole`: the preview, as wide, and as high or higher. `barPx`: the status bar's
 * band at the top, taken from the screen. `pinnedBottomPx`: a bar at the bottom of the screen that stays put while
 * the rest scrolls; in a whole preview it is at the very bottom, so it is left out of the comparison.
 */
export async function joinStatusBar(screen: Buffer, whole: Sharp | Buffer, barPx: number, pinnedBottomPx = 0): Promise<Joined> {
  const [a, b] = await Promise.all([
    sharp(screen).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    (Buffer.isBuffer(whole) ? sharp(whole) : whole.clone()).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  const { width, height } = a.info;
  if (b.info.width !== width || b.info.height < height) return { differing: 1, why: `the screen is ${width}×${height} and its preview ${b.info.width}×${b.info.height}` };
  // A pixel differs when one channel is more than 24 apart: edges drawn a little differently do not count.
  const from = Math.max(0, barPx), to = height - Math.max(0, pinnedBottomPx);
  let differ = 0;
  for (let y = from; y < to; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width * 4; x += 4) {
      const i = row + x;
      if (Math.abs(a.data[i]! - b.data[i]!) > 24 || Math.abs(a.data[i + 1]! - b.data[i + 1]!) > 24 || Math.abs(a.data[i + 2]! - b.data[i + 2]!) > 24) differ++;
    }
  }
  const differing = to > from ? differ / ((to - from) * width) : 0;
  if (differing > MATCH) return { differing, why: `the screen differed from its preview in ${(differing * 100).toFixed(1)}% of it` };
  const bar = await sharp(screen).extract({ left: 0, top: 0, width, height: Math.min(barPx, height) }).png().toBuffer();
  const png = await (Buffer.isBuffer(whole) ? sharp(whole) : whole.clone()).composite([{ input: bar, left: 0, top: 0 }]).png().toBuffer();
  return { png, differing };
}
