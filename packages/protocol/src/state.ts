// The state of a canvas is what you get by applying its log in order. Nothing else feeds it:
// no clock, no random ids. Two replays of the same log give the same state.
import { repairFrameScale } from './frame-geometry.ts';
import type { ScreenMap } from './map.ts';
import { framesOf, type LogEntry } from './ops.ts';
import type { DeviceKey } from './signing.ts';
import { levelOn, ownsLane } from './permissions.ts';
import { subjectKey, type Comment, type Frame, type Id, type Iteration, type Lane, type Take, type Level, type Media, type Rect, type Stroke, type Thread, type Time, type Turn, type Version } from './records.ts';

export interface CanvasState {
  work?: Record<string, { commentIds: Id[]; phase: 'sending' | 'queued' | 'received' | 'paused' | 'review' | 'replied'; at: Time }>;
  captures?: Record<Id, { versionId: Id; phase: 'updating' | 'ready' | 'failed'; note?: string; at: Time }>;
  /** Sequence number of the last entry applied. */
  seq: number;
  lanes: Record<Id, Lane>;
  versions: Record<Id, Version>;
  /** Version ids per lane, oldest first. */
  laneVersions: Record<Id, Id[]>;
  /** The latest screen map per lane. */
  maps: Record<Id, ScreenMap>;
  frames: Record<Id, Frame>;
  /** Per lane: subject key to the id of its newest frame. */
  current: Record<Id, Record<string, Id>>;
  /** Per still: how it differs from its repository's base still (`frame.compared`), as its Mac said last. */
  compared?: Record<Id, Comparison>;
  /** Lanes whose Mac has measured one of their versions ahead of its base: work of their own, once (fold on merge). */
  workedOn?: Record<Id, true>;
  /** When the room first saw each shared lane (`lane.seen`): the order a repository's base is chosen by. */
  seenAt?: Record<Id, Time>;
  threads: Record<Id, Thread>;
  comments: Record<Id, Comment>;
  /** Comment ids per thread, oldest first. */
  threadComments: Record<Id, Id[]>;
  /** Tagged comments that have reached an agent: comment id to when and which session. */
  delivered: Record<Id, { at: Time; sessionId: string }>;
  deliveredByAgent: Record<string, { at: Time; sessionId: string }>;
  /** Per Mac, per person: what its owner lets them do there. Nobody listed means level 1. */
  grants: Record<Id, Record<Id, { level: Level; by: Id; at: Time }>>;
  /** The owner's answer to a comment that asked an agent for something without the right to. */
  answers: Record<Id, { answer: 'approved' | 'rejected'; by: Id; at: Time }>;
  /** Per lane: the newest build others can pull. */
  builds: Record<Id, { versionId: Id; bundleId: string; bytes: number; sha256?: string; at: Time }>;
  /** People taken off the canvas, and when. Absent on a canvas nobody has left. */
  removed?: Record<Id, Time>;
  /** On a Mac that shares to several canvases: people taken off one of them, by canvas, and when. Only that canvas's projects. */
  removedIn?: Record<Id, Record<Id, Time>>;
  /** Per lane and agent (`laneId:agent`): comments its Mac holds back from the agent, and why. */
  held?: Record<string, { commentIds: Id[]; note?: string; at: Time }>;
  /** Per person, per thread: when they last looked at it. */
  seen: Record<Id, Record<Id, Time>>;
  strokes: Record<Id, Stroke>;
  media: Record<Id, Media>;
  turns: Record<Id, Turn>;
  /** Session id to the turn that is running in it. */
  running: Record<string, Id>;
  /** Every agent session named on the canvas, to the lane it was started on. Its id is in the one namespace too. */
  sessions: Record<string, Id>;
  /** The last thing each lane's agent said. */
  activity: Record<Id, { at: Time; text: string }>;
  /** Screens tried a few ways. A take's versions and stills are under its own id in `laneVersions` and `current`. */
  iterations: Record<Id, Iteration>;
  /** Take id to the id of its iteration. */
  takeOf: Record<Id, Id>;
  /** Per lane: the last time someone asked to wake its agent, and what its Mac said. */
  wakes: Record<Id, Wake>;
  /** Lanes whose owner lets people who may prompt its agent see its conversation. */
  chatShared: Record<Id, boolean>;
  /** What agents asked the owner to allow, by request id, and the answer once there is one. */
  approvals: Record<Id, Approval>;
  /** Browsers offered for signing answers, by device id, and which Macs trust them. */
  devices?: Record<Id, Device>;
  /** Per lane (or take): the version its Mac holds back from building until someone who may start processes says yes. */
  runs?: Record<Id, RunWait>;
}

