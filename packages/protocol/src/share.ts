// Sharing a canvas: the room's log is a merge.
//
// A host's own entries (its lanes, turns, versions, stills, its agents' replies, and what its owner does on
// the local page) are born in that host's log and forwarded to the room. Everything else is born in the room
// and copied down to each host. So a Mac never waits for the network, and private mode works offline as before.
//
// Two rules keep the two logs telling the same story:
// - a host only reacts to what it has received, so a reply follows its comment in both logs;
// - where two things can happen at the same moment in different places (two comments in one thread, a resolve
//   and a reopen), the state goes by their times, not by their place in the log (state.ts).
import type { LogEntry, Op } from './ops.ts';
import type { Actor, Comment, Id } from './records.ts';
import { laneOfTake, type CanvasState } from './state.ts';
import { mayChangeThread, mayRemoveMark } from './permissions.ts';
import { capReply, parseMentions } from './text.ts';

/** What a host sends up: its own entries only, never ones it copied down, with nothing private in them. */
export function forShare(entry: LogEntry): LogEntry | undefined {
  if (entry.room !== undefined) return undefined; // Born in the room; it has it already.
  const { op } = entry;
  if (op.type !== 'lane.registered') return entry;
  // The folder's name is enough for others to recognise the lane. The path on this Mac stays on this Mac.
  return { ...entry, op: { ...op, lane: { ...op.lane, repoRoot: op.lane.repoRoot.split('/').filter(Boolean).at(-1) ?? '' } } };
}

type Person = Actor & { kind: 'person' };

/**
 * What the room does with an entry a host forwards. A host speaks for its own lanes and for its owner, and
 * for nothing else: it cannot write to another Mac's lane or put words in another person's mouth.
 * Returns the entry to append (the room gives it its own number), or why it is refused.
 * `canvasOwner`: the Mac's owner owns the canvas too.
 */
