// Who may prompt an agent, as the canvas shows it. Pure. The rule itself is the protocol's (`mayReachAgent`,
// `levelOn`, `ownsLane`), used as it is, so the canvas says exactly what the Mac will do.
import { asksIn as asksInThread, commentsOf, levelOn, ownsLane, type Ask, type AgentKind, type CanvasState, type Comment, type Here, type Id, type Lane, type RunWait } from '@avec/protocol';
import { agentName, isAgentReply } from './threads.ts';

/** Who is looking, and from where: on a shared canvas `here` is empty; on a Mac's own page it names that Mac. */
export interface Viewer {
  me: Id | null;
  here: Here;
  /** Macs connected now; null when not known (on a Mac's own page its lanes are always there). */
  online: readonly string[] | null;
  /** Names of people, by id, from wherever the page knows them (the canvas's members, the log). */
  names: ReadonlyMap<Id, string>;
}

/**
 * The comments in a thread that ask an agent for something: the protocol's rule (`asksIn`), the same one the Mac
 * delivers by and the room emails by, so the canvas never says "waiting for Claude" about something the Mac will not send.
 */
export function asksIn(state: CanvasState, threadId: Id, here: Here = {}): Ask[] {
  return asksInThread(state, threadId, here);
}

/** A lane's Mac is offline: the room says which Macs are connected, and it is not one of them. */
export function laneOffline(lane: Lane | undefined, viewer: Pick<Viewer, 'online' | 'here'>): boolean {
  if (!lane || viewer.online === null) return false;
  const host = lane.host ?? viewer.here.host;
  return host !== undefined && !viewer.online.includes(host);
}

/** What to call a person: from what the page knows, else from what they wrote in the log, else `fallback`. */
export function personName(state: CanvasState, id: Id, names: ReadonlyMap<Id, string>, fallback = 'Someone'): string {
  const known = names.get(id);
  if (known) return known;
  for (const c of Object.values(state.comments)) if (c.author.kind === 'person' && c.author.id === id) return c.author.name;
  return fallback;
}

/** What to call the owner of a lane's Mac. */
export function ownerName(state: CanvasState, lane: Lane | undefined, viewer: Pick<Viewer, 'names' | 'me' | 'here'>): string {
  if (!lane) return 'the owner';
  return personName(state, lane.owner, viewer.names, 'the Mac’s owner');
}

/**
 * People raised to prompt (level 2 or 3) on this Mac since `before`: for the owner's notice on the Mac's own page.
 * `before` is the grants as they were, per person, on this Mac.
 */
export function newlyRaised(state: CanvasState, host: Id | undefined, before: ReadonlyMap<Id, number>): Id[] {
  if (!host) return [];
  return Object.entries(state.grants[host] ?? {})
    .filter(([person, g]) => g.level >= 2 && (before.get(person) ?? 1) < 2)
    .map(([person]) => person);
}

/** The grants on one Mac, per person, to compare against later. */
export function grantsOn(state: CanvasState, host: Id | undefined): Map<Id, number> {
  return new Map(Object.entries(host ? (state.grants[host] ?? {}) : {}).map(([person, g]) => [person, g.level]));
}

/** Whether `me` may prompt the agents of a lane (level 2 or more), or must be allowed each time by its Mac's owner. */
export function mayPrompt(state: CanvasState, lane: Lane | undefined, viewer: Pick<Viewer, 'me' | 'here'>): boolean {
  if (!lane || viewer.me === null) return true; // Nobody known: say nothing extra.
  return levelOn(state, lane, viewer.me, viewer.here) >= 2;
}

/**
 * Where the latest request in a thread stands, when the rule has something to say about it; null when the usual
 * line applies ("Waiting for Claude", "Claude has it", a reply).
 *   rejected  the Mac's owner said no: it stays a comment for people
 *   asking    it waits for the Mac's owner to allow it
 *   offline   allowed, but the Mac that runs the agent is not connected
 *   held      the Mac holds it back for now, and says why (the owner's open chat lets the agent act without asking)
 */
export type RequestState =
  | { kind: 'held'; agent: AgentKind; commentId: Id; note: string; owner: string; mine: boolean }
  | { kind: 'rejected'; agent: AgentKind; commentId: Id }
  | { kind: 'asking'; agent: AgentKind; commentId: Id; owner: string; mine: boolean }
  | { kind: 'offline'; agent: AgentKind; commentId: Id; owner: string }
  | { kind: 'change'; agent: AgentKind; commentId: Id; owner: string; answer: HeldAnswer };

