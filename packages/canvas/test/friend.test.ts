// A friend is told once what they can do at their level, in plain words, and again only when the owner changes it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { friendFirstLook, friendLevelChanged } from '../src/model/friend.ts';

const at = (level: 0 | 1 | 2 | 3, extra = {}) => ({ owner: 'Jip', project: 'Checkout', level, ...extra });

test('the first look says how to start and what this level can do', () => {
  assert.equal(friendFirstLook(at(1)), 'Click a screen to comment. Your comments go to Jip, who decides what changes.');
  assert.equal(friendFirstLook(at(2, { coarse: true })), 'Tap a screen to comment. Tag @claude in a comment to ask Claude for a change in Checkout.');
  assert.equal(friendFirstLook(at(3, { agent: 'codex' })), 'Click a screen to comment. Tag @codex in a comment to ask Codex for a change in Checkout, and wake Codex when it isn’t listening.');
  assert.equal(friendFirstLook(at(0)), 'You no longer have access to Checkout.');
});

test('a change of level is news once, in the same words', () => {
  assert.equal(friendLevelChanged(at(2), 2), undefined);
  assert.equal(friendLevelChanged(at(2), 1), 'Jip now lets you do more. Tag @claude in a comment to ask Claude for a change in Checkout.');
  assert.equal(friendLevelChanged(at(1), 2), 'Jip changed what you can do here. Your comments go to Jip, who decides what changes.');
});
