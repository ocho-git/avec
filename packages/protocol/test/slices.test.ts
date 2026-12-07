// Every op kind changes only the parts of the state `touches` names for it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLICE_FIELDS, apply, emptyState, touches, type Actor, type CanvasState, type LogEntry, type Op } from '../src/index.ts';

const owner: Actor = { kind: 'person', id: 'p_owner', name: 'Owner' };
const agent: Actor = { kind: 'agent', agent: 'claude', laneId: 'lane_aaaaaaaa', sessionId: 's1' };
const sys: Actor = { kind: 'system' };
const lane = { id: 'lane_aaaaaaaa', title: 'A', platform: 'ios' as const, repoRoot: 'a', branch: 'main', owner: 'p_owner', createdAt: 1 };
const frame = { id: 'f_aaaaaaaa', laneId: 'lane_aaaaaaaa', versionId: 'v_aaaaaaaa', subject: { screenId: 'Home' }, source: 'preview' as const, title: 'H', image: { hash: 'a'.repeat(32), width: 1, height: 1, scale: 1 }, regions: [], capturedAt: 1 };
const comment = { id: 'c_aaaaaaaa', threadId: 'th_aaaaaaaa', author: owner, text: 'hi', mentions: [], createdAt: 1 };

/** One of every op kind, in an order where each finds what it needs, with who would write it. */
const every: Record<Op['type'], [Actor, Op]> = {
  'lane.registered': [sys, { type: 'lane.registered', lane }],
  'version.created': [sys, { type: 'version.created', version: { id: 'v_aaaaaaaa', laneId: lane.id, n: 1, kind: 'turn', tree: 't', files: [], summary: 's', createdAt: 1 } }],
  'version.measured': [sys, { type: 'version.measured', laneId: lane.id, versionId: 'v_aaaaaaaa', base: { branch: 'main', commit: 'a'.repeat(40), ahead: 1, behind: 0, files: 2 } }],
  'map.updated': [sys, { type: 'map.updated', laneId: lane.id, map: { version: 1, app: { name: 'A' }, screens: [], transitions: [], flows: [] } }],
  'frame.captured': [sys, { type: 'frame.captured', frame }],
  'lane.seen': [sys, { type: 'lane.seen', laneId: lane.id }],
  'frame.compared': [sys, { type: 'frame.compared', laneId: frame.laneId, frameId: frame.id, baseFrameId: 'f_base', ratio: 0.2, boxes: [{ x: 1, y: 2, width: 3, height: 4 }], moved: ['order'] }],
  'frames.captured': [sys, { type: 'frames.captured', common: { ...frame, id: undefined }, frames: [{ id: 'f_bbbbbbbb' }] } as Op],
  'turn.started': [agent, { type: 'turn.started', turnId: 'turn_aaaaaaaa', laneId: lane.id, sessionId: 's1' }],
  'file.changed': [agent, { type: 'file.changed', laneId: lane.id, sessionId: 's1', path: 'a', tool: 'Edit' }],
  'agent.message': [agent, { type: 'agent.message', laneId: lane.id, sessionId: 's1', text: 'x' }],
  'approval.needed': [sys, { type: 'approval.needed', laneId: lane.id, sessionId: 's1', requestId: 'ap_aaaaaaaa', tool: 'Bash', summary: 'x' }],
  'approval.answered': [sys, { type: 'approval.answered', requestId: 'ap_aaaaaaaa', answer: 'expired' }],
  'turn.ended': [agent, { type: 'turn.ended', laneId: lane.id, sessionId: 's1', summary: 'done' }],
  'build.published': [sys, { type: 'build.published', laneId: lane.id, versionId: 'v_aaaaaaaa', bundleId: 'b', bytes: 1 }],
  'thread.opened': [owner, { type: 'thread.opened', thread: { id: 'th_aaaaaaaa', anchor: { laneId: lane.id }, status: 'open', createdAt: 1 }, comment }],
  'comment.added': [owner, { type: 'comment.added', comment: { ...comment, id: 'c_bbbbbbbb', createdAt: 2 } }],
  'comment.delivered': [agent, { type: 'comment.delivered', commentId: 'c_aaaaaaaa', sessionId: 's1' }],
  'thread.resolved': [owner, { type: 'thread.resolved', threadId: 'th_aaaaaaaa' }],
  'thread.reopened': [owner, { type: 'thread.reopened', threadId: 'th_aaaaaaaa' }],
  'thread.released': [owner, { type: 'thread.released', threadId: 'th_aaaaaaaa', released: true }],
  'grant.changed': [owner, { type: 'grant.changed', host: 'host_a', person: 'p_friend', level: 2 }],
  'member.removed': [sys, { type: 'member.removed', personId: 'p_gone' }],
  'delivery.held': [sys, { type: 'delivery.held', laneId: lane.id, agent: 'claude', commentIds: ['c_aaaaaaaa'] }],
  'comment.answered': [owner, { type: 'comment.answered', commentId: 'c_aaaaaaaa', answer: 'approved' }],
  'thread.seen': [owner, { type: 'thread.seen', threadId: 'th_aaaaaaaa' }],
  'stroke.added': [owner, { type: 'stroke.added', stroke: { id: 'st_aaaaaaaa', anchor: { laneId: lane.id }, points: [[0, 0, 0.5]], color: '#000000', width: 1, author: owner, createdAt: 1 } }],
  'stroke.removed': [owner, { type: 'stroke.removed', strokeId: 'st_aaaaaaaa' }],
  'media.added': [owner, { type: 'media.added', media: { id: 'md_aaaaaaaa', laneId: lane.id, place: { view: 'grid', x: 0, y: 0, width: 1 }, image: frame.image, author: owner, createdAt: 1 } }],
  'media.removed': [owner, { type: 'media.removed', mediaId: 'md_aaaaaaaa' }],
  'iteration.asked': [owner, { type: 'iteration.asked', iteration: { id: 'it_aaaaaaaa', laneId: lane.id, anchor: { screenId: 'Home' }, prompt: 'p', count: 2 } }],
  'iteration.planned': [sys, { type: 'iteration.planned', iterationId: 'it_aaaaaaaa', fromVersionId: 'v_aaaaaaaa', takes: [{ id: 'tk_aaaaaaaa', letter: 'A', direction: 'd' }] }],
  'take.updated': [sys, { type: 'take.updated', iterationId: 'it_aaaaaaaa', takeId: 'tk_aaaaaaaa', status: 'ready' }],
  'iteration.noted': [sys, { type: 'iteration.noted', iterationId: 'it_aaaaaaaa', note: 'n' }],
  'iteration.decided': [owner, { type: 'iteration.decided', iterationId: 'it_aaaaaaaa', takeId: null }],
  'iteration.ended': [sys, { type: 'iteration.ended', iterationId: 'it_aaaaaaaa', outcome: 'dropped' }],
  'agent.wakeAsked': [owner, { type: 'agent.wakeAsked', laneId: lane.id }],
  'agent.awake': [sys, { type: 'agent.awake', laneId: lane.id, until: 5 }],
  'lane.chatShared': [owner, { type: 'lane.chatShared', laneId: lane.id, shared: true }],
  'device.offered': [owner, { type: 'device.offered', personId: 'p_owner', deviceId: 'dv_aaaaaaaaaaaaaaaaaaaaaaaa', publicKey: { x: 'x', y: 'y' } as never, name: 'B' }],
  'device.trusted': [sys, { type: 'device.trusted', deviceId: 'dv_aaaaaaaaaaaaaaaaaaaaaaaa', trusted: true }],
  'run.waiting': [sys, { type: 'run.waiting', laneId: lane.id, versionId: 'v_aaaaaaaa', by: { id: 'p_friend', name: 'F' } }],
  'run.allowed': [owner, { type: 'run.allowed', laneId: lane.id, versionId: 'v_aaaaaaaa' }],
  'run.declined': [owner, { type: 'run.declined', laneId: lane.id, versionId: 'v_aaaaaaaa' }],
  'run.queued': [{ kind: 'system' }, { type: 'run.queued', laneId: lane.id, versionId: 'v_aaaaaaaa', turnId: 'turn_aaaaaaaa' }],
  'run.closed': [{ kind: 'system' }, { type: 'run.closed', laneId: lane.id }],
  'work.updated': [sys, { type: 'work.updated', laneId: lane.id, agent: 'claude', commentIds: [], phase: 'queued' }],
  'capture.updated': [sys, { type: 'capture.updated', laneId: lane.id, versionId: 'v_aaaaaaaa', phase: 'ready' }],
};

test('every op kind changes only the parts of the state it says it touches', () => {
  const state: CanvasState = emptyState();
  let seq = 0;
  for (const [type, [actor, op]] of Object.entries(every)) {
    const before = Object.fromEntries(Object.entries(state).map(([k, v]) => [k, JSON.stringify(v)]));
    const entry: LogEntry = { seq: ++seq, at: seq, actor, op, ...(type === 'device.trusted' ? { origin: { host: 'host_a', seq } } : {}) };
    apply(state, entry);
    const allowed = new Set(['seq', ...touches(op).flatMap((slice) => SLICE_FIELDS[slice])]);
    for (const [field, value] of Object.entries(state)) {
      if (JSON.stringify(value) !== before[field]) assert.ok(allowed.has(field), `${type} changed ${field}, which it does not say it touches`);
    }
  }
  assert.equal(Object.keys(every).length, 48);
});
