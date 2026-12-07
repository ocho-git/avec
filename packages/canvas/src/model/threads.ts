// Comments, threads and where their pins go. Pure.
import {
  commentsOf, sizeOf, taggedAgents,
  type AgentKind, type Anchor, type CanvasState, type Comment, type Frame, type Id, type Rect, type ReplyStatus, type Stroke, type Thread,
} from '@avec/protocol';
import { strokeBox } from './ink.ts';
import { pictureBox } from './tall.ts';
import type { PlacedFrame } from '../layout/types.ts';
import { visibleRegions, type VisibleRegion } from '../regions.ts';

// Ids --------------------------------------------------------------------------------------------

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** An id the daemon accepts: `^[a-z]{1,8}_[A-Za-z0-9]{6,40}$`. */
export function newId(prefix: string, random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const bytes = random(16);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return `${prefix}_${out}`;
}

// Anchors ----------------------------------------------------------------------------------------

/** The anchor for a comment on a frame, or on one element of it. Never a pixel position. */
export function anchorFor(frame: Frame, element?: string): Anchor {
  const anchor: Anchor = { laneId: frame.laneId, screenId: frame.subject.screenId, ...(frame.subject.appearance ? { appearance: frame.subject.appearance } : {}) };
  if (frame.subject.stateId !== undefined) anchor.stateId = frame.subject.stateId;
  if (element) anchor.element = element;
  // Remembered, never matched on: the comment shows on every size, at the same element.
  const size = sizeOf(frame);
  if (size) anchor.size = size;
  return anchor;
}

/** How a frame relates to an anchor: shows that very screen and state, the same screen in a state it cannot tell, or neither. */
export function matchFrame(anchor: Anchor, frame: Frame): 'exact' | 'loose' | null {
  if (anchor.place || anchor.screenId === undefined || anchor.laneId !== frame.laneId) return null;
  if (anchor.screenId !== frame.subject.screenId || (anchor.appearance ?? 'light') !== (frame.subject.appearance ?? 'light')) return null;
  // A thread about a drawing on a flow step belongs to that step only: the step is a different picture.
  if (anchor.flowId !== undefined) {
    return frame.subject.flowId === anchor.flowId && (frame.subject.stepIndex ?? 0) === (anchor.stepIndex ?? 0) ? 'exact' : null;
  }
  if (anchor.stateId === frame.subject.stateId) return 'exact';
  // A flow step names its screen but not always its state, and a thread may not name one either.
  if (anchor.stateId === undefined || frame.subject.stateId === undefined) return 'loose';
  return null;
}

// Pins -------------------------------------------------------------------------------------------

export interface PinPlace {
  threadId: Id;
  frameId: Id;
  /** The placement it is on: unique per pin, when a still shows more than once. */
  placedKey: string;
  /** World position of the pin's point. */
  x: number;
  y: number;
  /** The element is not on this frame any more: shown at the frame's edge. */
  detached: boolean;
  /** The element's box in world units, for outlining it when the pin is hovered. */
  box?: Rect;
}

/** Page pixels between pins stacked on one spot. */
export const PIN_STACK = 26;

/**
 * Where each thread's pin goes on each frame that shows its screen and state. Element pins sit at the
 * top right of the element's region in that frame's own regions, so they follow re-renders. A frame comment
 * sits beside the frame's top right corner. When the element is gone, the pin waits further down that edge.
 * Loose matches only get a pin when the element is found there.
 */
export function placePins(
  threads: readonly Thread[],
  frames: readonly PlacedFrame[],
  regionsOf: (p: PlacedFrame) => VisibleRegion[] = (p) => visibleRegions(p.frame.regions, pictureBox(p)),
  strokes: Readonly<Record<Id, Stroke>> = {},
): PinPlace[] {
  const pins: PinPlace[] = [];
  for (const placed of frames) {
    for (const thread of threads) {
      const match = matchFrame(thread.anchor, placed.frame);
      if (!match) continue;
      const element = thread.anchor.element;
      // A thread about a drawing: its pin sits at the drawing's top right.
      const drawn = element === undefined && match === 'exact' ? strokeBox((thread.strokes ?? []).map((id) => strokes[id]).filter((s): s is Stroke => !!s)) : null;
      if (drawn) {
        // No outline box: the drawing itself reads as selected when its thread is open.
        pins.push({ threadId: thread.id, frameId: placed.frame.id, placedKey: placed.key, x: placed.x + drawn.x + drawn.width, y: placed.y + drawn.y, detached: false });
        continue;
      }
      if (element === undefined) {
        // Beside the frame's top right corner, clear of the lines above it.
        if (match === 'exact') pins.push({ threadId: thread.id, frameId: placed.frame.id, placedKey: placed.key, x: placed.x + placed.width + 4, y: placed.y + 26, detached: false });
        continue;
      }
      // An identifier can be on an element the region filter dropped; look in the raw regions too.
      const region = regionsOf(placed).find((r) => r.identifier === element)?.rect ?? rawRegion(placed.frame, element, pictureBox(placed));
      if (region) {
        pins.push({
          threadId: thread.id, frameId: placed.frame.id, placedKey: placed.key,
          x: placed.x + region.x + region.width, y: placed.y + region.y, detached: false,
          box: { x: placed.x + region.x, y: placed.y + region.y, width: region.width, height: region.height },
        });
      } else if (match === 'exact') {
        pins.push({ threadId: thread.id, frameId: placed.frame.id, placedKey: placed.key, x: placed.x + placed.width + 4, y: placed.y + Math.min(placed.height * 0.25, 220), detached: true });
      }
    }
  }
  return pins;
}