export interface Device {
  id: Id;
  personId: Id;
  name: string;
  publicKey: DeviceKey;
  at: Time;
  /** Its person's name as the room said it on the offer, so a Mac's owner can tell whose browser it is. */
  personName?: string;
  /** The Macs that trust it, by `entryHost`: a host id in the room's log, `''` for this Mac in a Mac's own log. */
  trustedBy?: string[];
}

export interface RunWait {
  laneId: Id;
  versionId: Id;
  /** Whose request the change was made for. */
  by: { id: Id; name: string };
  /** Everyone else whose request is in the change. */
  others?: { id: Id; name: string }[];
  /** Also the checkout's first build here: its build commands have not run on that Mac yet. Asked on its own. */
  firstBuild?: true;
  /** The owner said yes to the first build alone, then. */
  firstAllowedAt?: Time;
  /** The owner's own edits are in the change too. */
  mine?: true;
  /** When the first request in it was delivered. */
  since?: Time;
  /** The other worktrees of the same repository changed since, each at the version a yes builds: one card for all. */
  also?: { laneId: Id; versionId: Id }[];
  /** Avec could not read a worktree's change while requests waited, and why. */
  unread?: string;
  /** A chat's tool that may change files was still running in the project when this was asked: it asks again once that stops. */
  working?: true;
  /** Its Mac closes the card once a yes is carried out: a yes still on it a while later was not taken. */
  closes?: true;
  /** Asked again after the owner's yes: what it would build changed since, so that yes no longer covers it. */
  again?: true;
  /** The yes was Back to normal: the owner fixed it by hand. */
  back?: true;
  /**
   * The project is guarded (runs.ts): this card asks for one tree of it, by hash. A yes approves exactly that tree;
   * Back to normal ends the guard and is offered on an open card too.
   */
  guarded?: true;
  tree?: string;
  /** What changed since the last approved tree, by path: its Mac's owner alone is sent these (share.ts `forViewer`). */
  changed?: string[];
  changedMore?: number;
  /** Every change since the last yes (up to MAX_CHANGES), and how many there were: the owner's alone (share.ts). */
  changes?: { path: string; how: 'added' | 'removed' | 'changed' | 'mode' }[];
  changeCount?: number;
  /** Every project on the Mac is guarded with this one: the words reached a chat Avec could not name. */
  wide?: true;
  /** Guarded, and it serves from the owner's own dev server, which Avec does not show then. */
  ownServer?: true;
  at: Time;
  allowedAt?: Time;
  allowedBy?: Id;
  /** The Mac's owner said no, to this version or an earlier one of the same change: it stays unbuilt. */
  declinedAt?: Time;
  declinedBy?: Id;
  /** The yes waits for this turn to end before the Mac builds: "Building when Claude finishes", while it runs. */
  queuedTurn?: Id;
}

/** Whether a card still waits for an answer: neither yes nor no yet. */
export const runOpen = (run: RunWait | undefined): run is RunWait => !!run && run.allowedAt === undefined && run.declinedAt === undefined;

/** Whether a card was said no to and not yes since: its owner may still build it after all. */
export const runDeclined = (run: RunWait | undefined): boolean => !!run && run.declinedAt !== undefined && run.allowedAt === undefined;

/** In a Mac's own log, `entryHost` for that Mac itself. */
export const THIS_MAC = '';

/**
 * The Mac an entry was born on: its host in the room's log, `THIS_MAC` for one born in a Mac's own log. Undefined for
 * one born in the room, or copied down from it.
 */
