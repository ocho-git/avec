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
import { framesOf, type LogEntry, type Op } from './ops.ts';
import type { Actor, Comment, Frame, Id } from './records.ts';
import { idHeld, laneOfTake, type CanvasState } from './state.ts';
import { judgedAs, mayChangeThread, mayRemoveMark, PANE_PERSON } from './permissions.ts';
import { capReply, parseMentions } from './text.ts';
import { badShape } from './shape.ts';
import { askedAnchor, mayAskInstead } from './together.ts';

/** What a host sends up: its own entries only, never ones it copied down, with nothing private in them. */
export function forShare(entry: LogEntry): LogEntry | undefined {
  if (entry.room !== undefined) return undefined; // Born in the room; it has it already.
  const { op } = entry;
  if (op.type !== 'lane.registered') return entry;
  // The folder's name is enough for others to recognise the lane. The path on this Mac stays on this Mac.
  return { ...entry, op: { ...op, lane: { ...op.lane, repoRoot: folderName(op.lane.repoRoot) } } };
}

/**
 * What one person (or a Mac of theirs) is sent of an entry. A held change's card is its Mac's owner's: anyone else gets
 * that it waits and on whom, never why Avec could not read it or which files changed: both name files on that Mac.
 */
export function forViewer(entry: LogEntry, state: CanvasState, person: Id): LogEntry {
  const { op } = entry;
  if (op.type !== 'run.waiting' || (!op.unread && !op.changed && !op.changes)) return entry;
  const lane = state.lanes[op.laneId] ?? state.lanes[laneOfTake(state, op.laneId) ?? ''];
  if (lane && lane.owner === person) return entry;
  const { unread: _unread, changed: _changed, changedMore: _more, changes: _changes, changeCount: _count, ...rest } = op;
  return { ...entry, op: rest };
}

/** The last part of a path: what others see of a lane's folder. */
const folderName = (path: string): string => path.split('/').filter(Boolean).at(-1) ?? '';

type Person = Actor & { kind: 'person' };

/** What the canvas beside a Claude chat may send up, as on its own Mac (daemon: VIEWER_OPS). */
const PANE_OPS = new Set<string | undefined>(['thread.opened', 'comment.added', 'thread.seen', 'thread.resolved', 'thread.reopened', 'stroke.added', 'stroke.removed', 'media.added', 'media.removed']);

/**
 * What the room does with an entry a host forwards. A host speaks for its own lanes and for its owner, and
 * for nothing else: it cannot write to another Mac's lane or put words in another person's mouth.
 * Returns the entry to append (the room gives it its own number), or why it is refused.
 * `canvasOwner`: the Mac's owner owns the canvas too.
 */
/** At most this many lanes are looked up for a handover in one batch: the rest wait for the next. */
export const MAX_CLAIMS = 8;
/**
 * Lanes another Mac registered here that this one now registers by the same id, in entries the room has not looked at
 * yet (after `mark`), held for this Mac's person: candidates for `handOver`, with the Mac they would move from. The
 * room decides from its own records which of them move (cloud core.ts `mayHandOver`); nothing on the wire does.
 */
export function laneClaims(entries: readonly LogEntry[], state: CanvasState, host: Id, owner: Id, mark = 0): { laneId: Id; from: Id }[] {
  const claims: { laneId: Id; from: Id }[] = [];
  for (const entry of entries) {
    if (entry.seq <= mark || entry.op.type !== 'lane.registered') continue;
    const known = state.lanes[entry.op.lane.id];
    if (known?.host === undefined || known.host === host || known.owner !== owner || claims.some((c) => c.laneId === known.id)) continue;
    claims.push({ laneId: known.id, from: known.host });
    if (claims.length >= MAX_CLAIMS) break;
  }
  return claims;
}

/**
 * `handOver`: lanes the room let this Mac take over, each from the Mac of the same person on this canvas whose link
 * was revoked (cloud core.ts `mayHandOver`). Taken only while the room still holds the lane under that very Mac, and
 * for the person it holds it for: a lane that moved to a live Mac meanwhile stays where it is.
 */
