// Where a lane's agent is on the canvas while it works: a cursor that walks from the comment it was given,
// to the stills its edits show in, to the new stills the turn made. Worked out from the log alone, so it is the
// same on this Mac's page and on a shared canvas, and needs no messages of its own. Pure.
import { subjectKey, type AgentKind, type CanvasState, type Frame, type Id, type Rect, type Turn } from '@avec/protocol';

/** One place the cursor goes, in world units of the view. Keys are unique within a walk. */
export interface Stop {
  key: string;
  x: number;
  y: number;
}

/** What the walk needs to know about the view it is drawn in. Anything not in this view is passed by. */
export interface Places {
  /** A thread's pin, and the box of the element it is on, in world units. */
  pin(threadId: Id): { x: number; y: number; box?: Rect | undefined } | undefined;
  /** Where the still of this subject sits, in world units. */
  still(subject: string): Rect | undefined;
  /** The subject of the still captured last, where a turn that came from no comment starts. */
  newest(): string | undefined;
}

export interface AgentWalk {
  turnId: Id;
  agent: AgentKind;
  startedAt: number;
  /** The turn is still running. After it ends the cursor waits for the new stills, then leaves. */
  working: boolean;
  stops: Stop[];
  /** When the cursor leaves, once the turn has ended. */
  leaveAt?: number | undefined;
  /** Fading out: the walk is over. */
  leaving: boolean;
}

/** A comment delivered this long after the turn started still started it (the daemon logs both in one go). */
const DELIVERED_WITHIN = 10_000;
/** Stills visited per edit, and new stills visited at the end. */
export const STILLS_PER_EDIT = 3;
export const NEW_STILLS = 3;
/** After a turn with no new version: how long the cursor stays before it leaves. */
export const STAY_AFTER_TURN = 2500;
/** After the turn's last new still: how long it stays on it. */
export const STAY_AFTER_STILLS = 10_000;
/** How long it waits for the new stills of a version before giving up. A build and capture takes a minute or so. */
export const WAIT_FOR_STILLS = 120_000;
/** A turn nothing has been heard of for this long is not shown, ended or not (the daemon ends it at an hour). */
export const STALE = 60 * 60_000;
/** How long a leaving cursor fades. */
export const FADE = 400;

/** The walks to draw on a lane now. */
export function agentWalks(state: CanvasState, laneId: Id, places: Places, now: number): AgentWalk[] {
  const lane = state.lanes[laneId];
  if (!lane) return [];
  const walks: AgentWalk[] = [];
  for (const turn of Object.values(state.turns)) {
    if (turn.laneId !== laneId) continue;
    const running = turn.endedAt === undefined && state.running[turn.sessionId] === turn.id;
    if (turn.endedAt === undefined && !running) continue; // Never ended, but a later turn took its session.
    if (turn.endedAt !== undefined && now > turn.endedAt + WAIT_FOR_STILLS + STAY_AFTER_STILLS + FADE) continue; // Long over.
    // Stills that come after the cursor stopped waiting for them do not bring it back.
    const newFrames = turn.versionId ? framesOf(state, laneId, turn.versionId).filter((f) => f.capturedAt <= (turn.endedAt ?? 0) + WAIT_FOR_STILLS) : [];
    const leaveAt = running ? undefined : leaveTime(turn, newFrames);
    const lastHeard = Math.max(turn.startedAt, turn.edits?.at(-1)?.at ?? 0, turn.endedAt ?? 0);
    if (running && now - lastHeard > STALE) continue;
    if (leaveAt !== undefined && now >= leaveAt + FADE) continue;
    const stops = stopsOf(state, turn, places, newFrames);
    if (!stops.length) continue;
    walks.push({ turnId: turn.id, agent: lane.agent ?? 'claude', startedAt: turn.startedAt, working: running, stops, leaveAt, leaving: leaveAt !== undefined && now >= leaveAt });
  }
  return walks.sort((a, b) => a.startedAt - b.startedAt || (a.turnId < b.turnId ? -1 : 1));
}