export function entryHost(entry: Pick<LogEntry, 'origin' | 'room'>): string | undefined {
  return entry.origin?.host ?? (entry.room === undefined ? THIS_MAC : undefined);
}

/**
 * Whether an entry from a person needs a browser's signature to count for a lane: it came through the room (born
 * there, or copied down from it), not from the Mac's own page. In the room's log a lane's entries from its Mac carry
 * `origin`; in a Mac's own log, entries copied down carry `room`.
 */
export function needsSignature(entry: Pick<LogEntry, 'origin' | 'room'>, laneHost: Id | undefined): boolean {
  return entry.origin === undefined && (entry.room !== undefined || laneHost !== undefined);
}

/** Whether `signed` is by a browser of `person` that the lane's Mac trusts, as far as the log says. The Mac checks the signature itself. */
export function signedByTrusted(state: CanvasState, signed: { device: Id } | undefined, person: Id, laneHost: Id | undefined): boolean {
  const device = state.devices?.[signed?.device ?? ''];
  return !!device && device.personId === person && (device.trustedBy ?? []).includes(laneHost ?? THIS_MAC);
}

export interface Approval {
  id: Id;
  laneId: Id;
  sessionId: string;
  tool: string;
  summary: string;
  at: Time;
  answer?: 'allow' | 'deny' | 'expired';
  answeredAt?: Time;
  answeredBy?: Id;
}

export interface Wake {
  askedAt?: Time;
  askedBy?: Id;
  /** Awake until then, as the Mac said. Null or absent: asleep. */
  until?: Time | null;
  note?: string;
  /** When the Mac last said anything about it. */
  at?: Time;
}

/** What `frame.compared` says of a still. */
export interface Comparison { baseFrameId: Id; ratio: number; boxes: Rect[]; /** Null when either still's regions were not known. */ moved: string[] | null; at: Time }

export function emptyState(): CanvasState {
  return {
    seq: 0, lanes: {}, versions: {}, laneVersions: {}, maps: {}, frames: {}, current: {},
    threads: {}, comments: {}, threadComments: {}, delivered: {}, deliveredByAgent: {}, grants: {}, answers: {}, builds: {}, seen: {}, strokes: {}, media: {}, turns: {}, running: {}, sessions: {}, activity: {}, iterations: {}, takeOf: {}, wakes: {}, chatShared: {}, approvals: {},
  };
}

export class LogGapError extends Error {
  readonly expected: number;
  readonly got: number;
  constructor(expected: number, got: number) {
    super(`Log entry ${got} arrived, expected ${expected}.`);
    this.expected = expected;
    this.got = got;
  }
}

/**
 * Bumped by hand whenever what `apply` makes changes in a way its own text does not show (a helper it calls). A room
 * does not wake from a snapshot made by other rules.
 */
export const STATE_RULES = 2;

