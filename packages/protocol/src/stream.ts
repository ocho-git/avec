// A simulator's live stream comes in sizes, so nobody is sent more than their screen can show or their
// connection can carry. Named by how many pixels there are to a point of the simulator's screen.
export const RUNGS = ['1x', '2x', '3x'] as const;
export type Rung = (typeof RUNGS)[number];

export const isRung = (value: unknown): value is Rung => typeof value === 'string' && (RUNGS as readonly string[]).includes(value);

/** What someone watching from elsewhere gets until they say otherwise: as sharp as a Retina screen shows. */
export const DEFAULT_RUNG: Rung = '2x';

/**
 * On the way from a Mac to the room every piece of video has one byte in front saying which size it is.
 * 1, 2 or 3; never 0, which is how a piece without the byte starts (its length, always under 16 MB).
 */
export const rungByte = (rung: Rung): number => RUNGS.indexOf(rung) + 1;
export const rungOfByte = (byte: number | undefined): Rung | undefined => (byte !== undefined && byte >= 1 && byte <= RUNGS.length ? RUNGS[byte - 1] : undefined);

/** Size and rate of a rung for a screen measured in points. 3x is the simulator's own stream, untouched. */
export function rungSize(rung: Rung, screen: { width: number; height: number }): { width: number; height: number; rate: number } {
  const scale = rung === '1x' ? 1 : rung === '2x' ? 2 : 3;
  const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(screen.width * scale), height: even(screen.height * scale), rate: rung === '3x' ? 60 : 30 };
}

/** The sharpest rung a panel can actually show: its width in CSS pixels times the display's density. */
export function rungFor(panelWidth: number, density: number, screenWidth: number): Rung {
  const shown = (panelWidth * density) / screenWidth;
  // A little slack: a panel a few pixels wider than a rung does not need the next one up.
  return shown <= 1.15 ? '1x' : shown <= 2.3 ? '2x' : '3x';
}
