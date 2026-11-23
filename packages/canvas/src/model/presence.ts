// Other people on a shared canvas: their colours, what we send about ourselves and how often, following someone.
// Pure, apart from the timers the sender is given.
import type { Presence, ViewMode } from '@avec/protocol';
import type { Size, Viewport } from '../viewport/math.ts';

/** A small calm set that reads on the canvas in light and dark, with white text on it. */
export const PEOPLE_COLOURS = ['#e5484d', '#f76b15', '#30a46c', '#12a594', '#0090ff', '#3e63dd', '#8e4ec6', '#d6409f'] as const;

/** A person's colour: from their id, so it is the same in every browser. */
export function colourFor(personId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < personId.length; i++) {
    h ^= personId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return PEOPLE_COLOURS[h % PEOPLE_COLOURS.length]!;
}

/** One or two letters for a face. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = [...words[0]!][0] ?? '';
  const last = words.length > 1 ? ([...words.at(-1)!][0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** What we tell others about where we look: the middle of the page in layout units, and the zoom. */
export function viewportOf(v: Viewport, size: Size, view: ViewMode): NonNullable<Presence['viewport']> {
  return { view, x: round((size.width / 2 - v.x) / v.k), y: round((size.height / 2 - v.y) / v.k), zoom: round(v.k, 1000) };
}

/** Their viewport on our page: the same middle, the same zoom, whatever the size of our window. */
export function viewportFrom(p: NonNullable<Presence['viewport']>, size: Size): Viewport {
  return { x: size.width / 2 - p.x * p.zoom, y: size.height / 2 - p.y * p.zoom, k: p.zoom };
}

const round = (n: number, by = 10) => Math.round(n * by) / by;

/** What someone has selected, named so everyone's canvas finds it: a still, a thread, or a picture. */
export type Selected = { kind: 'frame' | 'thread' | 'media'; id: string };

export function selectionName(s: Selected | null): string | undefined {
  return s ? `${s.kind}:${s.id}` : undefined;
}

export function parseSelectionName(name: string | undefined): Selected | null {
  const m = name ? /^(frame|thread|media):(.{1,190})$/.exec(name) : null;
  return m ? { kind: m[1] as Selected['kind'], id: m[2]! } : null;
}

/**
 * Sends our presence no more often than every `gapMs`, and only when it changed: a cursor that does not move
 * sends nothing, so an idle canvas lets its room sleep. Nothing runs on a timer except the one trailing send
 * that follows a change made too soon after the last. While the page is hidden nothing is sent.
 */
export class PresenceSender {
  #send: (p: Presence) => void;
  #now: () => number;
  #later: (fn: () => void, ms: number) => unknown;
  #cancel: (t: unknown) => void;
  #gap: number;
  #current: Presence = {};
  #lastSent = '{}';
  #lastAt = -Infinity;
  #timer: unknown = null;
  #hidden = false;

  constructor(send: (p: Presence) => void, options: { gapMs?: number; now?: () => number; later?: (fn: () => void, ms: number) => unknown; cancel?: (t: unknown) => void } = {}) {
    this.#send = send;
    this.#gap = options.gapMs ?? 40;
    this.#now = options.now ?? (() => performance.now());
    this.#later = options.later ?? ((fn, ms) => setTimeout(fn, ms));
    this.#cancel = options.cancel ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  }

  /** Changes part of what we show; a part set to undefined is gone. */
  set(patch: Partial<Presence>): void {
    const next: Presence = { ...this.#current };
    for (const [key, value] of Object.entries(patch) as [keyof Presence, unknown][]) {
      if (value === undefined) delete next[key];
      else (next as Record<string, unknown>)[key] = value;
    }
    this.#current = next;
    this.#flush();
  }

  get current(): Presence {
    return this.#current;
  }

  /** The page is hidden: our cursor and chat go (one message), then nothing until it shows again. */
  hide(): void {
    if (this.#hidden) return;
    this.set({ cursor: undefined, chat: undefined });
    this.#hidden = true;
    this.#stopTimer();
  }

  show(): void {
    this.#hidden = false;
    this.#flush();
  }

  /** After a reconnect, others know nothing of us: say it again on the next change. */
  forget(): void {
    this.#lastSent = '';
  }

  stop(): void {
    this.#stopTimer();
  }

  #stopTimer(): void {
    if (this.#timer !== null) this.#cancel(this.#timer);
    this.#timer = null;
  }

  #flush(): void {
    if (this.#hidden) return;
    const text = JSON.stringify(this.#current);
    if (text === this.#lastSent) {
      this.#stopTimer();
      return;
    }
    const wait = this.#lastAt + this.#gap - this.#now();
    if (wait <= 0) {
      this.#stopTimer();
      this.#lastSent = text;
      this.#lastAt = this.#now();
      this.#send(this.#current);
      return;
    }
    // Too soon: once, the newest, when its time comes.
    this.#timer ??= this.#later(() => {
      this.#timer = null;
      this.#flush();
    }, wait);
  }
}

/** Eases a shown position toward where it should be: 30 updates a second look continuous at 60 frames. */
export function ease(shown: number, target: number, dtMs: number, halfLifeMs = 45): number {
  const t = 1 - 0.5 ** (dtMs / halfLifeMs);
  const next = shown + (target - shown) * t;
  return Math.abs(target - next) < 0.05 ? target : next;
}
