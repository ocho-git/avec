// Who may prompt an agent. The rule is one function, used by the Mac that hosts the agent (which enforces it)
// and by every canvas (which shows what will happen), so the two never disagree.
import type { Comment, Id, Lane, Level } from './records.ts';
import type { CanvasState } from './state.ts';

/** What the one asking knows about itself. A canvas knows nothing extra. A Mac's daemon knows which Mac it is and who owns it. */
export interface Here {
  /** This Mac, as the room names it. A lane born on this Mac does not carry the name locally. */
  host?: Id;
  /** Ids this Mac's owner goes by: the signed-in person, and the Mac's own local name for them. */
  owners?: ReadonlySet<Id>;
}

export const hostOf = (lane: Lane | undefined, here: Here = {}): Id | undefined => lane?.host ?? here.host;

/** Whether `person` owns the Mac that hosts `lane`. */
export function ownsLane(lane: Lane | undefined, person: Id, here: Here = {}): boolean {
  if (!lane) return false;
  return lane.owner === person || (lane.host === undefined && (here.owners?.has(person) ?? false)) || (lane.host !== undefined && lane.host === here.host && (here.owners?.has(person) ?? false));
}

/** What a person may do on the Mac that hosts `lane`. Its owner may do everything that can be granted. */
export function levelOn(state: CanvasState, lane: Lane | undefined, person: Id, here: Here = {}): Level {
  if (ownsLane(lane, person, here)) return 3;
  const host = hostOf(lane, here);
  const grant = host ? state.grants[host]?.[person] : undefined;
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
  if (levelOn(state, lane, comment.author.id, here) >= 2) return 'yes';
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
