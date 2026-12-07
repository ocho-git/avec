import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, emptyState, type Actor, type Lane, type Op } from '@avec/protocol';
import { asksIn, grantsOn, heldChange, heldChangeForMe, heldLine, laneOffline, mayPrompt, newlyRaised, othersRunning, requestLine, requestState, waitingOnMe, type Viewer } from '../src/model/asks.ts';
import { threadRows } from '../src/model/inbox.ts';

type Person = Actor & { kind: 'person' };
const jip: Person = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Person = { kind: 'person', id: 'p_anna', name: 'Anna' };
const lane: Lane = { id: 'lane_zw', title: 'zwaailicht', platform: 'ios', repoRoot: '/Users/jip/zwaailicht', branch: 'main', owner: 'p_jip', host: 'host_mac', createdAt: 0 };

/** A shared canvas with Jip's lane on Jip's Mac. */
function canvas() {
  const state = emptyState();
  let at = 1000;
  const add = (actor: Actor, op: Op) => apply(state, { seq: state.seq + 1, at: ++at, actor, op });
  add({ kind: 'system' }, { type: 'lane.registered', lane });
  const say = (who: Person, id: string, text: string, agent = true) =>
    add(who, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: 'lane_zw', screenId: 'Menu' }, status: 'open', createdAt: at }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: who, text, mentions: agent ? [{ kind: 'agent', agent: 'claude' }] : [], createdAt: at } });
  return { state, add, say };
}
const as = (me: string | null, online: string[] | null = ['host_mac']): Viewer => ({ me, here: {}, online, names: new Map([['p_jip', 'Jip'], ['p_anna', 'Anna']]) });

test('a request from someone who may not prompt waits for the Mac\'s owner, who may allow it', () => {
  const { state, add, say } = canvas();
  say(anna, 'a1', '@claude make it pink');
  const forAnna = requestState(state, 'th_a1', as('p_anna'));
  assert.deepEqual(forAnna && requestLine(forAnna), 'Waiting for Jip to allow this');
  assert.equal(forAnna?.kind === 'asking' && forAnna.mine, false);
  const forJip = requestState(state, 'th_a1', as('p_jip'));
  assert.equal(forJip?.kind === 'asking' && forJip.mine, true, 'the owner sees Allow');
  assert.deepEqual(waitingOnMe(state, as('p_jip')).map((w) => w.comment.id), ['c_a1']);
  assert.deepEqual(waitingOnMe(state, as('p_anna')), [], 'nothing waits on Anna');
  assert.equal(threadRows(state, 'lane_zw', { has: () => true }, ['lane_zw'], as('p_jip'))[0]?.stateText, 'Waiting for Jip to allow this');

  add(jip, { type: 'comment.answered', commentId: 'c_a1', answer: 'rejected' });
  const after = requestState(state, 'th_a1', as('p_anna'));
  assert.equal(after && requestLine(after), 'Not passed on to Claude');
  assert.deepEqual(waitingOnMe(state, as('p_jip')), []);

  // Allowed: the usual line again ("Waiting for Claude" until it is delivered).
  say(anna, 'a2', '@claude and the title');
  add(jip, { type: 'comment.answered', commentId: 'c_a2', answer: 'approved' });
  assert.equal(requestState(state, 'th_a2', as('p_jip')), null);
});

test('a grant from the Mac\'s owner lets a person prompt; the composer says who is asked first', () => {
  const { state, add } = canvas();
  assert.equal(mayPrompt(state, lane, as('p_anna')), false);
  assert.equal(mayPrompt(state, lane, as('p_jip')), true, 'the owner always may');
  const before = grantsOn(state, 'host_mac');
  add(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 });
  assert.equal(mayPrompt(state, lane, as('p_anna')), true);
  assert.deepEqual(newlyRaised(state, 'host_mac', before), ['p_anna'], 'the owner\'s notice');
  assert.deepEqual(newlyRaised(state, 'host_mac', grantsOn(state, 'host_mac')), [], 'once');
  // A grant by someone else does not count.
  add(anna, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 3 });
  assert.equal(mayPrompt(state, lane, as('p_anna')), false);
});

