// The lane's simulator, live in the canvas: what a canvas may send to it.
// Only touches. serve-sim's own socket takes more (keys, buttons, a host shell when enabled); none of that
// is reachable through the daemon.

export interface Touch {
  type: 'begin' | 'move' | 'end';
  /** 0 to 1 across the screen. */
  x: number;
  /** 0 to 1 down the screen. */
  y: number;
}

/** A touch from a canvas, or null for anything else. */
export function parseTouch(raw: string): Touch | null {
  if (raw.length > 200) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null) return null;
  const { type, x, y } = m as Record<string, unknown>;
  if (type !== 'begin' && type !== 'move' && type !== 'end') return null;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { type, x, y };
}