function rawRegion(frame: Frame, element: string, size: { width: number; height: number }): Rect | undefined {
  const r = frame.regions.find((region) => region.identifier === element);
  if (!r) return undefined;
  const x0 = Math.max(0, r.frame.x), y0 = Math.max(0, r.frame.y);
  const x1 = Math.min(size.width, r.frame.x + r.frame.width), y1 = Math.min(size.height, r.frame.y + r.frame.height);
  if (x1 - x0 <= 1 || y1 - y0 <= 1) return undefined;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Pins of one spot, in page pixels apart: how far down the stack each one sits. */
export function stackIndex(pins: readonly PinPlace[]): Map<PinPlace, number> {
  const seen = new Map<string, number>();
  const out = new Map<PinPlace, number>();
  for (const pin of pins) {
    const key = `${pin.frameId}:${Math.round(pin.x)}:${Math.round(pin.y)}`;
    const i = seen.get(key) ?? 0;
    seen.set(key, i + 1);
    out.set(pin, i);
  }
  return out;
}

// What a thread is waiting on ------------------------------------------------------------------

export type AgentState =
  /** No agent was tagged: a note for people. */
  | { kind: 'note' }
  /** Tagged, and the Mac that runs the agent has not picked it up. */
  | { kind: 'waiting'; agent: AgentKind; commentId: Id }
  /** The agent has it. */
  | { kind: 'working'; agent: AgentKind; commentId: Id; since: number }
  /** The agent answered the latest tagged comment. */
  | { kind: 'replied'; agent: AgentKind; status: ReplyStatus; reply: Comment };

export function isAgentReply(c: Comment): boolean {
  return c.reply !== undefined && c.author.kind === 'agent';
}

/**
 * The agent a thread belongs to: the first agent a person tagged in it. From then on every comment a person
 * writes in that open thread goes to the agent, tagged or not. A thread nobody tagged an agent in stays between
 * people. Mirrors the daemon (`Lanes.waitingFor`).
 */
export function threadAgent(state: CanvasState, threadId: Id): AgentKind | undefined {
  for (const c of commentsOf(state, threadId)) {
    if (c.author.kind !== 'person') continue;
    const [agent] = taggedAgents(c.mentions);
    if (agent) return agent;
  }
  return undefined;
}

/**
 * Whether the agent picks up every reply in this thread by itself: it was tagged here, and nobody took the
 * thread back since. Returns that agent, or undefined.
 */
export function answersReplies(state: CanvasState, threadId: Id): AgentKind | undefined {
  return state.threads[threadId]?.agentReleased ? undefined : threadAgent(state, threadId);
}

/** The agent's last reply in a thread, if any. */
export function lastAgentReply(state: CanvasState, threadId: Id): Comment | undefined {
  return [...commentsOf(state, threadId)].reverse().find(isAgentReply);
}

/** Where the latest request to an agent in this thread stands. */
export function agentState(state: CanvasState, threadId: Id): AgentState {
  const comments = commentsOf(state, threadId);
  // Taken back for people: only a comment that tags the agent still reaches it.
  const released = state.threads[threadId]?.agentReleased === true;
  let owner: AgentKind | undefined;
  let ask: { comment: Comment; agent: AgentKind } | null = null;
  let answer: Comment | null = null;
  for (const c of comments) {
    if (isAgentReply(c)) {
      if (ask && c.author.kind === 'agent' && c.author.agent === ask.agent && (!c.reply?.commentIds || c.reply.commentIds.includes(ask.comment.id))) answer = c;
      continue;
    }
    if (c.author.kind !== 'person') continue;
    // Once a person tags the agent, the thread is the agent's: every later comment by a person is for it.
    const tagged = taggedAgents(c.mentions)[0];
    owner ??= tagged;
    const agent = tagged ?? (released ? undefined : owner);
    if (agent) {
      ask = { comment: c, agent };
      answer = null;
    }
  }
  if (!ask) {
    // A reply with nothing tagged before it (a reply the agent made on its own) still counts.
    const last = [...comments].reverse().find(isAgentReply);
    if (last?.reply && last.author.kind === 'agent') return { kind: 'replied', agent: last.author.agent, status: last.reply.status, reply: last };
    return { kind: 'note' };
  }
  if (answer?.reply) return { kind: 'replied', agent: ask.agent, status: answer.reply.status, reply: answer };
  const delivered = state.delivered[ask.comment.id];
  if (delivered) return { kind: 'working', agent: ask.agent, commentId: ask.comment.id, since: delivered.at };
  return { kind: 'waiting', agent: ask.agent, commentId: ask.comment.id };
}

export function agentName(agent: AgentKind): string {
  return agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : 'The agent';
}

export function replyStatusLabel(status: ReplyStatus): string {
  return { done: 'Done', partly: 'Partly done', not_done: 'Not done', question: 'Question' }[status];
}

/** The app a person opens to run an agent: what the hint tells them to open. */
export function agentApp(agent: AgentKind): string {
  return agent === 'claude' ? 'Claude Code' : agent === 'codex' ? 'Codex' : 'the agent';
}

/** Whether a turn is running in a lane now: its agent is busy, and will come to the next comment after it. */
export function laneTurnRunning(state: CanvasState, laneId: Id): boolean {
  return Object.values(state.running).some((turnId) => state.turns[turnId]?.laneId === laneId);
}

/**
 * Whether nobody will pick up a comment in this lane: no agent session is listening and no turn is running.
 * Unknown (null) or a source without agents ('all') never says so.
 */
export function nobodyListening(state: CanvasState, laneId: Id, listening: readonly string[] | 'all' | null): boolean {
  if (listening === null || listening === 'all') return false;
  return !listening.includes(laneId) && !laneTurnRunning(state, laneId);
}

/** The folder a lane's agent is opened in, by its last name only: the whole path stays on the owner's Mac. */
export function laneFolder(lane: { repoRoot: string } | undefined): string {
  return lane?.repoRoot.split('/').filter(Boolean).at(-1) ?? 'the lane’s folder';
}

/** One short line for a thread's state, for the panel and for a pin's tooltip. `absent`: nobody is listening. */
export function agentStateLine(s: AgentState, absent = false): string {
  switch (s.kind) {
    case 'note':
      return 'Note';
    case 'waiting':
      return absent ? `Waiting · nobody is listening` : `Waiting for ${agentName(s.agent)}`;
    case 'working':
      return `${agentName(s.agent)} has it`;
    case 'replied':
      return replyStatusLabel(s.status);
  }
}

// Threads for a view ----------------------------------------------------------------------------

/** A lane's threads, oldest first. */
export function threadsOf(state: CanvasState, laneId: Id): Thread[] {
  return Object.values(state.threads)
    .filter((t) => t.anchor.laneId === laneId)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

/** Ids of the frames that have an open thread on them: one anchored to their screen and state, or to an element found on them. */
export function framesWithOpenThreads(threads: readonly Thread[], frames: readonly Frame[]): Set<Id> {
  const out = new Set<Id>();
  const open = threads.filter((t) => t.status === 'open' && !t.anchor.place);
  for (const frame of frames) {
    for (const t of open) {
      const match = matchFrame(t.anchor, frame);
      if (match === 'exact' || (match === 'loose' && t.anchor.element !== undefined && frame.regions.some((r) => r.identifier === t.anchor.element))) {
        out.add(frame.id);
        break;
      }
    }
  }
  return out;
}

// Comment text ----------------------------------------------------------------------------------

export type TextPart = { kind: 'text'; text: string } | { kind: 'tag'; text: string; agent: boolean } | { kind: 'code'; text: string };

/** Splits comment text into plain runs, `code` and @tags, by the same rule the protocol uses for mentions. */
export function textParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  const push = (part: TextPart) => {
    const last = parts[parts.length - 1];
    if (part.kind === 'text' && last?.kind === 'text') last.text += part.text;
    else if (part.text) parts.push(part);
  };
  for (const chunk of text.split(/(`[^`]*`)/)) {
    if (chunk.startsWith('`') && chunk.endsWith('`') && chunk.length >= 2) {
      push({ kind: 'code', text: chunk.slice(1, -1) });
      continue;
    }
    let last = 0;
    for (const m of chunk.matchAll(/(?<=^|[\s([{])@([a-z][a-z0-9_-]{0,38})\b/gi)) {
      push({ kind: 'text', text: chunk.slice(last, m.index) });
      const handle = m[1]!.toLowerCase();
      push({ kind: 'tag', text: m[0], agent: handle === 'claude' || handle === 'codex' });
      last = m.index! + m[0].length;
    }
    push({ kind: 'text', text: chunk.slice(last) });
  }
  return parts;
}
