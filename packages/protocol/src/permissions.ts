// Who may prompt an agent. The rule is one function, used by the Mac that hosts the agent (which enforces it)
// and by every canvas (which shows what will happen), so the two never disagree.
import type { AgentKind, Comment, Id, Lane, Level } from './records.ts';
import { commentsOf, type CanvasState } from './state.ts';
import { taggedAgents } from './text.ts';

/** What the one asking knows about itself. A canvas knows nothing extra. A Mac's daemon knows which Mac it is and who owns it. */
export interface Here {
  /** This Mac, as the room names it. A lane born on this Mac does not carry the name locally. */
  host?: Id;
  /** Ids this Mac's owner goes by: the signed-in person, and the Mac's own local name for them. */
  owners?: ReadonlySet<Id>;
  /**
   * Every name the rooms give this Mac, `host` among them: one per canvas it shares a project to. A lane named by any
   * of them is this Mac's. Levels are this Mac's, one per person, kept under `host` (`hostOf`).
   */
  hosts?: ReadonlySet<Id>;
}

/** Whether `host` is one of this Mac's names in a room. */
export const isMyHost = (here: Here, host: Id | undefined): boolean => host !== undefined && (host === here.host || (here.hosts?.has(host) ?? false));

/** Who a change from the canvas beside a Claude chat is judged as, on every Mac: nobody with a grant. */
export const PANE_PERSON = 'p_claudepane';

/**
 * The id a person's words and changes are judged by. For anything marked as written in Claude's pane: that owner's
 * pane, a person of its own with no grant, and never another owner's pane (`p_claudepane:p_jip`).
 */
export function judgedAs(author: { kind: string; id?: Id; pane?: boolean }): Id | undefined {
  if (author.kind !== 'person') return undefined;
  return author.pane === true ? `${PANE_PERSON}:${author.id ?? ''}` : author.id;
}

/** The host whose grants judge people on `lane`: its own Mac's, and on this Mac, under whichever room names it, this Mac's one set (`here.host`). */
export const hostOf = (lane: Lane | undefined, here: Here = {}): Id | undefined => (lane?.host !== undefined && !isMyHost(here, lane.host) ? lane.host : here.host);

/** Whether `person` owns the Mac that hosts `lane`. */
export function ownsLane(lane: Lane | undefined, person: Id, here: Here = {}): boolean {
  if (!lane) return false;
  return lane.owner === person || (lane.host === undefined && (here.owners?.has(person) ?? false)) || (lane.host !== undefined && isMyHost(here, lane.host) && (here.owners?.has(person) ?? false));
}

/**
 * Who may resolve, reopen or release a thread: whoever started it, the owner of the Mac that hosts its lane, and the
 * canvas's owner. Releasing hands the agent's thread back to people, so it is as narrow as resolving.
 * `canvasOwner`: whether `person` owns the canvas, which the room knows from its members list.
 */
export function mayChangeThread(state: CanvasState, threadId: Id, person: Id, here: Here = {}, canvasOwner = false): boolean {
  const thread = state.threads[threadId];
  if (!thread) return false;
  if (canvasOwner) return true;
  const author = commentsOf(state, threadId)[0]?.author;
  const self = (id: Id) => id === person || (here.owners?.has(person) === true && here.owners.has(id));
  const by = author ? judgedAs(author) : undefined;
  return (by !== undefined && self(by)) || ownsLane(state.lanes[thread.anchor.laneId], person, here);
}

/** Who may remove a drawing or a picture: whoever made it, and the canvas's owner. */
export function mayRemoveMark(author: { kind: string; id?: Id; pane?: boolean } | undefined, person: Id, here: Here = {}, canvasOwner = false): boolean {
  if (canvasOwner) return true;
  const by = author ? judgedAs(author) : undefined;
  if (!by) return false;
  return by === person || (here.owners?.has(person) === true && here.owners.has(by));
}

/** Whether `person` was taken off the canvas and no Mac's owner has let them back in since. */
export function wasRemoved(state: CanvasState, person: Id): boolean {
  return state.removed?.[person] !== undefined;
}

/**
 * What a person may do on the Mac that hosts `lane`. Its owner may do everything that can be granted.
 * Someone taken off the canvas may do nothing (0), until that Mac's owner grants them something again.
 */
/**
 * When `person` was taken off the canvas of `lane`'s repository, on a Mac that shares to several and was told by that
 * canvas's room alone (`member.removed` with its canvas). Undefined when they were not.
 */