/** Where a held change stands, for someone who is not its Mac's owner: status only, the owner answers. */
export type HeldAnswer = 'waiting' | 'queued' | 'yes' | 'no';

/** The card on a lane's change, whether it is that lane's own or names it among the repository's other worktrees. */
function runFor(state: CanvasState, laneId: Id): RunWait | undefined {
  const runs = state.runs ?? {};
  return runs[laneId] ?? Object.values(runs).find((r) => r.also?.some((a) => a.laneId === laneId));
}

/** What a held change's card says to someone who is not the owner: waiting, a yes being built, or a no. */
function answerOf(state: CanvasState, run: RunWait): HeldAnswer | null {
  // A yes to the first build alone leaves the change itself waiting.
  // Before a yes: waiting, or no (as runOpen and runDeclined read it; spelled out, since runOpen's type guard leaves nothing after it).
  if (run.allowedAt === undefined) return run.declinedAt === undefined ? 'waiting' : 'no';
  if (run.back) return null;
  // A yes waiting for a chat's turn to end before anything builds.
  const turn = state.turns[run.queuedTurn ?? ''];
  return turn && turn.endedAt === undefined && state.running[turn.sessionId] === turn.id ? 'queued' : 'yes';
}

/**
 * The status a lane shows to everyone but its owner while its change waits on the owner's answer. Never the card
 * itself: no buttons, no file names. Null for the owner (they have the card), and for changes made only for the
 * owner (a new worktree's first build).
 */
export function heldChange(state: CanvasState, lane: Lane | undefined, viewer: Pick<Viewer, 'me' | 'here' | 'names'>): { owner: string; answer: HeldAnswer; run: RunWait } | null {
  if (!lane) return null;
  if (viewer.me !== null && ownsLane(lane, viewer.me, viewer.here)) return null;
  const run = runFor(state, lane.id);
  if (!run || run.by.id === NEW_CHECKOUT) return null;
  const answer = answerOf(state, run);
  return answer ? { owner: ownerName(state, lane, viewer), answer, run } : null;
}

/** The project's own line: only for someone whose request is in the change. Anyone else sees it on that thread alone. */
export function heldChangeForMe(state: CanvasState, lane: Lane | undefined, viewer: Pick<Viewer, 'me' | 'here' | 'names'>): { owner: string; answer: HeldAnswer } | null {
  const held = heldChange(state, lane, viewer);
  const me = viewer.me;
  return held && me !== null && (held.run.by.id === me || held.run.others?.some((o) => o.id === me)) ? held : null;
}

/** A held change's status in plain words. */
export function heldLine(owner: string, answer: HeldAnswer): string {
  return answer === 'waiting' ? `Waiting for ${owner}’s yes` : answer === 'queued' ? `${owner} said yes · builds when the chat finishes` : answer === 'yes' ? `${owner} said yes · building` : `${owner} said no`;
}

/** Who the card names when a new worktree's first build waits: the owner's own, not a request. */
const NEW_CHECKOUT = 'new-checkout';

export function requestState(state: CanvasState, threadId: Id, viewer: Viewer): RequestState | null {
  const thread = state.threads[threadId];
  if (!thread || thread.status === 'resolved') return null;
  const last = asksIn(state, threadId, viewer.here).at(-1);
  if (!last) return null;
  const { comment, agent, reach } = last;
  // Answered by the agent, or already with it: the usual line.
  const later = commentsOf(state, threadId).slice(commentsOf(state, threadId).indexOf(comment) + 1);
  const lane = state.lanes[thread.anchor.laneId];
  // Delivered, and what the agent made of it waits on the owner's yes: whoever asked sees that, and nothing more.
  const delivered = state.delivered[comment.id];
  if (delivered && comment.author.kind === 'person') {
    const held = heldChange(state, lane, viewer);
    const author = comment.author.id;
    if (held && (held.run.by.id === author || held.run.others?.some((o) => o.id === author)) && delivered.at >= (held.run.since ?? 0)) {
      return { kind: 'change', agent, commentId: comment.id, owner: held.owner, answer: held.answer };
    }
  }
  if (later.some(isAgentReply) || delivered) return null;
  if (reach === 'rejected') return { kind: 'rejected', agent, commentId: comment.id };
  if (reach === 'waiting') {
    const mine = viewer.me !== null && ownsLane(lane, viewer.me, viewer.here);
    return { kind: 'asking', agent, commentId: comment.id, owner: ownerName(state, lane, viewer), mine };
  }
  const held = state.held?.[`${thread.anchor.laneId}:${agent}`];
  if (held?.commentIds.includes(comment.id)) {
    const mine = viewer.me !== null && ownsLane(lane, viewer.me, viewer.here);
    return { kind: 'held', agent, commentId: comment.id, note: held.note ?? '', owner: ownerName(state, lane, viewer), mine };
  }
  if (laneOffline(lane, viewer)) return { kind: 'offline', agent, commentId: comment.id, owner: ownerName(state, lane, viewer) };
  return null;
}

