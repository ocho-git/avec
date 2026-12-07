import { own, laneOfTake, type CanvasState, type Op, framesOf } from '@avec/protocol';

/** Fail closed: only operations belonging to this project may leave its Mac. */
export function projectOp(op: Op, laneId: string, state: CanvasState, removed: Map<string, string>, host?: string): boolean {
  const mine = (id: string | undefined) => id === laneId || (id !== undefined && laneOfTake(state, id) === laneId);
  if ('laneId' in op) return mine(op.laneId);
  if ('threadId' in op) return mine(own(state.threads, op.threadId)?.anchor.laneId);
  if ('commentId' in op) return mine(own(state.threads, state.comments[op.commentId]?.threadId ?? '')?.anchor.laneId);
  if ('iterationId' in op) return mine(state.iterations[op.iterationId]?.laneId);
  switch (op.type) {
    case 'lane.registered': return mine(op.lane.id);
    case 'version.created': return mine(op.version.laneId);
    case 'frame.captured': return mine(op.frame.laneId);
    case 'frames.captured': { const frames = framesOf(op); return frames.length > 0 && frames.every((f) => mine(f.laneId)); }
    case 'thread.opened': return mine(op.thread.anchor.laneId);
    case 'comment.added': return mine(own(state.threads, op.comment.threadId)?.anchor.laneId);
    case 'iteration.asked': return mine(op.iteration.laneId);
    case 'stroke.added': return mine(op.stroke.anchor.laneId);
    case 'media.added': return mine(op.media.laneId);
    case 'stroke.removed': return mine(removed.get(op.strokeId));
    case 'media.removed': return mine(removed.get(op.mediaId));
    case 'approval.answered': return mine(state.approvals[op.requestId]?.laneId);
    case 'grant.changed': return op.host === host;
    case 'member.removed': return false; // The room's alone: a Mac never sends it up.
    case 'device.offered': return false; // A browser's, on the shared canvas.
    case 'device.trusted': return true; // This Mac's own word about a browser.
    default: op satisfies never; return false;
  }
}