export function removedOn(state: CanvasState, lane: Lane | undefined, person: Id): number | undefined {
  return lane?.repo !== undefined ? state.removedIn?.[lane.repo]?.[person] : undefined;
}

export function levelOn(state: CanvasState, lane: Lane | undefined, person: Id, here: Here = {}): Level | 0 {
  if (ownsLane(lane, person, here)) return 3;
  const host = hostOf(lane, here);
  const grant = host ? state.grants[host]?.[person] : undefined;
  if (wasRemoved(state, person) && !(grant && ownsLane(lane, grant.by, here))) return 0;
  // Off that project's canvas: nothing there, until the Mac's owner grants them something again after it.
  const off = removedOn(state, lane, person);
  if (off !== undefined && !(grant && ownsLane(lane, grant.by, here) && grant.at > off)) return 0;
  // A grant counts only from the Mac's owner. Whoever holds the log checks that before it gets in; this is
  // the second lock on the same door.
  return grant && ownsLane(lane, grant.by, here) ? grant.level : 1;
}

/**
 * May this comment reach the agent of the lane it is on?
 * - `yes`: its author may prompt agents on that Mac, or the Mac's owner approved this comment.
 * - `waiting`: it sits with the Mac's owner until they answer.
 * - `rejected`: the owner said no. It stays a comment for people.
 * Whether the comment is for an agent at all (a tag, or a thread that is the agent's) is not decided here.
 */
export function mayReachAgent(state: CanvasState, comment: Comment, here: Here = {}): 'yes' | 'waiting' | 'rejected' {
  if (comment.author.kind !== 'person') return 'yes'; // An agent's own words are not a prompt from someone.
  const lane = state.lanes[state.threads[comment.threadId]?.anchor.laneId ?? ''];
  // Written before its author was taken off the canvas, or while they are off it: it stays with people.
  const removedAt = Math.max(state.removed?.[comment.author.id] ?? -Infinity, removedOn(state, lane, comment.author.id) ?? -Infinity);
  const author = judgedAs(comment.author)!;
  if (!ownsLane(lane, author, here) && comment.createdAt <= removedAt) return 'rejected';
  const level = levelOn(state, lane, author, here);
  if (level === 0) return 'rejected';
  if (level >= 2) return 'yes';
  const answer = state.answers[comment.id];
  // An answer counts only from the Mac's owner. Whoever holds the log checks that before it gets in;
  // this is the second lock on the same door.
  if (answer && ownsLane(lane, answer.by, here)) return answer.answer === 'approved' ? 'yes' : 'rejected';
  return 'waiting';
}

/**
 * May this person see the lane's conversation with its agent? Its owner always. Anyone else only once the owner
 * has shared it, and only if they may prompt that agent: what it says shows what they could ask of it anyway.
 */
export function maySeeChat(state: CanvasState, lane: Lane | undefined, person: Id, here: Here = {}): boolean {
  if (!lane) return false;
  if (ownsLane(lane, person, here)) return true;
  return state.chatShared[lane.id] === true && levelOn(state, lane, person, here) >= 2;
}

/** One comment that asks an agent for something, and whether it may reach that agent. */
export interface Ask {
  comment: Comment;
  agent: AgentKind;
  reach: 'yes' | 'waiting' | 'rejected';
}

/**
 * The comments in a thread that ask an agent for something, in the thread's order. The one rule for what waits for
 * which agent, used by the Mac that delivers (it takes the `yes` ones), every canvas (which shows them), and the
 * room's emails (which tell the owner about the `waiting` ones).
 * - A comment that tags an agent asks it.
 * - A thread is an agent's once a tag that may reach it (`yes`), or a reply from that agent, is in it. From then on
 *   every comment a person writes in it asks that agent too, tagged or not.
 * - A tag still waiting for the owner makes the thread the agent's only once allowed: comments after it are listed,
 *   but wait with it. A tag the owner turned down makes nothing the agent's.
 * - A released thread is between people again: only comments after the agent was handed it back, or that tag it.
 * Whether a request was answered or handed over already is not decided here.
 */