test('a Mac that is not connected: the lane is offline, and a request waits for that Mac', () => {
  const { state, add, say } = canvas();
  assert.equal(laneOffline(lane, as('p_anna', [])), true);
  assert.equal(laneOffline(lane, as('p_anna', null)), false, 'not known: say nothing');
  say(jip, 'j1', '@claude tidy this');
  const r = requestState(state, 'th_j1', as('p_anna', []));
  assert.equal(r && requestLine(r), 'Waiting for Jip’s Mac');
  assert.equal(requestState(state, 'th_j1', as('p_anna')), null, 'online: the usual line');
  // Still asking the owner comes first, even offline.
  say(anna, 'a1', '@claude pink');
  assert.equal(requestState(state, 'th_a1', as('p_anna', []))?.kind, 'asking');
  // Delivered: no longer held.
  add({ kind: 'system' }, { type: 'comment.delivered', commentId: 'c_j1', sessionId: 's1' } as Op);
  assert.equal(requestState(state, 'th_j1', as('p_anna', [])), null);
});

test('which comments in a thread ask its agent, and whose request runs on this Mac', () => {
  const { state, add, say } = canvas();
  say(anna, 'a1', '@claude pink');
  add(anna, { type: 'comment.added', comment: { id: 'c_more', threadId: 'th_a1', author: anna, text: 'and bigger', mentions: [], createdAt: 2000 } });
  assert.deepEqual(asksIn(state, 'th_a1').map((a) => a.comment.id), ['c_a1', 'c_more'], 'a thread that is the agent\'s');
  add(jip, { type: 'comment.answered', commentId: 'c_a1', answer: 'approved' });
  add({ kind: 'system' }, { type: 'turn.started', turnId: 'tu_1', laneId: 'lane_zw', sessionId: 's1' });
  add({ kind: 'system' }, { type: 'comment.delivered', commentId: 'c_a1', sessionId: 's1' } as Op);
  assert.deepEqual(othersRunning(state, { here: {} }).map((r) => r.comment.id), ['c_a1']);
});

test('a held request: the owner is told why and what to do, anyone else that it waits for the owner', () => {
  const { state, add, say } = canvas();
  add(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 });
  say(anna, 'h1', '@claude make it pink');
  add({ kind: 'system' }, { type: 'delivery.held', laneId: 'lane_zw', agent: 'claude', commentIds: ['c_h1'], note: 'The chat is in auto, which may act without asking.' });
  const forAnna = requestState(state, 'th_h1', as('p_anna'));
  assert.equal(forAnna && requestLine(forAnna), 'Waiting for Jip to pass this on to Claude');
  const forJip = requestState(state, 'th_h1', as('p_jip'));
  assert.equal(forJip && requestLine(forJip), 'Held: Your chat is in auto, which may act without asking. Switch it out of that mode to pass this on, or answer here.');
  add({ kind: 'system' }, { type: 'delivery.held', laneId: 'lane_zw', agent: 'claude', commentIds: ['c_h1'], note: 'Avec does not know yet whether the chat asks before it acts.' });
  const unknown = requestState(state, 'th_h1', as('p_jip'));
  assert.match((unknown && requestLine(unknown)) ?? '', /^Held: Avec does not know yet whether your chat asks before it acts\. Send a message in it, or answer here\.$/);
});

