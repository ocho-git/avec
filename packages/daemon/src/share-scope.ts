import { own, laneOfTake, type CanvasState, type Op, framesOf } from '@avec/protocol';

/**
 * The lanes an op is about, a take as the lane it belongs to: what decides which canvas it belongs to, going up and
 * coming down. `undefined` in the list for something the log does not know (a thread or mark it has not seen).
 * `none`: an op about no lane (a grant, a browser, a member).
 */
export function lanesOfOp(op: Op, state: CanvasState, removed: Map<string, string>): (string | undefined)[] | 'none' {
  const lane = (id: string | undefined) => (id === undefined ? undefined : laneOfTake(state, id) ?? id);
  if ('laneId' in op) return [lane(op.laneId)];
  if ('threadId' in op) return [lane(own(state.threads, op.threadId)?.anchor.laneId)];
  if ('commentId' in op) return [lane(own(state.threads, state.comments[op.commentId]?.threadId ?? '')?.anchor.laneId)];
  if ('iterationId' in op) return [lane(state.iterations[op.iterationId]?.laneId)];
  switch (op.type) {
    case 'lane.registered': return [op.lane.id];
    case 'version.created': return [lane(op.version.laneId)];
    case 'frame.captured': return [lane(op.frame.laneId)];
    case 'frames.captured': { const frames = framesOf(op); return frames.length ? frames.map((f) => lane(f.laneId)) : [undefined]; }
    case 'thread.opened': return [lane(op.thread.anchor.laneId)];
    case 'comment.added': return [lane(own(state.threads, op.comment.threadId)?.anchor.laneId)];
    case 'iteration.asked': return [lane(op.iteration.laneId)];
    case 'stroke.added': return [lane(op.stroke.anchor.laneId)];
    case 'media.added': return [lane(op.media.laneId)];
    case 'stroke.removed': return [lane(removed.get(op.strokeId))];
    case 'media.removed': return [lane(removed.get(op.mediaId))];
    case 'approval.answered': return [lane(state.approvals[op.requestId]?.laneId)];
    case 'grant.changed':
    case 'member.removed':
    case 'device.offered':
    case 'device.trusted':
      return 'none';
    default: op satisfies never; return [undefined];
  }
}

/**
 * Fail closed: only operations belonging to this project may leave its Mac. `offeredHere`: whether a browser was
 * offered on this project's canvas, so what this Mac says about a browser goes only to the room that showed it.
 */
export function projectOp(op: Op, laneId: string | ((id: string) => boolean), state: CanvasState, removed: Map<string, string>, host?: string, offeredHere?: (deviceId: string) => boolean): boolean {
  const lanes = lanesOfOp(op, state, removed);
  // One lane, or the lanes a share carries (its project and that project's worktree lanes, share.ts `includes`).
  const ours = (id: string | undefined) => id !== undefined && (typeof laneId === 'string' ? id === laneId : laneId(id));
  if (lanes !== 'none') return lanes.length > 0 && lanes.every(ours);
  switch (op.type) {
    case 'grant.changed': return op.host === host;
    case 'member.removed': return false; // The room's alone: a Mac never sends it up.
    case 'device.offered': return false; // A browser's, on the shared canvas.
    case 'device.trusted': return offeredHere ? offeredHere(op.deviceId) : true; // This Mac's own word about a browser.
    default: return false;
  }
}