export function asksIn(state: CanvasState, threadId: Id, here: Here = {}): Ask[] {
  const thread = state.threads[threadId];
  if (!thread) return [];
  const comments = commentsOf(state, threadId);
  const out: { ask: Ask; order: number }[] = [];
  for (const agent of ['claude', 'codex'] as const) {
    let assigned: 'no' | 'pending' | 'yes' = 'no';
    comments.forEach((comment, order) => {
      if (comment.author.kind === 'agent') {
        if (comment.author.agent === agent) assigned = 'yes';
        return;
      }
      if (comment.author.kind !== 'person' || comment.reply) return;
      const own = mayReachAgent(state, comment, here);
      const tagged = taggedAgents(comment.mentions).includes(agent);
      const follows = assigned !== 'no' && !thread.agentReleased && (!thread.releasedAt || comment.createdAt >= thread.releasedAt);
      if (!tagged && !follows) return;
      // A follow-up in a thread whose request still waits for the owner waits with it.
      const reach = !tagged && assigned === 'pending' && own === 'yes' ? 'waiting' : own;
      if (tagged && own === 'yes') assigned = 'yes';
      else if (tagged && own === 'waiting' && assigned === 'no') assigned = 'pending';
      out.push({ ask: { comment, agent, reach }, order });
    });
  }
  return out.sort((a, b) => a.order - b.order).map((o) => o.ask);
}

/** Someone whose words cannot be traced (a missing link, an over-long chain, a thread not opened by a person). */
export const SOMEONE = { id: 'someone', name: 'Someone' } as const;
/** How far back an Ask mine instead chain is followed; past it, the rest counts as someone restricted. */
export const MAX_ASK_CHAIN = 20;

/**
 * Every author whose words a thread asked instead of another (Ask mine instead) repeats: the first comment's author of
 * each thread back along `askedFrom` to the first, in that order. A missing thread, one not opened by a person, or a
 * chain longer than `MAX_ASK_CHAIN` adds `SOMEONE`, who is nobody's id and so never trusted. Empty for a thread not
 * asked instead of another.
 */
export function askedAuthors(state: CanvasState, threadId: Id): { id: Id; name: string }[] {
  const out: { id: Id; name: string }[] = [];
  const seen = new Set<Id>([threadId]);
  let from = state.threads[threadId]?.askedFrom;
  for (let hops = 0; from !== undefined; hops++) {
    const original = state.threads[from];
    if (hops >= MAX_ASK_CHAIN || seen.has(from) || !original) { out.push({ ...SOMEONE }); break; }
    seen.add(from);
    const first = commentsOf(state, from)[0]?.author;
    out.push(first?.kind === 'person' ? { id: judgedAs(first)!, name: first.name } : { ...SOMEONE });
    from = original.askedFrom;
  }
  return out;
}

/** Of these authors, the one with least say on the lane (an owner has the most, `SOMEONE` none); undefined for none. */
export function leastTrusted(state: CanvasState, lane: Lane | undefined, authors: readonly { id: Id; name: string }[], here: Here = {}): { id: Id; name: string; level: number } | undefined {
  let least: { id: Id; name: string; level: number } | undefined;
  for (const a of authors) {
    const level = a.id === SOMEONE.id ? 0 : ownsLane(lane, a.id, here) ? 4 : levelOn(state, lane, a.id, here);
    if (!least || level < least.level) least = { ...a, level };
  }
  return least;
}

/**
 * Whose words a comment carries: its author's, and for a thread asked instead of another every first author back
 * along the chain (`askedAuthors`). None for an agent's or Avec's own comment.
 */
export function wordsOf(state: CanvasState, comment: Comment): { id: Id; name: string }[] {
  if (comment.author.kind !== 'person') return [];
  return [{ id: judgedAs(comment.author)!, name: comment.author.name }, ...askedAuthors(state, comment.threadId)];
}

/** The lane a comment's thread is on. */
const laneOfComment = (state: CanvasState, comment: Comment): Lane | undefined => state.lanes[state.threads[comment.threadId]?.anchor.laneId ?? ''];

/**
 * The one definition of "the owner's own words": a comment whose every writer, back along an Ask mine instead chain,
 * owns the lane its thread is on. An agent's or Avec's comment counts as the owner's, as it always has.
 */
export function ownersOwnWords(state: CanvasState, comment: Comment, here: Here = {}): boolean {
  const lane = laneOfComment(state, comment);
  return wordsOf(state, comment).every((w) => ownsLane(lane, w.id, here));
}

/** The writers of a comment (as `wordsOf`) who may not start processes on its lane's Mac: neither its owner nor level 3. */
export function restrictedWordsOf(state: CanvasState, comment: Comment, here: Here = {}, lane: Lane | undefined = laneOfComment(state, comment)): { id: Id; name: string }[] {
  return wordsOf(state, comment).filter((w) => !ownsLane(lane, w.id, here) && levelOn(state, lane, w.id, here) < 3);
}
