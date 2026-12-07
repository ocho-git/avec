// The records an op names, by kind and id: what the room gate checks an entry from one canvas's room against, so a
// room may make only ids nobody holds yet and touch only records of its own canvas (devices.ts `#foreign`). The table
// of every op type is in test/record-ids.test.ts.
import { framesOf, type CanvasState, type Id, type Op } from '@avec/protocol';

export type RecordKind = 'lane' | 'take' | 'version' | 'frame' | 'thread' | 'comment' | 'stroke' | 'media' | 'turn' | 'session' | 'approval' | 'iteration' | 'device';

export interface RecordRef {
  kind: RecordKind;
  id: Id;
  /** The op makes this record: the lane it is on, kept with where it came from. */
  creates?: true;
  /** The lane the record is on, by the op's own word: it must be the lane the record is on here. */
  lane?: Id;
}

/** What creating a record that is there already does: overwrite it (refused always), keep the first, or say it again. */
export const OVERWRITES: ReadonlySet<RecordKind> = new Set(['thread', 'comment', 'stroke', 'media']);

/** Every record `op` names. `state` is the log before it: a new comment's lane is its thread's. */
export function recordsOf(op: Op, state: CanvasState): RecordRef[] {
  const ref = (kind: RecordKind, id: Id | undefined | null, more: Partial<RecordRef> = {}): RecordRef[] => (typeof id === 'string' ? [{ kind, id, ...more }] : []);
  const threadLane = (threadId: Id) => state.threads[threadId]?.anchor.laneId;
  const replyRefs = (reply: { commentIds?: Id[]; turnId?: Id; versionId?: Id } | undefined): RecordRef[] => [...(reply?.commentIds ?? []).flatMap((id) => ref('comment', id)), ...ref('turn', reply?.turnId), ...ref('version', reply?.versionId)];
  switch (op.type) {
    case 'work.updated': return op.commentIds.flatMap((id) => ref('comment', id));
    case 'capture.updated': return ref('version', op.versionId, { lane: op.laneId });
    case 'lane.registered': return ref('lane', op.lane.id, { creates: true, lane: op.lane.id });
    case 'turn.started': return [...ref('turn', op.turnId, { creates: true, lane: op.laneId }), ...ref('session', op.sessionId, { creates: true, lane: op.laneId })];
    case 'file.changed':
    case 'agent.message': return ref('session', op.sessionId, { lane: op.laneId });
    case 'approval.needed': return [...ref('session', op.sessionId, { lane: op.laneId }), ...ref('approval', op.requestId, { creates: true, lane: op.laneId })];
    case 'approval.answered': return ref('approval', op.requestId);
    case 'turn.ended': return [...ref('session', op.sessionId, { lane: op.laneId }), ...ref('version', op.versionId, { lane: op.laneId })];
    case 'version.created': return ref('version', op.version.id, { creates: true, lane: op.version.laneId });
    case 'version.measured': return ref('version', op.versionId, { lane: op.laneId });
    case 'map.updated': return ref('version', op.versionId, { lane: op.laneId });
    case 'frame.captured':
    case 'frames.captured':
      return framesOf(op).flatMap((f) => [...ref('frame', f.id, { creates: true, lane: f.laneId }), ...ref('version', f.versionId, { lane: f.laneId }), ...ref('frame', f.change?.fromFrameId)]);
    // The base still is another checkout's of the same repository: named, not claimed for this lane.
    case 'frame.compared': return [...ref('frame', op.frameId, { lane: op.laneId }), ...ref('frame', op.baseFrameId)];
    case 'lane.seen': return [];
    case 'build.published': return ref('version', op.versionId, { lane: op.laneId });
    case 'thread.opened': {
      const lane = op.thread.anchor.laneId;
      // What the thread points at and carries: drawings, a still, a version on its own lane; the thread it was asked
      // instead of (another checkout of the same repository); and what an agent's reply names.
      return [...ref('thread', op.thread.id, { creates: true, lane }), ...ref('comment', op.comment.id, { creates: true, lane }), ...(op.comment.threadId !== op.thread.id ? ref('thread', op.comment.threadId) : []),
        ...(op.thread.strokes ?? []).flatMap((id) => ref('stroke', id, { lane })), ...ref('thread', op.thread.askedFrom), ...ref('version', op.thread.versionId, { lane }),
        ...ref('version', op.thread.anchor.web?.versionId, { lane }), ...ref('frame', op.thread.anchor.web?.referenceFrameId, { lane }), ...replyRefs(op.comment.reply)];
    }
    case 'comment.added': { const lane = threadLane(op.comment.threadId); return [...ref('thread', op.comment.threadId), ...ref('comment', op.comment.id, { creates: true, ...(lane ? { lane } : {}) }), ...replyRefs(op.comment.reply)]; }
    case 'comment.delivered': { const lane = threadLane(state.comments[op.commentId]?.threadId ?? ''); return [...ref('comment', op.commentId), ...ref('session', op.sessionId, lane ? { lane } : {})]; }
    case 'thread.resolved':
    case 'thread.reopened':
    case 'thread.released':
    case 'thread.seen': return ref('thread', op.threadId);
    case 'grant.changed':
    case 'member.removed': return [];
    case 'delivery.held': return op.commentIds.flatMap((id) => ref('comment', id));
    case 'comment.answered': return ref('comment', op.commentId);
    case 'stroke.added': return ref('stroke', op.stroke.id, { creates: true, lane: op.stroke.anchor.laneId });
    case 'stroke.removed': return ref('stroke', op.strokeId);
    case 'media.added': return ref('media', op.media.id, { creates: true, lane: op.media.laneId });
    case 'media.removed': return ref('media', op.mediaId);
    case 'iteration.asked': return ref('iteration', op.iteration.id, { creates: true, lane: op.iteration.laneId });
    case 'iteration.planned': {
      const lane = state.iterations[op.iterationId]?.laneId;
      return [...ref('iteration', op.iterationId), ...ref('version', op.fromVersionId), ...op.takes.flatMap((t) => ref('take', t.id, { creates: true, ...(lane ? { lane } : {}) }))];
    }
    case 'take.updated': return [...ref('iteration', op.iterationId), ...ref('take', op.takeId), ...ref('version', op.versionId, { lane: op.takeId })];
    case 'iteration.noted': return ref('iteration', op.iterationId);
    case 'iteration.decided': return [...ref('iteration', op.iterationId), ...ref('take', op.takeId)];
    case 'iteration.ended': return [...ref('iteration', op.iterationId), ...ref('take', op.takeId), ...ref('version', op.versionId)];
    case 'agent.wakeAsked':
    case 'agent.awake':
    case 'lane.chatShared':
    case 'run.closed': return [];
    case 'device.offered': return ref('device', op.deviceId, { creates: true });
    case 'device.trusted': return ref('device', op.deviceId);
    case 'run.waiting': return [...ref('version', op.versionId, { lane: op.laneId }), ...(op.also ?? []).flatMap((a) => ref('version', a.versionId, { lane: a.laneId }))];
    case 'run.allowed':
    case 'run.declined': return ref('version', op.versionId, { lane: op.laneId });
    case 'run.queued': return [...ref('version', op.versionId, { lane: op.laneId }), ...ref('turn', op.turnId, { lane: op.laneId })];
    default: op satisfies never; return [];
  }
}