/** When an ended turn's cursor leaves. */
export function leaveTime(turn: Turn, newFrames: readonly Frame[]): number {
  const ended = turn.endedAt ?? turn.startedAt;
  if (!turn.versionId) return ended + STAY_AFTER_TURN;
  const last = newFrames.reduce((t, f) => Math.max(t, f.capturedAt), 0);
  return last ? Math.max(last + STAY_AFTER_STILLS, ended + STAY_AFTER_TURN) : ended + WAIT_FOR_STILLS;
}

/** The stills of a version, in the order they were captured. */
function framesOf(state: CanvasState, laneId: Id, versionId: Id): Frame[] {
  return Object.values(state.frames)
    .filter((f) => f.laneId === laneId && f.versionId === versionId)
    .sort((a, b) => a.capturedAt - b.capturedAt || (a.id < b.id ? -1 : 1));
}

/** The threads that started a turn: their comments were handed to its session as it started. */
export function threadsOfTurn(state: CanvasState, turn: Turn): Id[] {
  // The session's turn before this one: comments delivered since it ended were waiting for this one.
  let since = -Infinity;
  for (const t of Object.values(state.turns)) {
    if (t.sessionId === turn.sessionId && t.id !== turn.id && t.endedAt !== undefined && t.endedAt <= turn.startedAt && t.startedAt < turn.startedAt) since = Math.max(since, t.endedAt);
  }
  const given = Object.entries(state.delivered)
    .filter(([, d]) => d.sessionId === turn.sessionId && d.at >= since && d.at <= turn.startedAt + DELIVERED_WITHIN)
    .sort((a, b) => a[1].at - b[1].at);
  const threads: Id[] = [];
  const add = (id: Id | undefined) => {
    if (id && state.threads[id] && !threads.includes(id)) threads.push(id);
  };
  for (const [commentId] of given) add(state.comments[commentId]?.threadId);
  // A reply written in this turn is about its thread too.
  for (const c of Object.values(state.comments)) if (c.reply?.turnId === turn.id) add(c.threadId);
  return threads;
}

function stopsOf(state: CanvasState, turn: Turn, places: Places, newFrames: readonly Frame[]): Stop[] {
  const stops: Stop[] = [];
  const counts = new Map<string, number>();
  const push = (key: string, x: number, y: number) => {
    const last = stops.at(-1);
    if (last && last.key.split('#')[0] === key) return; // Already there.
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    stops.push({ key: n ? `${key}#${n}` : key, x, y });
  };

  // The comment: its pin, then the element it is about.
  const threads = threadsOfTurn(state, turn).slice(0, 3);
  for (const threadId of threads) {
    const pin = places.pin(threadId);
    if (!pin) continue;
    push(`pin:${threadId}`, pin.x, pin.y);
    if (pin.box) push(`element:${threadId}`, pin.box.x + pin.box.width / 2, pin.box.y + pin.box.height / 2);
  }
  if (!stops.length) {
    const subject = places.newest();
    const rect = subject ? places.still(subject) : undefined;
    if (subject && rect) push(`still:${subject}`, ...restOn(rect, subject));
  }

  // Each edit: the stills whose code ran in the file, nearest first, the one the file draws before others.
  const lane = Object.values(state.current[turn.laneId] ?? {}).map((id) => state.frames[id]).filter((f): f is Frame => !!f);
  let previous: string | undefined;
  for (const edit of turn.edits ?? []) {
    if (edit.path === previous) continue;
    previous = edit.path;
    const drawn = lane.filter((f) => f.sourceFile && samePath(f.sourceFile, edit.path)).map((f) => subjectKey(f.subject));
    const subjects = [...new Set([...drawn, ...(edit.stills ?? [])])];
    const from = stops.at(-1);
    const placed = subjects
      .map((subject, i) => ({ subject, rect: places.still(subject), own: i < drawn.length }))
      .filter((s): s is { subject: string; rect: Rect; own: boolean } => !!s.rect)
      .map((s) => ({ ...s, at: restOn(s.rect, s.subject) }))
      .sort((a, b) => Number(b.own) - Number(a.own) || (from ? dist(from, a.at) - dist(from, b.at) : 0))
      .slice(0, STILLS_PER_EDIT);
    // Visited in a line from here, so it never zigzags back.
    for (const s of placed) push(`still:${s.subject}`, ...s.at);
  }

  // The new stills, as they come in: where they changed most.
  let shown = 0;
  for (const frame of newFrames) {
    if (!frame.change || shown >= NEW_STILLS) continue;
    const subject = subjectKey(frame.subject);
    const rect = places.still(subject);
    if (!rect) continue;
    shown++;
    const box = frame.change.boxes.reduce<Rect | undefined>((big, b) => (!big || b.width * b.height > big.width * big.height ? b : big), undefined);
    if (box) push(`change:${frame.id}`, rect.x + clamp(box.x + box.width / 2, 0, rect.width), rect.y + clamp(box.y + box.height / 2, 0, rect.height));
    else push(`change:${frame.id}`, ...restOn(rect, subject));
  }
  return stops;
}

