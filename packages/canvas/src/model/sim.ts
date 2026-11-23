// The lane's simulator, live in a floating panel. Pure: touches as shares of the screen, how often moves go out,
// and where the panel sits.
import type { ScreenMap } from '@avec/protocol';

export type TouchType = 'begin' | 'move' | 'end';
export interface Touch {
  type: TouchType;
  x: number;
  y: number;
}

/** A key on the simulator's keyboard, by `KeyboardEvent.code`; the daemon maps it and drops what it does not know. */
export interface KeyPress {
  type: 'key';
  phase: 'down' | 'up';
  code: string;
}
/** A hardware button. */
export interface ButtonPress {
  type: 'button';
  button: 'home';
}
export type SimMessage = Touch | KeyPress | ButtonPress;

/**
 * A key event to what the simulator gets, or null: nothing with Cmd or Ctrl held (those stay the page's), and
 * nothing without a code. Escape is not sent: it lets go of the simulator.
 */
export function keyFor(e: { code: string; metaKey: boolean; ctrlKey: boolean }, phase: 'down' | 'up'): KeyPress | null {
  if (!e.code || e.code === 'Escape') return null;
  if (phase === 'down' && (e.metaKey || e.ctrlKey)) return null;
  return { type: 'key', phase, code: e.code };
}

/**
 * Keys held down on the simulator. A key that went down there must come up there, even when focus moves away
 * first, or the simulator keeps it held.
 */
export class HeldKeys {
  private readonly held = new Set<string>();
  down(code: string): void {
    this.held.add(code);
  }
  /** Whether this key was down (so its up goes out). */
  up(code: string): boolean {
    return this.held.delete(code);
  }
  /** Every key still held, let go of, in the order they went down. */
  release(): KeyPress[] {
    const out = [...this.held].map((code): KeyPress => ({ type: 'key', phase: 'up', code }));
    this.held.clear();
    return out;
  }
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round = (v: number) => Math.round(v * 10000) / 10000;

/**
 * A point on the page to a touch on the simulator's screen, as a share of it (0 to 1). A press must start on the
 * screen (null otherwise); a drag that leaves it is held at its edge, as a finger on glass would be.
 */
export function touchAt(type: TouchType, at: { x: number; y: number }, screen: { left: number; top: number; width: number; height: number }): Touch | null {
  if (screen.width <= 0 || screen.height <= 0) return null;
  const x = (at.x - screen.left) / screen.width;
  const y = (at.y - screen.top) / screen.height;
  if (type === 'begin' && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
  return { type, x: round(clamp01(x)), y: round(clamp01(y)) };
}

/**
 * Moves go out no faster than the stream can show them. A move that comes too soon waits; the newest one waiting
 * goes out at the next chance, and before an `end`, so a drag always arrives where the finger lifted.
 */
export class MoveGate {
  private last = -Infinity;
  private waiting: Touch | null = null;
  private readonly gapMs: number;
  constructor(gapMs = 1000 / 60) {
    this.gapMs = gapMs;
  }

  /** What to send now for this touch, in order (possibly nothing). */
  offer(touch: Touch, now: number): Touch[] {
    if (touch.type === 'begin') {
      this.waiting = null;
      this.last = now;
      return [touch];
    }
    if (touch.type === 'end') {
      const out = this.waiting ? [this.waiting, touch] : [touch];
      this.waiting = null;
      return out;
    }
    if (now - this.last >= this.gapMs) {
      this.waiting = null;
      this.last = now;
      return [touch];
    }
    this.waiting = touch;
    return [];
  }

  /** The move that waited, once its time has come (called from a timer or the next frame). */
  due(now: number): Touch | null {
    if (!this.waiting || now - this.last < this.gapMs) return null;
    const t = this.waiting;
    this.waiting = null;
    this.last = now;
    return t;
  }
}

// Where the panel sits --------------------------------------------------------------------------------------------

/** The panel's place on the page: its top left corner and the width of the screen in it, in page pixels. */
export interface SimPlace {
  open: boolean;
  x: number;
  y: number;
  width: number;
}

/** Page pixels around the screen inside the panel: the head above, the outline around it. */
export const SIM_HEAD = 40;
export const SIM_EDGE = 10;
export const SIM_MIN = 140;

export function simPanelSize(place: { width: number }, screen: { width: number; height: number }): { width: number; height: number } {
  const ratio = screen.width > 0 ? screen.height / screen.width : 874 / 402;
  return { width: place.width + SIM_EDGE * 2, height: SIM_HEAD + place.width * ratio + SIM_EDGE * 2 };
}

/**
 * Keeps the panel on the page: no wider or taller than the room it has, and with its head always reachable.
 * `room` is the page area it may use (below the bar).
 */
export function fitSimPlace(place: SimPlace, screen: { width: number; height: number }, room: { left: number; top: number; width: number; height: number }): SimPlace {
  const ratio = screen.width > 0 ? screen.height / screen.width : 874 / 402;
  const maxByHeight = (room.height - SIM_HEAD - SIM_EDGE * 2) / ratio;
  const maxWidth = Math.max(SIM_MIN, Math.min(room.width - SIM_EDGE * 2, maxByHeight, 640));
  const width = Math.round(Math.min(maxWidth, Math.max(SIM_MIN, place.width)));
  const size = simPanelSize({ width }, screen);
  const x = Math.round(Math.min(room.left + room.width - size.width, Math.max(room.left, place.x)));
  const y = Math.round(Math.min(room.top + room.height - size.height, Math.max(room.top, place.y)));
  return { open: place.open, x: Math.max(room.left, x), y: Math.max(room.top, y), width };
}

/** Where the panel first appears: at the right, below the bar, about a third of the room tall. */
export function firstSimPlace(screen: { width: number; height: number }, room: { left: number; top: number; width: number; height: number }): SimPlace {
  const ratio = screen.width > 0 ? screen.height / screen.width : 874 / 402;
  const width = Math.max(SIM_MIN, Math.min(260, (room.height * 0.62 - SIM_HEAD) / ratio));
  const size = simPanelSize({ width }, screen);
  return fitSimPlace({ open: true, x: room.left + room.width - size.width - 16, y: room.top + 16, width }, screen, room);
}

export function parseSimPlace(raw: unknown): SimPlace | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const p = raw as Partial<SimPlace>;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!ok(p.x) || !ok(p.y) || !ok(p.width) || p.width <= 0) return undefined;
  return { open: p.open === true, x: p.x, y: p.y, width: p.width };
}

/** Whether a screen and state can be opened live: it has a preview, and the app has a host to show it in. */
export function canOpenLive(map: ScreenMap | undefined, screenId: string, stateId: string | undefined): boolean {
  if (!map?.app.previewHost) return false;
  const screen = map.screens.find((s) => s.id === screenId);
  const state = stateId === undefined ? screen?.states[0] : screen?.states.find((s) => s.id === stateId);
  return state?.preview !== undefined;
}
