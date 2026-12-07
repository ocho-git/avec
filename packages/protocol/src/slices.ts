// Which part of a canvas's state an op changes, so a page redraws only what depends on it. One list beside
// `apply`, kept in step with it by a test that applies every op and compares.
import type { Op } from './ops.ts';

export type Slice =
  | 'lanes' | 'versions' | 'frames' | 'maps' | 'threads' | 'strokes' | 'media' | 'turns' | 'activity'
  | 'approvals' | 'grants' | 'answers' | 'seen' | 'delivery' | 'progress' | 'builds' | 'iterations' | 'wakes'
  | 'devices' | 'runs';

export const SLICES: readonly Slice[] = ['lanes', 'versions', 'frames', 'maps', 'threads', 'strokes', 'media', 'turns', 'activity', 'approvals', 'grants', 'answers', 'seen', 'delivery', 'progress', 'builds', 'iterations', 'wakes', 'devices', 'runs'];

/** The parts of the state an op may change. */
export function touches(op: Op): readonly Slice[] {
  switch (op.type) {
    case 'work.updated': case 'capture.updated': return ['progress'];
    case 'lane.registered': return ['lanes', 'versions', 'frames'];
    case 'lane.seen': return ['lanes'];
    case 'turn.started': return ['turns'];
    case 'file.changed': return ['turns'];
    case 'agent.message': return ['activity'];
    case 'approval.needed': case 'approval.answered': return ['approvals'];
    case 'turn.ended': return ['turns', 'activity'];
    case 'version.created': case 'version.measured': return ['versions'];
    case 'map.updated': return ['maps'];
    case 'frame.captured': case 'frames.captured': case 'frame.compared': return ['frames'];
    case 'build.published': return ['builds'];
    case 'thread.opened': case 'comment.added': case 'thread.resolved': case 'thread.reopened': case 'thread.released': return ['threads'];
    case 'comment.delivered': return ['delivery'];
    case 'grant.changed': return ['grants'];
    case 'member.removed': return ['grants'];
    case 'delivery.held': return ['delivery'];
    case 'comment.answered': return ['answers'];
    case 'thread.seen': return ['seen'];
    case 'stroke.added': case 'stroke.removed': return ['strokes'];
    case 'media.added': case 'media.removed': return ['media'];
    case 'iteration.asked': case 'iteration.noted': case 'iteration.decided': case 'iteration.ended': case 'take.updated': return ['iterations'];
    case 'iteration.planned': return ['iterations', 'versions', 'frames'];
    case 'agent.wakeAsked': case 'agent.awake': case 'lane.chatShared': return ['wakes'];
    case 'device.offered': case 'device.trusted': return ['devices'];
    case 'run.waiting': case 'run.allowed': case 'run.declined': case 'run.queued': case 'run.closed': return ['runs'];
    default:
      op satisfies never;
      return SLICES;
  }
}

/** Which state fields belong to each slice. The test checks that an op changes no field outside its slices. */
export const SLICE_FIELDS: Record<Slice, readonly string[]> = {
  lanes: ['lanes', 'seenAt'], versions: ['versions', 'laneVersions', 'workedOn'], frames: ['frames', 'current', 'compared'], maps: ['maps'],
  threads: ['threads', 'comments', 'threadComments'], strokes: ['strokes'], media: ['media'], turns: ['turns', 'running', 'sessions'],
  activity: ['activity'], approvals: ['approvals'], grants: ['grants', 'removed'], answers: ['answers'], seen: ['seen'],
  delivery: ['delivered', 'deliveredByAgent', 'held'], progress: ['work', 'captures'], builds: ['builds'],
  iterations: ['iterations', 'takeOf'], wakes: ['wakes', 'chatShared'], devices: ['devices'], runs: ['runs'],
};