export function fromHost(entry: LogEntry, state: CanvasState, host: Id, owner: Person, now: number = entry.at, canvasOwner = false, canvasId?: string, handOver?: ReadonlyMap<Id, Id>): Omit<LogEntry, 'seq'> | string {
  // A take's id stands in for a lane id: it is this Mac's when its iteration's lane is.
  const mine = (laneId: Id | undefined): boolean => laneId !== undefined && (state.lanes[laneId] ?? state.lanes[laneOfTake(state, laneId) ?? ''])?.host === host;
  const iterationMine = (id: Id): boolean => mine(state.iterations[id]?.laneId);
  // A session whose turns ran on a lane of another Mac.
  const sessionElsewhere = (sessionId: string): boolean => {
    const running = state.turns[state.running[sessionId] ?? ''];
    if (running && !mine(running.laneId)) return true;
    return Object.values(state.turns).some((t) => t.sessionId === sessionId && !mine(t.laneId));
  };
  // A person on a host's local page is that Mac's owner, whatever the local page called them.
  // Only the three kinds of actor there are, rebuilt from their known fields.
  const who = (actor: unknown): Actor | string => {
    const a = (typeof actor === 'object' && actor !== null ? actor : {}) as Record<string, unknown>;
    // Written in the canvas beside a Claude chat: still the owner, with the mark that says so, so every Mac judges it
    // as the pane's. The mark goes only on this Mac's own owner, as it says; nothing else can put it on anyone.
    if (a.kind === 'person') return a.pane === true || a.id === PANE_PERSON ? { ...owner, pane: true } : owner;
    if (a.kind === 'agent') {
      if (typeof a.laneId !== 'string' || (a.agent !== 'claude' && a.agent !== 'codex' && a.agent !== 'generic')) return 'Not an agent.';
      if (!mine(a.laneId)) return 'An agent of a lane on another Mac.';
      return { kind: 'agent', agent: a.agent, laneId: a.laneId, ...(typeof a.sessionId === 'string' ? { sessionId: a.sessionId } : {}) };
    }
    if (a.kind === 'system') return { kind: 'system' };
    return 'Nobody the room knows.';
  };
  const actor = who(entry.actor);
  if (typeof actor === 'string') return actor;
  // The pane writes comments and marks and says what it has seen; it answers, grants and trusts nothing.
  const pane = actor.kind === 'person' && actor.pane === true;
  if (pane && !PANE_OPS.has(entry.op?.type)) return 'Claude’s pane answers nothing: its owner answers in their own browser.';
  // Whose these words are: the entry's own author, marked as the pane's whenever the entry is.
  const authorOf = (named: unknown): Actor | string => (pane ? actor : who(named));
  const as = judgedAs(actor) ?? owner.id;
  const shape = badShape(trimmed(entry.op));
  if (shape) return shape;
  // Where the latest change wins by its time, a Mac's clock must not be able to win every time by running ahead.
  // The room's own time caps it. An honest Mac forwards after the fact, so its time is usually kept as it was,
  // and both logs tell the same story. The same goes for the times a thread and a comment carry inside them.
  const at = Number.isFinite(entry.at) ? Math.min(entry.at, now) : now;
  const capped = (time: number) => Math.min(time, at);
  const accept = (op: Op): Omit<LogEntry, 'seq'> => ({ at, actor, op, origin: { host, seq: entry.seq } });
  // The room re-applies the rules a canvas's comments get: tags read from the text, and an agent's reply kept to
  // one line. Only an agent replies, and an agent only replies, in a thread on its own lane.
  const cleaned = (comment: Comment, author: Actor, laneId: Id): Comment | string => {
    if ((author.kind === 'agent') !== (comment.reply !== undefined)) return author.kind === 'agent' ? 'An agent only replies.' : 'Only an agent replies.';
    if (author.kind === 'agent' && author.laneId !== laneId) return 'An agent replies only on its own lane.';
    const createdAt = capped(comment.createdAt);
    if (comment.reply) {
      const text = capReply(comment.text);
      return text ? { ...comment, author, text, mentions: [], createdAt } : 'An empty reply.';
    }
    if (!comment.text.trim() || comment.text.length > 4000) return 'A comment needs text, at most 4000 characters.';
    return { ...comment, author, mentions: parseMentions(comment.text), createdAt };
  };
  const op = trimmed(entry.op);

  switch (op.type) {
    case 'lane.registered': {
      const known = state.lanes[op.lane.id];
      if (known && known.host !== host && !(known.host !== undefined && handOver?.get(known.id) === known.host && known.owner === owner.id)) return 'That lane belongs to another Mac.';
      // A take's id stands in for a lane id: a lane may not take one.
      if (state.takeOf[op.lane.id]) return 'That id is a take’s.';
      if (!known && idHeld(state, op.lane.id, false)) return 'Bad or reused id.';
      // The folder's name only, whatever the Mac sent: a full path could pass for a checkout on someone else's Mac.
      // Its repository only as this canvas: projects are grouped by `repo`, and a Mac must not name its project a
      // checkout of a repository that shares elsewhere (or of nothing) to sit beside another person's checkouts.
      // Its project only as one of this Mac's own lanes here: a worktree shows under its project, never under someone
      // else's. Any other project it names is left out, and it shows as a project of its own.
      const { repo, project, ...rest } = op.lane;
      const parent = project !== undefined && project !== op.lane.id ? state.lanes[project] : undefined;
      const under = parent && parent.host === host && !parent.project ? { project: parent.id } : {};
      return accept({ ...op, lane: { ...rest, ...under, ...(repo !== undefined && repo === canvasId ? { repo } : {}), repoRoot: folderName(op.lane.repoRoot), owner: owner.id, host } });
    }
    case 'turn.started':
      if (idHeld(state, op.turnId) || op.turnId === op.sessionId) return 'Bad or reused id.';
      if (sessionElsewhere(op.sessionId)) return 'That session is another Mac’s.';
      // A session's id is its own: held by nothing else, and it stays on the lane it was started on.
      if (state.sessions?.[op.sessionId] === undefined ? idHeld(state, op.sessionId) : state.sessions[op.sessionId] !== op.laneId) return 'Bad or reused id.';
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'file.changed':
    case 'turn.ended':
      // Turns are kept per session: another Mac's session must not be started, changed or ended from here.
      if (sessionElsewhere(op.sessionId)) return 'That session is another Mac’s.';
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'approval.needed':
      // An id names one thing: a request may be said again (it keeps the first), never under another record's id.
      if (!state.approvals[op.requestId] && idHeld(state, op.requestId)) return 'Bad or reused id.';
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'agent.message':
    case 'map.updated':
    case 'build.published':
    case 'capture.updated':
    case 'delivery.held':
    case 'work.updated':
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    // An id names one thing for good: a version, a still or a turn another Mac already holds is never replaced.
    case 'version.created':
      if (idHeld(state, op.version.id)) return 'Bad or reused id.';
      return mine(op.version.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'frame.captured':
      if (idHeld(state, op.frame.id)) return 'Bad or reused id.';
      return mine(op.frame.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'lane.seen':
      return 'Only the room says when it first saw a lane.';
    case 'version.measured':
      // Only about a version of its own lane, which it holds already.
      return mine(op.laneId) && state.versions[op.versionId]?.laneId === op.laneId ? accept(op) : 'Not a version of this Mac.';
    case 'frame.compared':
      // Only about a still of its own lane, which it holds already.
      return mine(op.laneId) && state.frames[op.frameId]?.laneId === op.laneId ? accept(op) : 'Not a still of this Mac.';
    case 'frames.captured': {
      const frames = framesOf(op);
      if (frames.some((f) => idHeld(state, f.id)) || new Set(frames.map((f) => f.id)).size !== frames.length) return 'Bad or reused id.';
      return frames.every((f) => mine(f.laneId)) ? accept(op) : 'Not a lane of this Mac.';
    }
    case 'comment.delivered': {
      const thread = state.threads[state.comments[op.commentId]?.threadId ?? ''];
      return thread && mine(thread.anchor.laneId) ? accept(op) : 'Not a comment for a lane of this Mac.';
    }
    case 'thread.opened': {
      const writer = authorOf(op.comment.author);
      if (typeof writer === 'string') return writer;
      if (writer.kind === 'system') return 'A comment needs an author.';
      if (op.thread.id === op.comment.id || idHeld(state, op.thread.id) || idHeld(state, op.comment.id)) return 'Bad or reused id.';
      // The comment that opens a thread is in that thread, not one somewhere else.
      if (op.comment.threadId !== op.thread.id) return 'The comment is not in the thread it opens.';
      if (!state.lanes[op.thread.anchor.laneId]) return 'The comment is not attached to a known lane.';
      // What the thread points at is on its own lane: a still or a version of another lane would lend its
      // component, source and labels to this one.
      const laneOfThread = op.thread.anchor.laneId;
      const web = op.thread.anchor.web;
      if (web?.referenceFrameId && state.frames[web.referenceFrameId]?.laneId !== laneOfThread) return 'The still is not on the thread’s lane.';
      if (web?.versionId && state.versions[web.versionId]?.laneId !== laneOfThread) return 'The version is not on the thread’s lane.';
      if (op.thread.versionId && state.versions[op.thread.versionId]?.laneId !== laneOfThread) return 'The version is not on the thread’s lane.';
      if (op.comment.reply && !mine(op.thread.anchor.laneId)) return 'A reply in a thread on another Mac.';
      const comment = cleaned(op.comment, writer, op.thread.anchor.laneId);
      if (typeof comment === 'string') return comment;
      // Ask mine instead: said by the Mac whose checkout it is, of its owner's own thread there.
      if (op.thread.askedFrom !== undefined && !(mine(laneOfThread) && comment.author.kind === 'person' && mayAskInstead(state, op.thread.askedFrom, laneOfThread, (lane) => lane.owner === (comment.author as { id: string }).id))) return 'Ask mine instead opens a thread on your own checkout of the same project.';
      // A thread starts open, now: a time ahead of the room's would let nobody change it again. Asked instead: where
      // it points is rebuilt from the Mac's own checkout, and it carries no drawings.
      const asked = op.thread.askedFrom !== undefined;
      const { strokes: _strokes, ...unmarked } = op.thread;
      const t = asked ? { ...unmarked, anchor: askedAnchor(state, op.thread.anchor) } : op.thread;
      const thread = {
        ...t, createdAt: capped(t.createdAt),
        ...(t.statusAt !== undefined ? { statusAt: capped(t.statusAt) } : {}),
        ...(t.reopenedAt !== undefined ? { reopenedAt: capped(t.reopenedAt) } : {}),
        ...(t.releasedAt !== undefined ? { releasedAt: capped(t.releasedAt) } : {}),
      };
      return accept({ ...op, thread, comment });
    }
    case 'comment.added': {
      const writer = authorOf(op.comment.author);
      if (typeof writer === 'string') return writer;
      if (writer.kind === 'system') return 'A comment needs an author.';
      const thread = state.threads[op.comment.threadId];
      if (!thread || idHeld(state, op.comment.id)) return 'No such thread, or a reused id.';
      // An agent answers only in threads on its own Mac's lanes.
      if (op.comment.reply && !mine(thread.anchor.laneId)) return 'A reply in a thread on another Mac.';
      const comment = cleaned(op.comment, writer, thread.anchor.laneId);
      return typeof comment === 'string' ? comment : accept({ ...op, comment });
    }
    case 'thread.resolved':
    case 'thread.reopened':
    case 'thread.released':
      // The owner, on the Mac's own page, by the same rule as anyone on the shared canvas.
      if (!state.threads[op.threadId]) return 'There is no such thread.';
      return mayChangeThread(state, op.threadId, as, {}, canvasOwner && !pane) ? accept(op) : 'Only whoever started this thread, the owner of its Mac, or the canvas’s owner can change it.';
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
      if (idHeld(state, op.stroke.id)) return 'Bad or reused id.';
      return accept({ ...op, stroke: { ...op.stroke, author: actor as Person } });
    }
    case 'stroke.removed':
      return mayRemoveMark(state.strokes[op.strokeId]?.author, as, {}, canvasOwner && !pane) ? accept(op) : 'Only whoever drew it, or the canvas’s owner, can remove a drawing.';
    case 'media.removed':
      return mayRemoveMark(state.media[op.mediaId]?.author, as, {}, canvasOwner && !pane) ? accept(op) : 'Only whoever added it, or the canvas’s owner, can remove a picture.';
    case 'media.added': {
      if (idHeld(state, op.media.id)) return 'Bad or reused id.';
      return accept({ ...op, media: { ...op.media, author: actor as Person } });
    }
    case 'iteration.asked':
      if (idHeld(state, op.iteration.id)) return 'Bad or reused id.';
      return mine(op.iteration.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'iteration.planned': {
      if (!iterationMine(op.iterationId)) return 'Not an iteration on a lane of this Mac.';
      // Each take id is new: not another iteration's take, and not a lane's id.
      const ids = op.takes.map((t) => t.id);
      if (new Set(ids).size !== ids.length || ids.some((id) => idHeld(state, id))) return 'A take id that is already in use.';
      return accept(op);
    }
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
    case 'run.queued':
    case 'run.closed':
      return mine(op.laneId) ? accept(op) : 'Not a lane of this Mac.';
    case 'run.allowed':
    case 'run.declined':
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

/**
 * A still's text cut to what anyone reads of it: iOS gives labels and values of any length, and a Mac from before
 * this does not cut them itself. Cut here, the still is kept; refused, a whole screen would be missing for one label.
 */
function trimmed(op: Op): Op {
  if (op.type === 'frames.captured') {
    if (!Array.isArray(op.frames) || typeof op.common !== 'object' || op.common === null) return op;
    return { ...op, common: trimFrame(op.common), frames: op.frames.map((part) => (typeof part === 'object' && part !== null ? trimFrame(part) : part)) };
  }
  if (op.type !== 'frame.captured' || typeof op.frame !== 'object' || op.frame === null || !Array.isArray(op.frame.regions)) return op;
  return { ...op, frame: trimFrame(op.frame) as Frame };
}

/** The title and the regions' text of a frame, or of a part of one, cut; what it does not carry stays absent. */
function trimFrame(frame: Partial<Frame>): Partial<Frame> {
  const cut = (v: unknown, max = 2000) => (typeof v === 'string' && v.length > max ? v.slice(0, max) : v);
  const fields = ['label', 'value', 'identifier', 'parent', 'component', 'source', 'classes'] as const;
  const out = { ...frame };
  if (typeof out.title === 'string') out.title = cut(out.title, 500) as string;
  if (Array.isArray(out.regions)) out.regions = out.regions.map((r) => {
    if (typeof r !== 'object' || r === null) return r;
    const each = { ...r } as Record<string, unknown>;
    for (const f of fields) if (f in each) each[f] = cut(each[f]);
    return each as unknown as typeof r;
  });
  return out;
}
