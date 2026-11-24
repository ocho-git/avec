// The corner radius of a phone's screen, in points, from the screen's size in points. Pure.
//
// Values are the ones usually quoted for each iPhone's display (Apple does not publish them), so treat them as
// close, not exact. A size not in the table falls back to the screen's shape: a modern tall phone is about 14% of
// its width, a phone with a home button (about 16:9) has square corners.

const KNOWN: { width: number; height: number; radius: number }[] = [
  { width: 375, height: 812, radius: 39 }, // X, XS, 11 Pro
  { width: 414, height: 896, radius: 39 }, // XR, XS Max, 11, 11 Pro Max
  { width: 360, height: 780, radius: 44 }, // 12 mini, 13 mini
  { width: 390, height: 844, radius: 47.33 }, // 12, 13, 14
  { width: 428, height: 926, radius: 53.33 }, // 12 Pro Max, 13 Pro Max, 14 Plus
  { width: 393, height: 852, radius: 55 }, // 14 Pro, 15, 15 Pro, 16
  { width: 430, height: 932, radius: 55 }, // 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
  { width: 402, height: 874, radius: 62 }, // 16 Pro
  { width: 440, height: 956, radius: 62 }, // 16 Pro Max
];

/** Within a point or two: the same phone, drawn a little differently. */
const CLOSE = 2;

export function cornerRadius(width: number, height: number): number {
  if (!(width > 0) || !(height > 0)) return 0;
  const known = KNOWN.find((d) => Math.abs(d.width - width) <= CLOSE && Math.abs(d.height - height) <= CLOSE);
  if (known) return known.radius;
  const tall = height / width;
  // A tablet: a small, even radius.
  if (tall < 1.5) return Math.min(18, width * 0.03);
  // A phone with a home button: square.
  if (tall < 1.9) return 0;
  return Math.round(width * 0.14 * 100) / 100;
}
