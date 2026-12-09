import assert from 'node:assert/strict';
import { test } from 'node:test';
import { macsLine, startState } from '../src/model/start-guide.ts';

const own = { id: 'c1', name: 'zwaailicht', role: 'owner' as const };
const theirs = { id: 'c2', name: 'Coin', role: 'member' as const, owner: { name: 'Jip' } };

test('the start guide: a linked Mac leads with what is next, whatever else is true', () => {
  assert.deepEqual(startState({ hosts: [{ name: 'Studio' }, { name: 'Studio' }], canvases: [theirs] }), { kind: 'linked', macs: ['Studio'] });
});

test('the start guide: invited only to someone else’s project needs no Mac to look and comment', () => {
  assert.deepEqual(startState({ hosts: [], canvases: [theirs] }), { kind: 'invited', project: { id: 'c2', name: 'Coin' }, owner: 'Jip' });
});

test('the start guide: no Mac and a project of one’s own, or nothing at all, starts with installing', () => {
  assert.equal(startState({ hosts: [], canvases: [] }).kind, 'fresh');
  assert.equal(startState({ hosts: [], canvases: [own, theirs] }).kind, 'fresh');
});

test('linked Macs are named, two at most, then counted', () => {
  assert.equal(macsLine(['Studio']), 'Studio');
  assert.equal(macsLine(['Studio', 'Air']), 'Studio and Air');
  assert.equal(macsLine(['a', 'b', 'c']), '3 Macs');
});
