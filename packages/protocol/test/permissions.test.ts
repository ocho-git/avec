import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admit, apply, emptyState, fromHost, levelOn, mayReachAgent, maySeeChat, parseClientMessage, parseServerMessage, pingsFor, isSeen, type Actor, type CanvasState, type Lane, type LogEntry, type Op } from '../src/index.ts';

type Person = Actor & { kind: 'person' };
const jip: Person = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Person = { kind: 'person', id: 'p_anna', name: 'Anna' };
const bo: Person = { kind: 'person', id: 'p_bo', name: 'Bo' };

/** A room with Jip's lane on Jip's Mac, as the room holds it. */
function room() {
  const state = emptyState();
  let at = 1000;
  const add = (actor: Actor, op: Op) => apply(state, { seq: state.seq + 1, at: ++at, actor, op });
  const lane: Lane = { id: 'lane_zw', title: 'zwaailicht', platform: 'ios', repoRoot: 'zwaailicht', branch: 'main', owner: 'p_jip', host: 'host_mac', createdAt: 0 };
  add({ kind: 'system' }, { type: 'lane.registered', lane });
  /** As the room does it: admitted for who is signed in, then appended. */
  const propose = (who: Person, op: Op): string | undefined => {
    const admitted = admit(op, state, who, () => false, ++at);
    if (typeof admitted === 'string') return admitted;
    add(who, admitted);
    return undefined;
  };
  const say = (who: Person, id: string, text: string) => {
    const refused = propose(who, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: 'lane_zw', screenId: 'Menu' }, status: 'open', createdAt: 0 }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: who, text, mentions: [], createdAt: 0 } });
    assert.equal(refused, undefined);
    return state.comments[`c_${id}`]!;
  };
  return { state, propose, say, lane };
}

test('full-page notes retain a separate layout and presence can follow it', () => {
  const { state, propose } = room();
  assert.equal(propose(jip, { type: 'thread.opened', thread: { id: 'th_fullpage1', anchor: { laneId: 'lane_zw', place: { view: 'full', x: 200, y: 6000 } }, status: 'open', createdAt: 0 }, comment: { id: 'c_fullpage1', threadId: 'th_fullpage1', author: jip, text: 'A note beside the full page', mentions: [], createdAt: 0 } }), undefined);
  assert.equal(state.threads.th_fullpage1!.anchor.place!.view, 'full');
  const presence = { cursor: { view: 'full', x: 200, y: 6000 }, viewport: { view: 'full', x: 0, y: 0, zoom: 0.005 } };
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'presence', presence })), { t: 'presence', presence });
});

test('the owner may prompt; others wait for the owner, until granted or answered', () => {
  const { state, propose, say } = room();
  assert.equal(mayReachAgent(state, say(jip, 'jipp001', '@claude tidy this')), 'yes');
  const asked = say(anna, 'anna001', '@claude make it pink');
  assert.equal(mayReachAgent(state, asked), 'waiting');
  assert.equal(levelOn(state, state.lanes['lane_zw'], 'p_anna'), 1);

  // Anna cannot approve her own request, nor can Bo; Jip can.
  assert.match(propose(anna, { type: 'comment.answered', commentId: asked.id, answer: 'approved' })!, /Only the owner/);
  assert.match(propose(bo, { type: 'comment.answered', commentId: asked.id, answer: 'approved' })!, /Only the owner/);
  assert.equal(mayReachAgent(state, asked), 'waiting');
  assert.equal(propose(jip, { type: 'comment.answered', commentId: asked.id, answer: 'approved' }), undefined);
  assert.equal(mayReachAgent(state, asked), 'yes');

  const again = say(anna, 'anna002', '@claude and bigger');
  assert.equal(mayReachAgent(state, again), 'waiting', 'one approval is for one comment');
  assert.equal(propose(jip, { type: 'comment.answered', commentId: again.id, answer: 'rejected' }), undefined);
  assert.equal(mayReachAgent(state, again), 'rejected');

  // Granted level 2, Anna's comments go straight through. Bo's still wait.
  assert.match(propose(anna, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 })!, /Only the owner/, 'nobody grants themselves');
  assert.equal(propose(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 }), undefined);
  assert.equal(mayReachAgent(state, say(anna, 'anna003', '@claude thanks')), 'yes');
  assert.equal(mayReachAgent(state, say(bo, 'bobo001', '@claude me too')), 'waiting');
  assert.match(propose(jip, { type: 'grant.changed', host: 'host_other', person: 'p_anna', level: 2 })!, /Only the owner/, 'not on a Mac that is not his');
  assert.match(propose(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 4 as 3 })!, /1, 2 or 3/, 'approving tool use is never granted');

  // Taken away again.
  assert.equal(propose(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 1 }), undefined);
  assert.equal(mayReachAgent(state, say(anna, 'anna004', '@claude one more')), 'waiting');
});

