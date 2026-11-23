// The lane's simulator, live in the canvas: what a canvas may send to it.
// Touches, keys of a keyboard, and the home button. serve-sim's own socket takes more (debug options, memory
// warnings, a host shell when enabled); none of that is reachable through the daemon. Everything here acts
// inside the simulated phone, never on the Mac.

export interface Touch {
  type: 'begin' | 'move' | 'end';
  /** 0 to 1 across the screen. */
  x: number;
  /** 0 to 1 down the screen. */
  y: number;
}

export interface Key {
  type: 'key';
  phase: 'down' | 'up';
  /** USB keyboard usage, which is what the simulator takes. */
  usage: number;
}

export interface Button {
  type: 'button';
  button: 'home';
}

export type Input = Touch | Key | Button;

/**
 * Keys by where they sit on the keyboard (`KeyboardEvent.code`), as USB usages. The simulator reads them
 * as a US keyboard. A key that is not in this table is not sent.
 */
const usages: Record<string, number> = {
  Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Space: 44, Minus: 45, Equal: 46, BracketLeft: 47, BracketRight: 48, Backslash: 49,
  Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56, Delete: 76,
  ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82,
  ShiftLeft: 225, AltLeft: 226, ShiftRight: 229, AltRight: 230,
  Digit0: 39,
};
for (let i = 0; i < 26; i++) usages[`Key${String.fromCharCode(65 + i)}`] = 4 + i;
for (let i = 1; i <= 9; i++) usages[`Digit${i}`] = 29 + i;

/** The usage for a key, or undefined when it is not one a canvas may send. */
export const usageOf = (code: string): number | undefined => (Object.hasOwn(usages, code) ? usages[code] : undefined);

/** Something a canvas may send to the simulator, or null for anything else. */
export function parseInput(raw: string): Input | null {
  if (raw.length > 200) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null) return null;
  const { type, x, y, phase, code, button } = m as Record<string, unknown>;
  if (type === 'key') {
    const usage = typeof code === 'string' ? usageOf(code) : undefined;
    return (phase === 'down' || phase === 'up') && usage !== undefined ? { type, phase, usage } : null;
  }
  if (type === 'button') return button === 'home' ? { type, button } : null;
  if (type !== 'begin' && type !== 'move' && type !== 'end') return null;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { type, x, y };
}

/** A touch from a canvas, or null for anything else. */
export function parseTouch(raw: string): Touch | null {
  const input = parseInput(raw);
  return input && input.type !== 'key' && input.type !== 'button' ? input : null;
}
