import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Presence } from '@avec/protocol';
import { colourFor, ease, initials, parseSelectionName, PEOPLE_COLOURS, PresenceSender, selectionName, viewportFrom, viewportOf } from '../src/model/presence.ts';
import { PresenceHub } from '../src/store/presence.ts';

/** A sender on a clock the test moves by hand. */
function clocked() {
  let now = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const sent: Presence[] = [];
  const sender = new PresenceSender((p) => sent.push(p), {
    gapMs: 40,
    now: () => now,
    later: (fn, ms) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    cancel: (t) => timers.splice(timers.indexOf(t as never), 1),
  });
  const tick = (ms: number) => {
    now += ms;
    for (const t of [...timers].sort((a, b) => a.at - b.at)) {
      if (t.at > now) continue;
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
  };
  return { sender, sent, tick, timers };
}

test('our presence goes out at most every 40 ms, the newest, and only when it changed', () => {
  const { sender, sent, tick, timers } = clocked();
  const at = (x: number) => ({ cursor: { view: 'grid' as const, x, y: 0 } });
  sender.set(at(1));
  assert.equal(sent.length, 1);
  sender.set(at(2));
  sender.set(at(3));
  assert.equal(sent.length, 1, 'too soon: waits');
  tick(40);
  assert.deepEqual(sent.at(-1), at(3), 'the newest');
  assert.equal(sent.length, 2);
  // Nothing changed: nothing goes, and no timer is left running.
  sender.set(at(3));
  tick(1000);
  assert.equal(sent.length, 2);
  assert.equal(timers.length, 0, 'an idle page has nothing scheduled');
});

test('a hidden page sends that its cursor went, then nothing; leaving a part out removes it', () => {
  const { sender, sent, tick } = clocked();
  sender.set({ cursor: { view: 'grid', x: 1, y: 1 }, selection: 'frame:f1' });
  tick(100);
  sender.hide();
  assert.deepEqual(sent.at(-1), { selection: 'frame:f1' });
  const before = sent.length;
  sender.set({ cursor: { view: 'grid', x: 5, y: 5 } });
  tick(1000);
  assert.equal(sent.length, before, 'nothing while hidden');
  sender.show();
  assert.deepEqual(sent.at(-1), { selection: 'frame:f1', cursor: { view: 'grid', x: 5, y: 5 } });
  tick(100);
  sender.set({ selection: undefined });
  assert.deepEqual(sent.at(-1), { cursor: { view: 'grid', x: 5, y: 5 } });
  // After a reconnect it is said once more, even unchanged.
  tick(100);
  sender.forget();
  sender.set({});
  assert.equal(sent.length, before + 3);
});

test('who is here: one connection per tab, one face per person, our own never among them', () => {
  const hub = new PresenceHub(() => 0);
  const changes: string[] = [];
  hub.subscribe((c) => changes.push(c));
  hub.here('c_me', [{ conn: 'c_me', person: { id: 'p_me', name: 'Me' } }, { conn: 'c1', person: { id: 'p_anna', name: 'Anna' } }]);
  hub.presence('c2', { id: 'p_anna', name: 'Anna' }, {});
  hub.presence('c3', { id: 'p_bo', name: 'Bo' }, { cursor: { view: 'grid', x: 1, y: 2 } });
  hub.presence('c_me', { id: 'p_me', name: 'Me' }, {});
  assert.equal(hub.peers.size, 3);
  assert.deepEqual(hub.people().map((p) => p.person.name), ['Anna', 'Bo']);
  hub.presence('c3', { id: 'p_bo', name: 'Bo' }, { cursor: { view: 'grid', x: 3, y: 2 } });
  assert.deepEqual(changes, ['people', 'people', 'people', 'presence']);
  hub.left('c3');
  assert.deepEqual(hub.people().map((p) => p.person.name), ['Anna']);
  hub.reset();
  assert.equal(hub.peers.size, 0);
});

test('colours, faces, selections and following someone', () => {
  assert.equal(colourFor('p_anna'), colourFor('p_anna'), 'the same in every browser');
  assert.ok(PEOPLE_COLOURS.includes(colourFor('p_anna') as never));
  assert.equal(initials('Jip van der Velde'), 'JV');
  assert.equal(initials('anna'), 'A');
  assert.deepEqual(parseSelectionName(selectionName({ kind: 'thread', id: 'th_1' })), { kind: 'thread', id: 'th_1' });
  assert.equal(parseSelectionName('nonsense'), null);
  // Their middle and zoom, on a window of another size: the same middle in the middle of ours.
  const theirs = viewportOf({ x: -100, y: 50, k: 2 }, { width: 1000, height: 800 }, 'grid');
  assert.deepEqual(theirs, { view: 'grid', x: 300, y: 175, zoom: 2 });
  const ours = viewportFrom(theirs, { width: 400, height: 800 });
  assert.equal((200 - ours.x) / ours.k, 300);
  assert.ok(ease(0, 10, 16) > 0 && ease(0, 10, 16) < 10);
  assert.equal(ease(9.97, 10, 16), 10, 'settles');
});

test('an arrival names the connection that came; a departure one that is gone (only arrivals hear from us again)', () => {
  const hub = new PresenceHub(() => 0);
  hub.here('c_me', []);
  const seen: { conn: string | undefined; known: boolean }[] = [];
  hub.subscribe((change, conn) => change === 'people' && seen.push({ conn, known: conn !== undefined && hub.peers.has(conn) }));
  hub.presence('c1', { id: 'p_anna', name: 'Anna' }, {});
  hub.presence('c1', { id: 'p_anna', name: 'Anna' }, { huddle: true });
  hub.left('c1');
  assert.deepEqual(seen, [{ conn: 'c1', known: true }, { conn: 'c1', known: false }]);
});