test('an answer that did not come from the owner counts for nothing, even if it is in the log', () => {
  const { state, say } = room();
  const asked = say(anna, 'anna001', '@claude make it pink');
  // Put straight into the log, past the check: the second lock still holds.
  apply(state, { seq: state.seq + 1, at: 9000, actor: anna, op: { type: 'comment.answered', commentId: asked.id, answer: 'approved' } });
  assert.equal(mayReachAgent(state, asked), 'waiting');
});

test('on the Mac itself: its owner goes by two names, and its own lanes carry no host', () => {
  // The Mac's own log: the lane as it was born there, the owner's comments from the shared canvas copied down.
  const state: CanvasState = emptyState();
  let at = 1000;
  const add = (actor: Actor, op: Op, room?: number): LogEntry => { const e = { seq: state.seq + 1, at: ++at, actor, op, ...(room ? { room } : {}) }; apply(state, e); return e; };
  const local: Person = { kind: 'person', id: 'p_local', name: 'jip' };
  add({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'lane_zw', title: 'zwaailicht', platform: 'ios', repoRoot: '/Users/jip/zw', branch: 'main', owner: 'p_local', createdAt: 0 } });
  const comment = (who: Person, id: string): Op => ({ type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: 'lane_zw' }, status: 'open', createdAt: at }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: who, text: '@claude hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: at } });
  add(local, comment(local, 'local01'));
  add(jip, comment(jip, 'jipp001'), 7);
  add(anna, comment(anna, 'anna001'), 8);
  const here = { host: 'host_mac', owners: new Set(['p_local', 'p_jip']) };
  assert.equal(mayReachAgent(state, state.comments['c_local01']!, here), 'yes', 'written on the Mac\'s own page');
  assert.equal(mayReachAgent(state, state.comments['c_jipp001']!, here), 'yes', 'written by the owner on the shared canvas');
  assert.equal(mayReachAgent(state, state.comments['c_anna001']!, here), 'waiting');
  assert.equal(mayReachAgent(state, state.comments['c_jipp001']!), 'waiting', 'a Mac that does not know who owns it lets nobody else through');

  // The owner answers and grants on the Mac's own page; the daemon admits it knowing which Mac this is.
  assert.equal(typeof admit({ type: 'comment.answered', commentId: 'c_anna001', answer: 'approved' }, state, local, () => false, ++at, here), 'object');
  assert.equal(typeof admit({ type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 }, state, local, () => false, ++at, here), 'object');
  assert.equal(typeof admit({ type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 }, state, local, () => false, ++at), 'string', 'not without knowing which Mac this is');
  add(local, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 });
  assert.equal(mayReachAgent(state, state.comments['c_anna001']!, here), 'yes');
});

test('a Mac forwards its owner\'s grants and answers for itself only', () => {
  const { state, say } = room();
  const asked = say(anna, 'anna001', '@claude make it pink');
  const entry = (op: Op): LogEntry => ({ seq: 5, at: 5000, actor: { kind: 'person', id: 'p_local', name: 'jip' }, op });
  assert.equal(typeof fromHost(entry({ type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 }), state, 'host_mac', jip), 'object');
  assert.equal(typeof fromHost(entry({ type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 }), state, 'host_annas', anna), 'string', 'another Mac cannot grant on this one');
  assert.equal(typeof fromHost(entry({ type: 'comment.answered', commentId: asked.id, answer: 'approved' }), state, 'host_annas', anna), 'string', 'nor answer for it');
  const answered = fromHost(entry({ type: 'comment.answered', commentId: asked.id, answer: 'approved' }), state, 'host_mac', jip);
  assert.ok(typeof answered === 'object');
  assert.deepEqual(answered.actor, jip, 'and it is written as the Mac\'s owner');
});

