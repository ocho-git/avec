import assert from 'node:assert/strict';
import { test } from 'node:test';
import { behindLine, macsLine, olderThan, startState } from '../src/model/start-guide.ts';

const own = { id: 'c1', name: 'zwaailicht', role: 'owner' as const };
const theirs = { id: 'c2', name: 'Coin', role: 'member' as const, owner: { name: 'Jip' } };

test('the start guide: a linked Mac leads with what is next, whatever else is true', () => {
  assert.deepEqual(startState({ hosts: [{ name: 'Studio' }, { name: 'Studio' }], canvases: [theirs] }, '0.5.4'), { kind: 'linked', macs: ['Studio'], behind: [] });
});

test('the start guide: invited only to someone else’s project needs no Mac to look and comment', () => {
  assert.deepEqual(startState({ hosts: [], canvases: [theirs] }, '0.5.4'), { kind: 'invited', project: { id: 'c2', name: 'Coin' }, owner: 'Jip' });
});

test('the start guide: no Mac and a project of one’s own, or nothing at all, starts with installing', () => {
  assert.equal(startState({ hosts: [], canvases: [] }, '0.5.4').kind, 'fresh');
  assert.equal(startState({ hosts: [], canvases: [own, theirs] }, '0.5.4').kind, 'fresh');
});

test('linked Macs are named, two at most, then counted', () => {
  assert.equal(macsLine(['Studio']), 'Studio');
  assert.equal(macsLine(['Studio', 'Air']), 'Studio and Air');
  assert.equal(macsLine(['a', 'b', 'c']), '3 Macs');
});

test('a linked Mac behind the newest release is named with what it runs; one up to date or unknown is not', () => {
  const state = startState({ hosts: [{ name: 'Michel’s MacBook Air', version: '0.5.3' }, { name: 'Studio', version: '0.5.4' }, { name: 'Old', }], canvases: [own] }, '0.5.4');
  assert.deepEqual(state.kind === 'linked' && state.behind, [{ name: 'Michel’s MacBook Air', version: '0.5.3' }]);
  assert.equal(behindLine({ name: 'Michel’s MacBook Air', version: '0.5.3' }), 'Michel’s MacBook Air runs 0.5.3.');
  assert.ok(olderThan('0.5.3', '0.5.4') && olderThan('0.9.9', '0.10.0') && !olderThan('0.5.4', '0.5.4') && !olderThan('0.6.0', '0.5.4'));
  assert.ok(!olderThan('0.5.4-beta.1', '0.5.4'), 'a tag is not counted');
});
