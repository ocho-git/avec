import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admit, apply, emptyState, type Actor, type Op } from '@avec/protocol';
import type { Person } from '../src/core.ts';
import { colourFor, compose, due, unseenFor, type Recipient } from '../src/mail.ts';
import { colourFor as canvasColour } from '../../canvas/src/model/presence.ts';

const jip: Person = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Person = { kind: 'person', id: 'p_anna', name: 'Anna' };

function canvas() {
  const state = emptyState();
  const add = (actor: Actor, op: Op, at: number) => apply(state, { seq: state.seq + 1, at, actor, op });
  add({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'lane_zw', title: 'zw', platform: 'ios', repoRoot: 'zw', branch: 'main', owner: 'p_jip', host: 'host_mac', createdAt: 0 } }, 1);
  const say = (who: Person, id: string, text: string, at: number) => add(who, admit({ type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: 'lane_zw' }, status: 'open', createdAt: 0 }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: who, text, mentions: [], createdAt: 0 } }, state, who, () => false, at) as Op, at);
  return { state, add, say };
}
const people = (mode: Recipient['mode'] = 'smart'): Recipient[] => [{ person: jip, email: 'jip@example.com', mode }, { person: anna, mode: 'smart' }];

test('an email goes out only for what stayed unseen, once', () => {
  const c = canvas();
  const t0 = 1_000_000;
  c.say(anna, 'anna001', 'What do you think @jip?', t0);
  const sent = new Set<string>();
  const early = due(c.state, people(), (k) => sent.has(k), t0 + 60_000);
  assert.deepEqual(early.emails, [], 'not yet: he may still look');
  assert.equal(early.next, t0 + unseenFor);

  const later = due(c.state, people(), (k) => sent.has(k), t0 + unseenFor);
  assert.deepEqual(later.emails.map((e) => [e.to.person.id, e.pings.map((p) => p.kind)]), [['p_jip', ['tagged']]]);
  for (const key of later.emails[0]!.keys) sent.add(key);
  assert.deepEqual(due(c.state, people(), (k) => sent.has(k), t0 + unseenFor * 2).emails, [], 'not twice');

  // Seen in time: no email at all.
  c.say(anna, 'anna002', '@jip and this?', t0 + 10);
  c.add(jip, { type: 'thread.seen', threadId: 'th_anna002' }, t0 + 5000);
  assert.deepEqual(due(c.state, people(), (k) => sent.has(k), t0 + unseenFor * 2).emails, []);
});

test('always, never, and someone with no address', () => {
  const c = canvas();
  c.say(anna, 'anna001', '@jip look', 1000);
  assert.equal(due(c.state, people('always'), () => false, 1001).emails.length, 1, 'always does not wait');
  assert.equal(due(c.state, people('never'), () => false, 1000 + unseenFor * 9).emails.length, 0);
  c.say(jip, 'jipp001', '@anna and you?', 2000);
  assert.ok(!due(c.state, people(), () => false, 2000 + unseenFor).emails.some((e) => e.to.person.id === 'p_anna'), 'nowhere to write to her');
});

test('the email says who and what, links to the thread, and cannot be made to run anything', () => {
  const c = canvas();
  c.say(anna, 'anna001', '@jip <script>alert(1)</script> & more', 1000);
  c.say(anna, 'anna002', '@claude make it pink', 2000);
  const { emails } = due(c.state, people('always'), () => false, 5000);
  const one = compose({ id: 'abc123', name: 'Zwaailicht' }, 'https://avec.dev', [emails[0]!.pings[0]!]);
  assert.equal(one.subject, 'Anna tagged you on Zwaailicht');
  assert.match(one.text, /https:\/\/avec\.dev\/c\/abc123#thread=th_anna001/);
  assert.ok(!one.html.includes('<script>'), 'what people wrote is shown, not run');
  assert.match(one.html, /&lt;script&gt;/);
  const both = compose({ id: 'abc123', name: 'Zwaailicht' }, 'https://avec.dev', emails[0]!.pings);
  assert.equal(both.subject, '2 things waiting for you on Zwaailicht');
  assert.match(both.text, /is waiting for you to allow a request/);
});

test('the email follows the reader\'s own setting in what it says, and carries the logo', () => {
  const c = canvas();
  c.say(anna, 'anna003', '@jip hello', 1000);
  const { emails } = due(c.state, people('always'), () => false, 5000);
  const mail = compose({ id: 'abc123', name: 'Zwaailicht' }, 'https://avec.dev', emails[0]!.pings, 'always');
  assert.match(mail.text, /You chose to get an email about everything/);
  assert.ok(!/nobody had seen it/.test(mail.html), 'not the smart-mode reason');
  assert.match(mail.html, /https:\/\/avec\.dev\/mail\/avec-light\.png/);
  const smart = compose({ id: 'abc123', name: 'Zwaailicht' }, 'https://avec.dev', emails[0]!.pings, 'smart');
  assert.match(smart.text, /nobody had seen it on the canvas yet/);
});

test('a person has the same colour in the email as on the canvas', () => {
  for (const id of ['p_jip', 'p_anna', 'p_stijn', 'abc123', 'u_9f2c']) assert.equal(colourFor(id), canvasColour(id));
});