test('a held change, for whoever asked: "Waiting for Jip’s yes" on her thread and the lane, then his answer; the owner has the card', () => {
  const { state, add, say } = canvas();
  add(jip, { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 });
  say(anna, 'a1', '@claude make it pink');
  say(anna, 'a0', '@claude an older one');
  add({ kind: 'system' }, { type: 'comment.delivered', commentId: 'c_a0', sessionId: 's0' } as Op);
  add({ kind: 'system' }, { type: 'comment.delivered', commentId: 'c_a1', sessionId: 's1' } as Op);
  const delivered = state.delivered['c_a1']!.at;
  add({ kind: 'system' }, { type: 'run.waiting', laneId: 'lane_zw', versionId: 'v1', by: { id: 'p_anna', name: 'Anna' }, since: delivered, working: true });

  const line = (who: string, th = 'th_a1') => { const r = requestState(state, th, as(who)); return r && requestLine(r); };
  assert.equal(line('p_anna'), 'Waiting for Jip’s yes', 'while the chat still works, too');
  const held = heldChange(state, lane, as('p_anna'));
  assert.equal(held && heldLine(held.owner, held.answer), 'Waiting for Jip’s yes', 'on the lane');
  assert.equal(heldChange(state, lane, as('p_jip')), null, 'the owner has the card instead');
  assert.equal(line('p_jip'), null, 'and the usual line on the thread');
  assert.equal(line('p_anna', 'th_a0'), null, 'a request from before the change is not in it');
  assert.equal(heldChangeForMe(state, lane, as('p_bo')), null, 'someone whose request is not in it: no line on the project');
  assert.ok(heldChangeForMe(state, lane, as('p_anna')), 'hers is');
  assert.equal(line('p_bo'), 'Waiting for Jip’s yes', 'and on the thread of the request in it');

  add({ kind: 'system' }, { type: 'run.waiting', laneId: 'lane_zw', versionId: 'v2', by: { id: 'p_anna', name: 'Anna' }, since: delivered, firstBuild: true });
  // The owner's answers, as the room has them from his Mac (born there, checked there).
  const fromMac = (op: Op) => apply(state, { seq: state.seq + 1, at: state.seq + 5000, actor: jip, op, origin: { host: 'host_mac', seq: state.seq + 1 } });
  fromMac({ type: 'run.allowed', laneId: 'lane_zw', versionId: 'v2', firstBuild: true });
  assert.equal(line('p_anna'), 'Waiting for Jip’s yes', 'the first build alone: the change itself still waits');
  // A yes waiting for the chat's turn to end: not building yet.
  add({ kind: 'agent', agent: 'claude', laneId: 'lane_zw', sessionId: 's1' }, { type: 'turn.started', turnId: 'turn_1', laneId: 'lane_zw', sessionId: 's1' });
  fromMac({ type: 'run.allowed', laneId: 'lane_zw', versionId: 'v2' });
  add({ kind: 'system' }, { type: 'run.queued', laneId: 'lane_zw', versionId: 'v2', turnId: 'turn_1' });
  assert.equal(line('p_anna'), 'Jip said yes · builds when the chat finishes');
  add({ kind: 'agent', agent: 'claude', laneId: 'lane_zw', sessionId: 's1' }, { type: 'turn.ended', laneId: 'lane_zw', sessionId: 's1', summary: 'Done.' });
  assert.equal(line('p_anna'), 'Jip said yes · building', 'after a first-build-only yes, a full yes reads as one');
  add({ kind: 'system' }, { type: 'run.closed', laneId: 'lane_zw' });
  assert.equal(line('p_anna'), null, 'built: the usual line again');
  assert.equal(heldChange(state, lane, as('p_anna')), null);

  add({ kind: 'system' }, { type: 'run.waiting', laneId: 'lane_zw', versionId: 'v3', by: { id: 'p_anna', name: 'Anna' }, since: delivered });
  fromMac({ type: 'run.declined', laneId: 'lane_zw', versionId: 'v3' });
  assert.equal(line('p_anna'), 'Jip said no');

  // A new worktree's first build is the owner's own: nobody else is told it waits.
  add({ kind: 'system' }, { type: 'run.waiting', laneId: 'lane_zw', versionId: 'v4', by: { id: 'new-checkout', name: 'zwaailicht' } });
  assert.equal(heldChange(state, lane, as('p_anna')), null);
});