test('waking an agent: only people who may start processes on its Mac; only that Mac says how it went', () => {
  const { state, propose } = room();
  const wake: Op = { type: 'agent.wakeAsked', laneId: 'lane_zw' };
  assert.match(propose(anna, wake) ?? '', /start processes/, 'level 1');
  propose(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 });
  assert.match(propose(anna, wake) ?? '', /start processes/, 'level 2 may prompt, not wake');
  propose(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 3 });
  assert.equal(propose(anna, wake), undefined, 'level 3');
  assert.equal(state.wakes.lane_zw?.askedBy, 'p_anna');
  assert.equal(propose(jip, wake), undefined, 'the owner');
  assert.match(propose(jip, { type: 'agent.wakeAsked', laneId: 'lane_nope' }) ?? '', /no such lane/);
  // A person cannot say the agent is awake; its Mac can, for its own lanes only.
  assert.match(propose(jip, { type: 'agent.awake', laneId: 'lane_zw', until: 5 }) ?? '', /cannot send/);
  const awake: LogEntry = { seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'agent.awake', laneId: 'lane_zw', until: 5 } };
  assert.equal(typeof fromHost(awake, state, 'host_mac', jip), 'object');
  assert.match(fromHost(awake, state, 'host_other', bo) as string, /Not a lane of this Mac/);
});

test('the conversation: its owner always; others only once shared, and only if they may prompt', () => {
  const { state, propose, lane } = room();
  assert.equal(maySeeChat(state, lane, 'p_jip'), true);
  assert.equal(maySeeChat(state, lane, 'p_anna'), false);
  assert.match(propose(anna, { type: 'lane.chatShared', laneId: 'lane_zw', shared: true }) ?? '', /Only the owner/);
  assert.equal(propose(jip, { type: 'lane.chatShared', laneId: 'lane_zw', shared: true }), undefined);
  assert.equal(maySeeChat(state, lane, 'p_anna'), false, 'shared, but level 1');
  propose(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 });
  assert.equal(maySeeChat(state, lane, 'p_anna'), true);
  propose(jip, { type: 'lane.chatShared', laneId: 'lane_zw', shared: false });
  assert.equal(maySeeChat(state, lane, 'p_anna'), false, 'unshared again');
});

test('chat messages on the wire are checked', () => {
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'chat', laneId: null })), { t: 'chat', laneId: null });
  const item = { id: 'a:0', at: 1, kind: 'agent', text: 'hi' };
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'chatItems', laneId: 'l', items: [item], to: 'c1' })), { t: 'chatItems', laneId: 'l', items: [item], to: 'c1' });
  assert.equal(parseClientMessage(JSON.stringify({ t: 'chatItems', laneId: 'l', items: [{ ...item, kind: 'html' }] })), null);
  assert.deepEqual(parseServerMessage(JSON.stringify({ t: 'chat', laneId: 'l', items: [], closed: 'no' })), { t: 'chat', laneId: 'l', items: [], closed: 'no' });
  assert.deepEqual(parseServerMessage(JSON.stringify({ t: 'chatWatch', lanes: ['l'] })), { t: 'chatWatch', lanes: ['l'] });
});

test('approvals: only the owner answers; it is a ping for them until answered', () => {
  const { state, propose } = room();
  apply(state, { seq: state.seq + 1, at: 5000, actor: { kind: 'system' }, op: { type: 'approval.needed', laneId: 'lane_zw', sessionId: 's', requestId: 'ap_123456', tool: 'Bash', summary: 'make test' } });
  propose(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 3 });
  assert.match(propose(anna, { type: 'approval.answered', requestId: 'ap_123456', answer: 'allow' }) ?? '', /Only the owner/, 'not even at level 3');
  assert.match(propose(jip, { type: 'approval.answered', requestId: 'ap_123456', answer: 'expired' }) ?? '', /allow or deny/, 'a person cannot say it expired');
  const ping = pingsFor(state, { id: 'p_jip', name: 'Jip' }).find((p) => p.kind === 'approval');
  assert.equal(ping?.text, 'make test');
  assert.equal(isSeen(state, 'p_jip', ping!), false);
  assert.equal(pingsFor(state, { id: 'p_anna', name: 'Anna' }).some((p) => p.kind === 'approval'), false, 'only the owner is asked');
  assert.equal(propose(jip, { type: 'approval.answered', requestId: 'ap_123456', answer: 'deny' }), undefined);
  assert.equal(state.approvals.ap_123456?.answer, 'deny');
  assert.match(propose(jip, { type: 'approval.answered', requestId: 'ap_123456', answer: 'allow' }) ?? '', /already answered/);
  assert.equal(pingsFor(state, { id: 'p_jip', name: 'Jip' }).some((p) => p.kind === 'approval'), false, 'answered: no longer a ping');
});