/** A resting point on a still: off-centre by an amount that is the same for everyone, so visits do not look mechanical. */
export function restOn(rect: Rect, subject: string): [number, number] {
  const h = hash(subject);
  const fx = 0.32 + ((h & 0xff) / 255) * 0.36;
  const fy = 0.28 + (((h >>> 8) & 0xff) / 255) * 0.3;
  return [rect.x + rect.width * fx, rect.y + rect.height * fy];
}

/** Repo-relative paths, though one side may be written from a different root. */
export function samePath(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

const dist = (a: { x: number; y: number }, b: [number, number]) => Math.hypot(a.x - b[0], a.y - b[1]);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

// Pace ---------------------------------------------------------------------------------------------

/** How long the cursor spends on one stop before it goes on, travel included. */
export const DWELL = 2400;
/** How long one move takes. Distances on the canvas vary a lot; a steady time reads calmer than a steady speed. */
export const TRAVEL = 1100;
/** At most this many stops behind the newest: an agent that edits quickly is followed, not replayed. */
const BEHIND = 2;
/** A turn first seen this soon after it started is walked from its start; later, the cursor starts where it is now. */
const FRESH = 10_000;

export interface Pace {
  /** The stop the cursor is at or heading to. */
  key: string;
  index: number;
  /** When it set off for that stop. */
  since: number;
}

/**
 * Which stop the cursor should be at now. Each stop is held for `DWELL`; when the agent has moved on further
 * than `BEHIND` stops, the cursor skips ahead.
 */
export function pace(prev: Pace | undefined, stops: readonly Stop[], startedAt: number, now: number): Pace {
  const last = stops.length - 1;
  if (!prev) {
    const index = now - startedAt < FRESH ? 0 : last;
    return { key: stops[index]!.key, index, since: now };
  }
  let index = stops.findIndex((s) => s.key === prev.key);
  let since = prev.since;
  if (index < 0) {
    index = Math.min(prev.index, last); // Its stop is not in this view any more: go to the one in its place.
    since = now;
  }
  if (index < last && now - since >= DWELL) {
    index = Math.max(index + 1, last - BEHIND);
    since = now;
  }
  return { key: stops[index]!.key, index, since };
}

/** When `pace` should be asked again, or undefined when the cursor is at the last stop. */
export function nextPace(p: Pace, stops: readonly Stop[]): number | undefined {
  return p.index < stops.length - 1 ? p.since + DWELL : undefined;
}

/** Smooth start and stop, 0 to 1. */
export function glide(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}
