// Who may prompt an agent, as the canvas shows it. Pure. The rule itself is the protocol's (`mayReachAgent`,
// `levelOn`, `ownsLane`), used as it is, so the canvas says exactly what the Mac will do.
import { commentsOf, levelOn, mayReachAgent, ownsLane, taggedAgents, type AgentKind, type CanvasState, type Comment, type Here, type Id, type Lane } from '@avec/protocol';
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

/** The comments in a thread that ask its agent for something: tagged, or in a thread the agent answers. */
export function asksIn(state: CanvasState, threadId: Id): { comment: Comment; agent: AgentKind }[] {
  const released = state.threads[threadId]?.agentReleased === true;
  let owner: AgentKind | undefined;
  const out: { comment: Comment; agent: AgentKind }[] = [];
  for (const c of commentsOf(state, threadId)) {
    if (isAgentReply(c) || c.author.kind !== 'person') continue;
    const tagged = taggedAgents(c.mentions)[0];
    owner ??= tagged;
    const agent = tagged ?? (released ? undefined : owner);
    if (agent) out.push({ comment: c, agent });
  }
  return out;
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
 */
export type RequestState =
  | { kind: 'rejected'; agent: AgentKind; commentId: Id }
  | { kind: 'asking'; agent: AgentKind; commentId: Id; owner: string; mine: boolean }
  | { kind: 'offline'; agent: AgentKind; commentId: Id; owner: string };

export function requestState(state: CanvasState, threadId: Id, viewer: Viewer): RequestState | null {
  const thread = state.threads[threadId];
  if (!thread || thread.status === 'resolved') return null;
  const last = asksIn(state, threadId).at(-1);
  if (!last) return null;
  const { comment, agent } = last;
  // Answered by the agent, or already with it: the usual line.
  const later = commentsOf(state, threadId).slice(commentsOf(state, threadId).indexOf(comment) + 1);
  if (later.some(isAgentReply) || state.delivered[comment.id]) return null;
  const lane = state.lanes[thread.anchor.laneId];
  const reach = mayReachAgent(state, comment, viewer.here);
  if (reach === 'rejected') return { kind: 'rejected', agent, commentId: comment.id };
  if (reach === 'waiting') {
    const mine = viewer.me !== null && ownsLane(lane, viewer.me, viewer.here);
    return { kind: 'asking', agent, commentId: comment.id, owner: ownerName(state, lane, viewer), mine };
  }
  if (laneOffline(lane, viewer)) return { kind: 'offline', agent, commentId: comment.id, owner: ownerName(state, lane, viewer) };
  return null;
}

/** The thread's line for a request the rule holds up, in plain words. */
export function requestLine(r: RequestState): string {
  switch (r.kind) {
    case 'rejected':
      return `Not passed on to ${agentName(r.agent)}`;
    case 'asking':
      return `Waiting for ${r.owner} to allow this`;
    case 'offline':
      return `Waiting for ${r.owner}’s Mac`;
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
    for (const { comment, agent } of asksIn(state, thread.id)) {
      if (state.delivered[comment.id]) continue;
      if (mayReachAgent(state, comment, viewer.here) === 'waiting') out.push({ threadId: thread.id, comment, agent });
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