/** Applies one entry in place. Entries must arrive in order with no gaps. Unknown ops are skipped, so old clients survive new ops. */
export function apply(state: CanvasState, entry: LogEntry): CanvasState {
  if (entry.seq !== state.seq + 1) throw new LogGapError(state.seq + 1, entry.seq);
  state.seq = entry.seq;
  const op = entry.op;
  switch (op.type) {
    case 'work.updated':
      (state.work ??= {})[`${op.laneId}:${op.agent}`] = { commentIds: op.commentIds, phase: op.phase, at: entry.at };
      break;
    case 'capture.updated':
      (state.captures ??= {})[op.laneId] = { versionId: op.versionId, phase: op.phase, ...(op.note ? { note: op.note } : {}), at: entry.at };
      break;
    case 'lane.registered':
      // One namespace for every id: a lane never takes an id something else holds (a take above all, which stands in
      // for a lane id).
      // (Versions said before their lane only list it.)
      if (!state.lanes[op.lane.id] && idHeld(state, op.lane.id, false)) break;
      state.lanes[op.lane.id] = op.lane;
      state.laneVersions[op.lane.id] ??= [];
      state.current[op.lane.id] ??= {};
      break;
    case 'turn.started': {
      if (state.turns[op.turnId]) break; // The first to name a turn keeps it.
      state.turns[op.turnId] = { id: op.turnId, laneId: op.laneId, sessionId: op.sessionId, ...(entry.actor.kind === 'agent' ? { agent: entry.actor.agent } : {}), startedAt: entry.at, touched: [] };
      state.running[op.sessionId] = op.turnId;
      state.sessions ??= {};
      state.sessions[op.sessionId] ??= op.laneId;
      break;
    }
    case 'file.changed': {
      const turn = state.turns[state.running[op.sessionId] ?? ''];
      if (turn) {
        if (!turn.touched.includes(op.path)) turn.touched.push(op.path);
        (turn.edits ??= []).push({ path: op.path, at: entry.at, ...(op.stills ? { stills: op.stills } : {}) });
      }
      break;
    }
    case 'agent.message':
      state.activity[op.laneId] = { at: entry.at, text: op.text };
      break;
    case 'approval.needed':
      if (!state.approvals[op.requestId]) state.approvals[op.requestId] = { id: op.requestId, laneId: op.laneId, sessionId: op.sessionId, tool: op.tool, summary: op.summary, at: entry.at };
      break;
    case 'approval.answered': {
      const a = state.approvals[op.requestId];
      // The first answer stands, but only an answer that counts: the Mac's own (`expired`), the lane's owner's, or,
      // on the Mac's own log, one the room copied down after checking it came from the owner. Anyone else's answer
      // is ignored here as it is on the Mac, so it cannot stop the canvas asking.
      const lane = state.lanes[a?.laneId ?? ''];
      // Through the room, it counts only signed by a browser that the lane's Mac trusts, as the Mac itself checks.
      const signed = entry.actor.kind === 'person' && (!needsSignature(entry, lane?.host) || signedByTrusted(state, op.signed, entry.actor.id, lane?.host));
      const counts = entry.actor.kind === 'system' || (entry.actor.kind === 'person' && signed && (lane?.owner === entry.actor.id || (lane?.host === undefined && entry.room !== undefined)));
      if (a && !a.answer && counts) {
        a.answer = op.answer;
        a.answeredAt = entry.at;
        if (entry.actor.kind === 'person') a.answeredBy = entry.actor.id;
      }
      break;
    }
    case 'turn.ended': {
      const turn = state.turns[state.running[op.sessionId] ?? ''];
      if (turn) {
        turn.endedAt = entry.at;
        if (op.versionId !== undefined) turn.versionId = op.versionId;
      }
      delete state.running[op.sessionId];
      if (op.summary) state.activity[op.laneId] = { at: entry.at, text: op.summary };
      break;
    }
    case 'version.created':
      if (state.versions[op.version.id]) break; // The first to name a version keeps it.
      state.versions[op.version.id] = op.version;
      (state.laneVersions[op.version.laneId] ??= []).push(op.version.id);
      if ((op.version.base?.ahead ?? 0) > 0) (state.workedOn ??= {})[op.version.laneId] = true;
      break;
    case 'map.updated':
      state.maps[op.laneId] = op.map;
      break;
    case 'frame.captured':
    case 'frames.captured':
      for (const frame of framesOf(op)) {
        if (state.frames[frame.id]) continue; // The first to name a still keeps it.
        state.frames[frame.id] = repairFrameScale(frame, state.frames[frame.change?.fromFrameId ?? state.current[frame.laneId]?.[subjectKey(frame.subject)] ?? '']);
        (state.current[frame.laneId] ??= {})[subjectKey(frame.subject)] = frame.id;
      }
      break;
    case 'version.measured': {
      // Its own Mac's word on its own version: never a person's, never about another lane's.
      const version = state.versions[op.versionId];
      if (entry.actor.kind !== 'system' || version?.laneId !== op.laneId) break;
      state.versions[op.versionId] = { ...version, base: op.base };
      if (op.base.ahead > 0) (state.workedOn ??= {})[op.laneId] = true;
      break;
    }
    case 'frame.compared': {
      // Its own Mac's word on its own still: never a person's, never about another lane's.
      if (entry.actor.kind !== 'system' || state.frames[op.frameId]?.laneId !== op.laneId) break;
      (state.compared ??= {})[op.frameId] = { baseFrameId: op.baseFrameId, ratio: op.ratio, boxes: op.boxes, moved: op.moved, at: entry.at };
      break;
    }
    case 'lane.seen':
      // The room's word alone, and the first time counts.
      if (entry.actor.kind !== 'system' || entry.origin) break;
      if (op.cleared) delete state.seenAt?.[op.laneId];
      else (state.seenAt ??= {})[op.laneId] ??= entry.at;
      break;
    case 'thread.opened':
      state.threads[op.thread.id] = op.thread;
      state.comments[op.comment.id] = op.comment;
      state.threadComments[op.thread.id] = [op.comment.id];
      break;
    case 'comment.added': {
      if (!state.threads[op.comment.threadId] || state.comments[op.comment.id]) break;
      state.comments[op.comment.id] = op.comment;
      // Kept in the order they were written, not the order they arrived: a host's log and the room's log
      // can see two comments made at the same moment in different orders, and must still agree.
      const ids = (state.threadComments[op.comment.threadId] ??= []);
      const before = (id: Id) => {
        const other = state.comments[id];
        return !other || other.createdAt < op.comment.createdAt || (other.createdAt === op.comment.createdAt && id < op.comment.id);
      };
      let at = ids.length;
      while (at > 1 && !before(ids[at - 1]!)) at--; // Never ahead of the comment that opened the thread.
      ids.splice(at, 0, op.comment.id);
      break;
    }
    case 'comment.delivered':
      state.delivered[op.commentId] = { at: entry.at, sessionId: op.sessionId };
      state.deliveredByAgent[`${op.commentId}:${entry.actor.kind === 'agent' ? entry.actor.agent : 'claude'}`] = { at: entry.at, sessionId: op.sessionId };
      break;
    // The latest change wins by its time, not by its place in the log, for the same reason as above.
    case 'thread.resolved': {
      const thread = state.threads[op.threadId];
      if (thread && entry.at >= (thread.statusAt ?? 0)) {
        thread.status = 'resolved';
        thread.statusAt = entry.at;
      }
      break;
    }
    case 'thread.reopened': {
      const thread = state.threads[op.threadId];
      if (thread && entry.at >= (thread.statusAt ?? 0)) {
        thread.status = 'open';
        thread.reopenedAt = entry.at;
        thread.statusAt = entry.at;
      }
      break;
    }
    case 'thread.released': {
      const thread = state.threads[op.threadId];
      if (thread && entry.at >= (thread.releasedAt ?? 0)) {
        thread.agentReleased = op.released;
        thread.releasedAt = entry.at;
      }
      break;
    }
    // Both can be set in two places at once (the shared canvas and the Mac's own page): the later one wins.
    case 'grant.changed': {
      const known = state.grants[op.host]?.[op.person];
      // A grant made before someone was taken off the canvas does not bring them back.
      if (entry.at < (state.removed?.[op.person] ?? -Infinity)) break;
      if (!known || entry.at >= known.at) (state.grants[op.host] ??= {})[op.person] = { level: op.level, by: entry.actor.kind === 'person' ? entry.actor.id : '', at: entry.at };
      break;
    }
    case 'member.removed': {
      // Only the room writes this; whoever holds the log checks that before it gets in.
      if (entry.actor.kind !== 'system') break;
      // Said by one canvas's room on a Mac that shares to several: that canvas's projects only, and the levels its
      // owner set stay as they are (a grant made after it counts again, `removedOn`).
      if (op.canvas !== undefined) {
        const was = ((state.removedIn ??= {})[op.canvas] ??= {});
        was[op.personId] = Math.max(was[op.personId] ?? 0, entry.at);
        break;
      }
      (state.removed ??= {})[op.personId] = Math.max(state.removed[op.personId] ?? 0, entry.at);
      for (const host of Object.keys(state.grants)) delete state.grants[host]![op.personId];
      break;
    }
    case 'delivery.held': {
      const key = `${op.laneId}:${op.agent}`;
      if (op.commentIds.length) (state.held ??= {})[key] = { commentIds: op.commentIds, ...(op.note ? { note: op.note } : {}), at: entry.at };
      else if (state.held) delete state.held[key];
      break;
    }
    case 'comment.answered': {
      const known = state.answers[op.commentId];
      if (!known || entry.at >= known.at) state.answers[op.commentId] = { answer: op.answer, by: entry.actor.kind === 'person' ? entry.actor.id : '', at: entry.at };
      break;
    }
    case 'build.published':
      state.builds[op.laneId] = { versionId: op.versionId, bundleId: op.bundleId, bytes: op.bytes, ...(op.sha256 ? { sha256: op.sha256 } : {}), at: entry.at };
      break;
    case 'thread.seen':
      if (entry.actor.kind === 'person') {
        const mine = (state.seen[entry.actor.id] ??= {});
        mine[op.threadId] = Math.max(mine[op.threadId] ?? 0, entry.at);
      }
      break;
    case 'stroke.added':
      state.strokes[op.stroke.id] = op.stroke;
      break;
    case 'stroke.removed':
      delete state.strokes[op.strokeId];
      break;
    case 'media.added':
      state.media[op.media.id] = op.media;
      break;
    case 'media.removed':
      delete state.media[op.mediaId];
      break;
    case 'iteration.asked': {
      const i = op.iteration;
      if (state.iterations[i.id]) break;
      state.iterations[i.id] = {
        id: i.id, laneId: i.laneId, anchor: i.anchor, prompt: i.prompt, count: i.count, author: entry.actor,
        status: 'planning', takes: [], createdAt: entry.at,
      };
      break;
    }
    case 'iteration.planned': {
      const it = state.iterations[op.iterationId];
      if (!it || it.takes.length) break;
      // A take's id stands in for a lane id: only an id nothing holds yet, so a take can never stand for a lane.
      const fresh = op.takes.filter((t, i) => !idHeld(state, t.id) && op.takes.findIndex((o) => o.id === t.id) === i);
      it.fromVersionId = op.fromVersionId;
      it.takes = fresh.map((t) => ({ ...t, status: 'waiting' }));
      it.status = 'running';
      for (const t of fresh) {
        // The first iteration to name a take keeps it.
        state.takeOf[t.id] ??= it.id;
        state.laneVersions[t.id] ??= [];
        state.current[t.id] ??= {};
      }
      break;
    }
    case 'take.updated': {
      const it = state.iterations[op.iterationId];
      const take = it?.takes.find((t) => t.id === op.takeId);
      if (!it || !take) break;
      take.status = op.status;
      if (op.note !== undefined) take.note = op.note;
      if (op.versionId !== undefined) take.versionId = op.versionId;
      if (it.status === 'running' && it.takes.every((t) => t.status === 'ready' || t.status === 'failed')) it.status = 'ready';
      break;
    }
    case 'iteration.noted': {
      const it = state.iterations[op.iterationId];
      if (it) {
        it.note = op.note;
        delete it.picking;
        delete it.pickingBy;
      }
      break;
    }
    case 'iteration.decided': {
      const it = state.iterations[op.iterationId];
      if (it && (it.status === 'running' || it.status === 'ready' || it.status === 'planning')) {
        it.picking = op.takeId;
        if (entry.actor.kind === 'person') it.pickingBy = entry.actor.id;
        delete it.note;
      }
      break;
    }
    case 'iteration.ended': {
      const it = state.iterations[op.iterationId];
      if (!it) break;
      it.status = op.outcome;
      it.endedAt = entry.at;
      delete it.picking;
      delete it.pickingBy;
      if (op.takeId !== undefined) it.picked = op.takeId;
      if (op.versionId !== undefined) it.versionId = op.versionId;
      if (op.note !== undefined) it.note = op.note;
      break;
    }
    case 'agent.wakeAsked': {
      if (!state.lanes[op.laneId]) break;
      const wake = (state.wakes[op.laneId] ??= {});
      wake.askedAt = entry.at;
      if (entry.actor.kind === 'person') wake.askedBy = entry.actor.id;
      delete wake.note;
      break;
    }
    case 'agent.awake': {
      if (!state.lanes[op.laneId]) break;
      const wake = (state.wakes[op.laneId] ??= {});
      wake.until = op.until;
      wake.at = entry.at;
      if (op.note !== undefined) wake.note = op.note;
      else delete wake.note;
      break;
    }
    case 'lane.chatShared':
      if (state.lanes[op.laneId]) state.chatShared[op.laneId] = op.shared;
      break;
    case 'device.offered': {
      // A person offers only their own browser, and an id keeps the key it was first offered with.
      if (entry.actor.kind !== 'person' || entry.actor.id !== op.personId || state.devices?.[op.deviceId]) break;
      (state.devices ??= {})[op.deviceId] = { id: op.deviceId, personId: op.personId, name: op.name, publicKey: op.publicKey, at: entry.at, ...(entry.actor.name ? { personName: entry.actor.name.slice(0, 80) } : {}) };
      break;
    }
    case 'device.trusted': {
      const device = state.devices?.[op.deviceId];
      const host = entryHost(entry);
      if (!device || host === undefined || entry.actor.kind === 'person') break;
      const by = (device.trustedBy ?? []).filter((h) => h !== host);
      device.trustedBy = op.trusted ? [...by, host] : by;
      break;
    }
    case 'run.waiting': {
      if (entry.actor.kind === 'person') break;
      (state.runs ??= {})[op.laneId] = {
        laneId: op.laneId, versionId: op.versionId, by: op.by, ...(op.others?.length ? { others: op.others.slice(0, 20) } : {}), ...(op.firstBuild ? { firstBuild: true as const } : {}), ...(op.mine ? { mine: true as const } : {}), ...(op.since !== undefined ? { since: op.since } : {}),
        ...(op.also?.length ? { also: op.also.slice(0, 50) } : {}), ...(op.unread ? { unread: op.unread.slice(0, 300) } : {}), ...(op.working ? { working: true as const } : {}), ...(op.closes ? { closes: true as const } : {}), ...(op.again ? { again: true as const } : {}), at: entry.at,
        ...(op.guarded ? { guarded: true as const } : {}), ...(op.tree ? { tree: op.tree } : {}), ...(op.changed?.length ? { changed: op.changed.slice(0, 30).map((p) => p.slice(0, 300)) } : {}), ...(op.changedMore ? { changedMore: op.changedMore } : {}), ...(op.changes?.length ? { changes: op.changes.slice(0, 500).map((c) => ({ path: c.path.slice(0, 300), how: c.how })) } : {}), ...(op.changeCount ? { changeCount: op.changeCount } : {}), ...(op.wide ? { wide: true as const } : {}), ...(op.ownServer ? { ownServer: true as const } : {}),
        ...(op.declined ? { declinedAt: entry.at, declinedBy: op.declined } : {}),
      };
      break;
    }
    case 'run.allowed': {
      const run = state.runs?.[op.laneId];
      const lane = state.lanes[op.laneId] ?? state.lanes[laneOfTake(state, op.laneId) ?? ''];
      if (!run || run.versionId !== op.versionId || entry.actor.kind !== 'person') break;
      // From the Mac's owner alone; through the room, signed by a browser that Mac trusts. What a Mac copies down it
      // checked itself, with what it knows of who owns it.
      if ((entry.room === undefined && !ownsLane(lane, entry.actor.id)) || (needsSignature(entry, lane?.host) && !signedByTrusted(state, op.signed, entry.actor.id, lane?.host))) break;
      // For the card it was given on, as it was then: not one asked since, nor one said no to since it was given.
      if (op.card !== undefined && (op.card !== run.at || op.after !== run.declinedAt)) break;
      // The first build alone: the change's own question stays as it was.
      if (op.firstBuild && run.firstBuild && run.by.id !== 'new-checkout') {
        if (run.allowedAt !== undefined) break;
        delete run.firstBuild;
        run.firstAllowedAt = entry.at;
        break;
      }
      // While a chat still works on the change, nothing of it builds: a yes, Build it after all or Back to normal would be
      // for files it is still changing. The card is asked again once it stops; only the first build alone and a no meanwhile.
      if (run.working) break;
      // An open card; or one said no to, which the owner may still build after all or take back to normal.
      if (op.back ? !runDeclined(run) && !(run.guarded && runOpen(run)) : !runOpen(run) && !runDeclined(run)) break;
      if (op.back) run.back = true;
      run.allowedAt = entry.at;
      run.allowedBy = entry.actor.id;
      break;
    }
    case 'run.queued': {
      // The Mac's own word, for its own yes: never a person's.
      const run = state.runs?.[op.laneId];
      if (entry.actor.kind !== 'system' || !run || run.versionId !== op.versionId || run.allowedAt === undefined) break;
      run.queuedTurn = op.turnId;
      break;
    }
    case 'run.declined': {
      const run = state.runs?.[op.laneId];
      // A lane's change only: a take nobody wants is left unpicked.
      const lane = state.lanes[op.laneId];
      if (!runOpen(run) || run.versionId !== op.versionId || entry.actor.kind !== 'person') break;
      if ((entry.room === undefined && !ownsLane(lane, entry.actor.id)) || (needsSignature(entry, lane?.host) && !signedByTrusted(state, op.signed, entry.actor.id, lane?.host))) break;
      if (op.card !== undefined && op.card !== run.at) break;
      run.declinedAt = entry.at;
      run.declinedBy = entry.actor.id;
      break;
    }
    case 'run.closed': {
      // The Mac's own word: never a person's.
      if (entry.actor.kind !== 'system' || !state.runs?.[op.laneId]) break;
      delete state.runs[op.laneId];
      break;
    }
    default:
      op satisfies never;
  }
  return state;
}

