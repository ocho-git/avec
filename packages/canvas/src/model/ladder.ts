// Which size of the simulator stream to watch. Pure, so the rules can be tested.
//
// It starts at the sharpest size the panel can show. It steps down one size when the picture falls behind:
// skipping ahead twice within a few seconds, or the round trip to the room over half a second twice in a row (the
// pong comes back behind the video, so a slow connection shows as a slow pong). It steps up one size after a calm
// spell, never past what the panel can show. Never by "wifi or cellular": only by what is measured. A size chosen by
// hand turns all of this off.
import { RUNGS, type Rung } from '@avec/protocol';

export const LADDER = {
  /** Two skips within this long: step down. */
  skipWindowMs: 5000,
  /** A round trip over this, twice in a row: step down. */
  slowPingMs: 500,
  /** Calm: no skip, and every round trip under this... */
  calmPingMs: 150,
  /** ...for this long: step up. */
  calmForMs: 25_000,
  /** After stepping down, no step up for this long. */
  holdAfterDownMs: 25_000,
  /** A step up that had to be undone within this long... */
  bounceMs: 10_000,
  /** ...means no step up for this long. */
  holdAfterBounceMs: 60_000,
};

export interface Ladder {
  /** The size being watched. */
  rung: Rung;
  /** The sharpest the panel can show. */
  cap: Rung;
  /** Chosen by hand: no stepping. */
  pinned: Rung | null;
  skips: number[];
  slowPings: number;
  /** Since when it has been calm (no skip, pings fast), or null while not. */
  calmSince: number;
  lastUp: number;
  noUpUntil: number;
  /** Why the size last changed, for the readout. */
  why: string;
}

const at = (r: Rung) => RUNGS.indexOf(r);
const lower = (r: Rung): Rung => RUNGS[Math.max(0, at(r) - 1)]!;
const higher = (r: Rung): Rung => RUNGS[Math.min(RUNGS.length - 1, at(r) + 1)]!;
const least = (a: Rung, b: Rung): Rung => (at(a) <= at(b) ? a : b);

export function startLadder(cap: Rung, pinned: Rung | null, now: number): Ladder {
  return { rung: pinned ?? cap, cap, pinned, skips: [], slowPings: 0, calmSince: now, lastUp: -Infinity, noUpUntil: now, why: pinned ? 'chosen' : 'fits the panel' };
}

export type LadderEvent =
  | { kind: 'skip' }
  | { kind: 'ping'; ms: number }
  | { kind: 'cap'; cap: Rung }
  | { kind: 'pin'; rung: Rung | null }
  | { kind: 'tick' };

function down(l: Ladder, now: number, why: string): Ladder {
  if (at(l.rung) === 0) return { ...l, skips: [], slowPings: 0, calmSince: now };
  const bounced = now - l.lastUp < LADDER.bounceMs;
  return { ...l, rung: lower(l.rung), skips: [], slowPings: 0, calmSince: now, noUpUntil: now + (bounced ? LADDER.holdAfterBounceMs : LADDER.holdAfterDownMs), why };
}

/** The ladder after something happened at `now` (ms). */
export function ladderStep(l: Ladder, e: LadderEvent, now: number): Ladder {
  if (e.kind === 'pin') {
    if (e.rung) return { ...l, pinned: e.rung, rung: e.rung, why: 'chosen' };
    return { ...startLadder(l.cap, null, now), noUpUntil: now };
  }
  if (e.kind === 'cap') {
    if (l.pinned) return { ...l, cap: e.cap };
    // A smaller panel: down to what it shows at once. A larger one: up to it, unless it recently had to step down.
    if (at(e.cap) < at(l.rung)) return { ...l, cap: e.cap, rung: e.cap, why: 'fits the panel' };
    if (at(e.cap) > at(l.cap) && now >= l.noUpUntil) return { ...l, cap: e.cap, rung: e.cap, calmSince: now, why: 'fits the panel' };
    return { ...l, cap: e.cap };
  }
  if (l.pinned) return l;
  if (e.kind === 'skip') {
    const skips = [...l.skips.filter((t) => now - t <= LADDER.skipWindowMs), now];
    if (skips.length >= 2) return down(l, now, 'fell behind');
    return { ...l, skips, calmSince: now };
  }
  if (e.kind === 'ping') {
    if (e.ms > LADDER.slowPingMs) {
      const slowPings = l.slowPings + 1;
      if (slowPings >= 2) return down(l, now, 'slow connection');
      return { ...l, slowPings, calmSince: now };
    }
    return { ...l, slowPings: 0, calmSince: e.ms >= LADDER.calmPingMs ? now : l.calmSince };
  }
  // A tick: step up after a calm spell.
  if (at(l.rung) < at(l.cap) && now >= l.noUpUntil && now - l.calmSince >= LADDER.calmForMs) {
    return { ...l, rung: least(higher(l.rung), l.cap), lastUp: now, calmSince: now, why: 'calm' };
  }
  return l;
}
