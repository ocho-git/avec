// The Comments panel: every thread in a lane, newest activity first, with what is new to this viewer. Pure.
import { commentsOf, type Actor, type Anchor, type CanvasState, type Id, type Ping, type ScreenMap } from '@avec/protocol';
import { agentName, agentState, agentStateLine, nobodyListening, threadAgent, type AgentState } from './threads.ts';
import { laneOffline, requestLine, requestState, type Viewer } from './asks.ts';

export function authorName(actor: Actor): string {
  if (actor.kind === 'person') return actor.name;
  if (actor.kind === 'agent') return agentName(actor.agent);
  return 'Avec';
}

/** Where a thread is pinned, in words: the screen and state, then the element, a drawing, or the whole screen. */
export function describeAnchor(anchor: Anchor, map: ScreenMap | undefined, drawing = false): { where: string; what: string } {
  if (anchor.place && drawing) return { where: 'On the canvas', what: anchor.place.view === 'flows' ? 'Drawing in Flows' : 'Drawing in Grid' };
  if (anchor.place) return { where: 'On the canvas', what: anchor.place.view === 'flows' ? 'Note in Flows' : 'Note in Grid' };
  // A message to the agent from the bar: about the project, on no screen.
  if (!anchor.screenId && !anchor.web) return { where: 'This project', what: 'Not on a screen' };
  const screen = map?.screens.find((s) => s.id === anchor.screenId);
  const state = screen?.states.find((s) => s.id === anchor.stateId);
  const where = [screen?.title ?? anchor.screenId, state && screen && screen.states.length > 1 ? state.title : ''].filter(Boolean).join(' · ');
  // A screen the map no longer has: said plainly, not passed off as the whole of it.
  if (map && anchor.screenId && !screen && !anchor.web) return { where: where || 'Canvas', what: 'Screen no longer on the canvas' };
  return { where: where || 'Canvas', what: anchor.web ? [anchor.web.label, anchor.web.path, `${anchor.web.viewport.width} × ${anchor.web.viewport.height}`, `scroll ${Math.round(anchor.web.scroll.y)} px`, anchor.web.mode === 'saved' ? 'Saved preview' : 'Live page'].filter(Boolean).join(' · ') : anchor.element ?? (drawing ? 'A drawing' : 'Whole screen') };
}

export type RowState = 'note' | 'waiting' | 'working' | 'done' | 'partly' | 'not_done' | 'question' | 'resolved';

export interface ThreadRow {
  threadId: Id;
  /** Who started it: the name they wrote under, and their id when a person (to show their name now). */
  author: string;
  authorId?: Id;
  /** The first line of its first comment. */
  first: string;
  where: string;
  what: string;
  state: RowState;
  /** The state in words: "Waiting for Claude", "Done", "Resolved", "Note". */
  stateText: string;
  /** The agent the thread belongs to, if a person tagged one. */
  agent?: string;
  /** Newest activity: a comment, a hand-over to the agent. */
  at: number;
  /** Has a comment this viewer has not seen. */
  isNew: boolean;
  /** Comments in it. */
  count: number;
}

function rowState(s: AgentState, resolved: boolean): RowState {
  if (resolved) return 'resolved';
  return s.kind === 'replied' ? s.status : s.kind;
}

/** Every thread of a lane, newest activity first. */
export function threadRows(state: CanvasState, laneId: Id, seen: { has(id: Id): boolean }, listening: readonly string[] | 'all' | null = null, viewer?: Viewer): ThreadRow[] {
  const map = state.maps[laneId];
  const absent = !(viewer && laneOffline(state.lanes[laneId], viewer)) && nobodyListening(state, laneId, listening);
  const rows: ThreadRow[] = [];
  for (const thread of Object.values(state.threads)) {
    if (thread.anchor.laneId !== laneId) continue;
    const comments = commentsOf(state, thread.id);
    const first = comments[0];
    const s = agentState(state, thread.id);
    const resolved = thread.status === 'resolved';
    const anchor = describeAnchor(thread.anchor, map, (thread.strokes?.length ?? 0) > 0);
    let at = thread.createdAt;
    for (const c of comments) at = Math.max(at, c.createdAt);
    for (const c of comments) {
      const d = state.delivered[c.id];
      if (d) at = Math.max(at, d.at);
    }
    if (thread.reopenedAt) at = Math.max(at, thread.reopenedAt);
    const owner = threadAgent(state, thread.id);
    const held = viewer ? requestState(state, thread.id, viewer) : null;
    const row: ThreadRow = {
      threadId: thread.id,
      author: first ? authorName(first.author) : '',
      ...(first?.author.kind === 'person' ? { authorId: first.author.id } : {}),
      first: (first?.text ?? '').split('\n')[0]!.trim(),
      where: anchor.where,
      what: anchor.what,
      state: rowState(s, resolved),
      stateText: resolved ? 'Resolved' : held ? requestLine(held) : agentStateLine(s, absent),
      at,
      isNew: comments.some((c) => !seen.has(c.id)),
      count: comments.length,
    };
    if (owner) row.agent = agentName(owner);
    rows.push(row);
  }
  return rows.sort((a, b) => b.at - a.at || (a.threadId < b.threadId ? -1 : 1));
}

export type InboxFilter = 'all' | 'agent' | 'new';

/** Resolved threads are left out unless asked for (the "Show resolved" switch). */
export function filterRows(rows: readonly ThreadRow[], filter: InboxFilter, resolved = false): ThreadRow[] {
  const base = resolved ? [...rows] : rows.filter((r) => r.state !== 'resolved');
  switch (filter) {
    case 'all':
      return base;
    case 'agent':
      return base.filter((r) => r.agent !== undefined);
    case 'new':
      return base.filter((r) => r.isNew);
  }
}

/**
 * What in the comments needs this viewer, by thread: the protocol's pings for them (so the list matches what the
 * room emails about). A request to allow stays until it is answered, opened or not; a tag or a reply until the
 * thread has been opened since. One per thread, the most urgent; among equals the newest.
 */
export function needsYou(pings: readonly { ping: Ping; seen: boolean }[]): Map<Id, Ping> {
  const out = new Map<Id, Ping>();
  for (const { ping, seen } of pings) {
    if (seen && ping.kind !== 'asked') continue;
    const had = out.get(ping.threadId);
    const urgent = (p: Ping) => (p.kind === 'asked' ? 1 : 0);
    if (!had || urgent(ping) > urgent(had) || (urgent(ping) === urgent(had) && ping.at > had.at)) out.set(ping.threadId, ping);
  }
  return out;
}

/** Threads that need this viewer, most urgent first: waiting for their say-so, then new for them, newest first in each. */
export function needRows(rows: readonly ThreadRow[], needs: ReadonlyMap<Id, Ping>): ThreadRow[] {
  const rank = (r: ThreadRow) => (needs.get(r.threadId)?.kind === 'asked' ? 0 : 1);
  return rows.filter((r) => needs.has(r.threadId)).sort((a, b) => rank(a) - rank(b) || needs.get(b.threadId)!.at - needs.get(a.threadId)!.at);
}