/** The thread's line for a request the rule holds up, in plain words. */
export function requestLine(r: RequestState): string {
  switch (r.kind) {
    case 'rejected':
      return `Not passed on to ${agentName(r.agent)}`;
    case 'held': {
      // The owner is told why and what to do; whoever else sees it, that it waits for the owner.
      if (!r.mine) return `Waiting for ${r.owner} to pass this on to ${agentName(r.agent)}`;
      const why = r.note.replace(/^Held: /, '');
      const unknown = !why || /does not know/.test(why);
      return unknown
        ? `Held: Avec does not know yet whether your chat asks before it acts. Send a message in it, or answer here.`
        : `Held: ${why.replace(/^(the|your) chat/i, 'Your chat')} Switch it out of that mode to pass this on, or answer here.`;
    }
    case 'asking':
      return `Waiting for ${r.owner} to allow this`;
    case 'offline':
      return `Waiting for ${r.owner}’s Mac`;
    case 'change':
      return heldLine(r.owner, r.answer);
  }
}

/** Requests across the canvas that wait on my answer: on lanes of my Mac, from people who may not prompt it. */
export function waitingOnMe(state: CanvasState, viewer: Viewer): { threadId: Id; comment: Comment; agent: AgentKind }[] {
  if (viewer.me === null) return [];
  const out: { threadId: Id; comment: Comment; agent: AgentKind }[] = [];
  for (const thread of Object.values(state.threads)) {
    if (thread.status === 'resolved') continue;
    const lane = state.lanes[thread.anchor.laneId];
    if (!ownsLane(lane, viewer.me, viewer.here)) continue;
    for (const { comment, agent, reach } of asksIn(state, thread.id, viewer.here)) {
      if (state.delivered[comment.id]) continue;
      if (reach === 'waiting' && !out.some((o) => o.comment.id === comment.id)) out.push({ threadId: thread.id, comment, agent });
    }
  }
  return out.sort((a, b) => b.comment.createdAt - a.comment.createdAt);
}

/** Whether `me` owns any lane on the canvas: then requests can wait on them. */
export function ownsAnyLane(state: CanvasState, viewer: Pick<Viewer, 'me' | 'here'>): boolean {
  return viewer.me !== null && Object.values(state.lanes).some((lane) => ownsLane(lane, viewer.me!, viewer.here));
}

/**
 * Whose request a running turn on this Mac is for, when it is someone else's: the comments delivered to that
 * session, newest first, by someone who is not the Mac's owner.
 */
export function othersRunning(state: CanvasState, viewer: Pick<Viewer, 'here'>): { laneId: Id; comment: Comment }[] {
  const out: { laneId: Id; comment: Comment }[] = [];
  for (const [sessionId, turnId] of Object.entries(state.running)) {
    const turn = state.turns[turnId];
    if (!turn) continue;
    const lane = state.lanes[turn.laneId];
    let latest: Comment | undefined;
    for (const [commentId, d] of Object.entries(state.delivered)) {
      if (d.sessionId !== sessionId) continue;
      const c = state.comments[commentId];
      if (c && (!latest || d.at >= (state.delivered[latest.id]?.at ?? 0))) latest = c;
    }
    if (latest && latest.author.kind === 'person' && !ownsLane(lane, latest.author.id, viewer.here)) out.push({ laneId: turn.laneId, comment: latest });
  }
  return out;
}
