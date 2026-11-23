import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admit, apply, emptyState, handlesOf, pingsFor, unseenPings, type Actor, type Op } from '../src/index.ts';

type Person = Actor & { kind: 'person' };
const jip: Person = { kind: 'person', id: 'p_jip', name: 'Jip van der Velde' };
const anna: Person = { kind: 'person', id: 'p_anna', name: 'Anna' };
const claude: Actor = { kind: 'agent', agent: 'claude', laneId: 'lane_zw' };

function room() {
  const state = emptyState();
  let at = 1000;
  const add = (actor: Actor, op: Op) => apply(state, { seq: state.seq + 1, at: ++at, actor, op });
  add({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'lane_zw', title: 'zw', platform: 'ios', repoRoot: 'zw', branch: 'main', owner: 'p_jip', host: 'host_mac', createdAt: 0 } });
  const propose = (who: Person, op: Op) => { const admitted = admit(op, state, who, () => false, ++at); assert.notEqual(typeof admitted, 'string', String(admitted)); add(who, admitted as Op); };
  const open = (who: Person, id: string, text: string) => propose(who, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: 'lane_zw' }, status: 'open', createdAt: 0 }, comment: { id: `c_${id}aa`, threadId: `th_${id}`, author: who, text, mentions: [], createdAt: 0 } });
  const reply = (who: Person, id: string, n: string, text: string) => propose(who, { type: 'comment.added', comment: { id: `c_${id}${n}`, threadId: `th_${id}`, author: who, text, mentions: [], createdAt: 0 } });
  const agentReply = (id: string) => add(claude, { type: 'comment.added', comment: { id: `c_${id}zz`, threadId: `th_${id}`, author: claude, text: 'Done.', mentions: [], reply: { status: 'done' }, createdAt: ++at } });
  return { state, propose, open, reply, agentReply };
}

test('the names a person is tagged by', () => {
  assert.deepEqual(handlesOf('Jip van der Velde'), ['jip', 'jipvandervelde']);
  assert.deepEqual(handlesOf('Anna'), ['anna']);
  assert.deepEqual(handlesOf('  Zoë  O\'Neil '), ['zo', 'zooneil']);
  assert.deepEqual(handlesOf('123'), []);
});

test('tagged, answered and asked: each reaches the right person, and looking at the thread clears it', () => {
  const r = room();
  r.open(anna, 'anna001', 'What do you think @jip? `@jip in code does not count`');
  r.open(anna, 'anna002', '@claude make it pink');
  r.open(jip, 'jipp001', '@claude tidy this');
  r.agentReply('jipp001');
  r.open(anna, 'anna003', 'A note for nobody');

  const mine = pingsFor(r.state, jip).map((p) => [p.kind, p.threadId]);
  assert.deepEqual(mine.sort(), [['answered', 'th_jipp001'], ['asked', 'th_anna002'], ['tagged', 'th_anna001']]);
  assert.deepEqual(pingsFor(r.state, anna), [], 'nothing here is for Anna');
  assert.equal(unseenPings(r.state, jip).length, 3);

  r.propose(jip, { type: 'thread.seen', threadId: 'th_anna001' });
  assert.deepEqual(unseenPings(r.state, jip).map((p) => p.kind).sort(), ['answered', 'asked']);
  r.reply(anna, 'anna001', 'bb', '@jipvandervelde still there?');
  assert.equal(unseenPings(r.state, jip).filter((p) => p.threadId === 'th_anna001').length, 1, 'something new in a thread already seen');

  // Once Jip answers the request it is no longer waiting on him. Anna hears when the agent replies.
  r.propose(jip, { type: 'comment.answered', commentId: 'c_anna002aa', answer: 'approved' });
  assert.ok(!pingsFor(r.state, jip).some((p) => p.kind === 'asked'));
  r.agentReply('anna002');
  assert.deepEqual(pingsFor(r.state, anna).map((p) => [p.kind, p.threadId]), [['answered', 'th_anna002']]);
  // Looking is per person: Jip seeing a thread does not mark it seen for Anna.
  r.propose(jip, { type: 'thread.seen', threadId: 'th_anna002' });
  assert.equal(unseenPings(r.state, anna).length, 1);
});