export function fromHost(entry: LogEntry, state: CanvasState, host: Id, owner: Person, now: number = entry.at, canvasOwner = false): Omit<LogEntry, 'seq'> | string {
  // A take's id stands in for a lane id: it is this Mac's when its iteration's lane is.
  const mine = (laneId: Id | undefined): boolean => laneId !== undefined && (state.lanes[laneId] ?? state.lanes[laneOfTake(state, laneId) ?? ''])?.host === host;
  const iterationMine = (id: Id): boolean => mine(state.iterations[id]?.laneId);
  // A person on a host's local page is that Mac's owner, whatever the local page called them.
  const who = (actor: Actor): Actor | string => {
    if (actor.kind === 'person') return owner;
    if (actor.kind === 'agent') return mine(actor.laneId) ? actor : 'An agent of a lane on another Mac.';
    return actor;
  };
  const actor = who(entry.actor);
  if (typeof actor === 'string') return actor;
  // Where the latest change wins by its time, a Mac's clock must not be able to win every time by running ahead.
  // The room's own time caps it. An honest Mac forwards after the fact, so its time is usually kept as it was,
  // and both logs tell the same story.
  const at = Number.isFinite(entry.at) ? Math.min(entry.at, now) : now;
  const accept = (op: Op): Omit<LogEntry, 'seq'> => ({ at, actor, op, origin: { host, seq: entry.seq } });
  // The room re-applies the rules a canvas's comments get: tags read from the text, and an agent's reply kept to one line.
  const cleaned = (comment: Comment, author: Actor): Comment | string => {
    if (comment.reply) {
      const text = capReply(String(comment.text ?? ''));
      return text ? { ...comment, author, text, mentions: [] } : 'An empty reply.';
    }
    const text = typeof comment.text === 'string' ? comment.text : '';
    if (!text.trim() || text.length > 4000) return 'A comment needs text, at most 4000 characters.';
    return { ...comment, author, mentions: parseMentions(text) };
  };
  const { op } = entry;

  switch (op.type) {
    case 'lane.registered': {
      const known = state.lanes[op.lane.id];
      if (known && known.host !== host) return 'That lane belongs to another Mac.';
      return accept({ ...op, lane: { ...op.lane, owner: owner.id, host } });
    }
    case 'turn.started':
    case 'file.changed':
    case 'agent.message':
    case 'approval.needed':
    case 'turn.ended':
    case 'map.updated':
    case 'build.published':
    case 'capture.updated':
    case 'delivery.held':
    case 'work.updated':
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'version.created':
      return mine(op.version.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'frame.captured':
      return mine(op.frame.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'comment.delivered': {
      const thread = state.threads[state.comments[op.commentId]?.threadId ?? ''];
      return thread && mine(thread.anchor.laneId) ? accept(op) : 'Not a comment for a lane of this Mac.';
    }
    case 'thread.opened': {
      const author = who(op.comment.author);
      if (typeof author === 'string') return author;
      if (author.kind === 'system') return 'A comment needs an author.';
      if (state.threads[op.thread.id] || state.comments[op.comment.id]) return 'Bad or reused id.';
      if (!state.lanes[op.thread.anchor.laneId]) return 'The comment is not attached to a known lane.';
      if (op.comment.reply && !mine(op.thread.anchor.laneId)) return 'A reply in a thread on another Mac.';
      const comment = cleaned(op.comment, author);
      return typeof comment === 'string' ? comment : accept({ ...op, comment });
    }
    case 'comment.added': {
      const author = who(op.comment.author);
      if (typeof author === 'string') return author;
      if (author.kind === 'system') return 'A comment needs an author.';
      const thread = state.threads[op.comment.threadId];
      if (!thread || state.comments[op.comment.id]) return 'No such thread, or a reused id.';
      // An agent answers only in threads on its own Mac's lanes.
      if (op.comment.reply && !mine(thread.anchor.laneId)) return 'A reply in a thread on another Mac.';
      const comment = cleaned(op.comment, author);
      return typeof comment === 'string' ? comment : accept({ ...op, comment });
    }
    case 'thread.resolved':
    case 'thread.reopened':
    case 'thread.released':
      // The owner, on the Mac's own page, by the same rule as anyone on the shared canvas.
      if (!state.threads[op.threadId]) return 'There is no such thread.';
      return mayChangeThread(state, op.threadId, owner.id, {}, canvasOwner) ? accept(op) : 'Only whoever started this thread, the owner of its Mac, or the canvas’s owner can change it.';
    case 'thread.seen':
      return state.threads[op.threadId] ? accept(op) : 'There is no such thread.';
    // The owner, on the Mac's own page: who may use this Mac, and answers to requests on its lanes.
    case 'grant.changed':
      return op.host === host ? accept(op) : 'Only the owner of that Mac can change who may use it.';
    case 'comment.answered': {
      const thread = state.threads[state.comments[op.commentId]?.threadId ?? ''];
      return thread && mine(thread.anchor.laneId) ? accept(op) : 'Not a comment for a lane of this Mac.';
    }
    case 'stroke.added': {
      if (state.strokes[op.stroke.id]) return 'Bad or reused id.';
      return accept({ ...op, stroke: { ...op.stroke, author: owner } });
    }
    case 'stroke.removed':
      return mayRemoveMark(state.strokes[op.strokeId]?.author, owner.id, {}, canvasOwner) ? accept(op) : 'Only whoever drew it, or the canvas’s owner, can remove a drawing.';
    case 'media.removed':
      return mayRemoveMark(state.media[op.mediaId]?.author, owner.id, {}, canvasOwner) ? accept(op) : 'Only whoever added it, or the canvas’s owner, can remove a picture.';
    case 'media.added': {
      if (state.media[op.media.id]) return 'Bad or reused id.';
      return accept({ ...op, media: { ...op.media, author: owner } });
    }
    case 'iteration.asked':
      if (state.iterations[op.iteration.id]) return 'Bad or reused id.';
      return mine(op.iteration.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'iteration.planned':
    case 'take.updated':
    case 'iteration.noted':
    case 'iteration.decided':
    case 'iteration.ended':
      return iterationMine(op.iterationId) ? accept(op) : 'Not an iteration on a lane of this Mac.';
    case 'approval.answered':
      return mine(state.approvals[op.requestId]?.laneId) ? accept(op) : 'Not a request on a lane of this Mac.';
    case 'agent.wakeAsked':
    case 'agent.awake':
    case 'lane.chatShared':
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    // Only the Mac says what it trusts and what it holds back.
    case 'device.trusted':
      return accept(op);
    case 'run.waiting':
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'run.allowed':
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    // A browser offers itself on the shared canvas, never through a Mac.
    case 'device.offered':
      return 'Only a browser offers itself.';
    // Only the room says who left the canvas.
    case 'member.removed':
      return 'Only the room can say who left the canvas.';
    default:
      op satisfies never;
      return 'A host cannot send this.';
  }
}

/** A canvas's state with the parts that depend on which log it was read from taken out, for comparing two logs. */
export function comparable(state: CanvasState): Omit<CanvasState, 'seq'> {
  const { seq: _seq, ...rest } = state;
  return rest;
}