export function replay(entries: Iterable<LogEntry>, into: CanvasState = emptyState()): CanvasState {
  for (const entry of entries) apply(into, entry);
  return into;
}

/** The newest frame of every subject in a lane. */
export function currentFrames(state: CanvasState, laneId: Id): Frame[] {
  return Object.values(state.current[laneId] ?? {}).map((id) => state.frames[id]).filter((f): f is Frame => f !== undefined);
}

/** The lane a take belongs to, when `id` is a take's. A lane's id is never a take's, whatever an old log says. */
export function laneOfTake(state: CanvasState, id: Id): Id | undefined {
  if (Object.hasOwn(state.lanes, id)) return undefined;
  return state.iterations[state.takeOf[id] ?? '']?.laneId;
}

/**
 * Whether any record of any kind holds this id: every id on a canvas is in one namespace, so an id never names two
 * things (a take that is also a lane, a thread that is also a comment).
 */
export function idHeld(state: CanvasState, id: Id, listsToo = true): boolean {
  const has = (record: object | undefined) => record !== undefined && Object.hasOwn(record, id);
  return has(state.lanes) || has(state.takeOf) || (listsToo && has(state.laneVersions)) || has(state.iterations) || has(state.threads) || has(state.comments) || has(state.strokes)
    || has(state.media) || has(state.versions) || has(state.frames) || has(state.turns) || has(state.approvals) || has(state.devices) || has(state.sessions);
}

/** A take and its iteration, when `id` is a take's. */
export function takeById(state: CanvasState, id: Id): { iteration: Iteration; take: Take } | undefined {
  const iteration = state.iterations[state.takeOf[id] ?? ''];
  const take = iteration?.takes.find((t) => t.id === id);
  return iteration && take ? { iteration, take } : undefined;
}

/** A thread's comments, oldest first. */
export function commentsOf(state: CanvasState, threadId: Id): Comment[] {
  return (state.threadComments[threadId] ?? []).map((id) => state.comments[id]).filter((c): c is Comment => c !== undefined);
}
