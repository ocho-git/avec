import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerStep, sharedLine } from '../src/model/share-owner.ts';

const jip = { id: 'p_jip', name: 'Jip', email: 'jip@example.com' };
const bram = { id: 'p_bram', name: 'Bram' };

test('a share that waits for its owner never reads as a network problem', () => {
  assert.equal(sharedLine({ phase: 'shared', connected: false, ownerWaiting: true }), 'Sharing waits until this Mac’s owner is confirmed.');
  assert.equal(sharedLine({ phase: 'shared', connected: false, repoHeld: true }), 'Held: this branch has another history than the canvas’s project. Sharing carries on when the project is back on a branch of it.');
  assert.equal(sharedLine({ phase: 'shared', connected: false, ownerConflict: { named: jip } }), 'Sharing waits until this Mac’s owner is confirmed.');
  assert.match(sharedLine({ phase: 'shared', connected: false }), /^Connecting/);
  assert.match(sharedLine({ phase: 'shared', connected: true }), /active/);
  assert.equal(sharedLine({ phase: 'shared', connected: false, checking: true }), 'Checking who owns this Mac…');
  assert.match(sharedLine({ phase: 'shared', connected: false, repoOther: true }), /^Not shared: this project is another repository/);
});

test('each waiting share offers its step: first owner, conflict, unknown email, or where to confirm', () => {
  assert.deepEqual(ownerStep({ phase: 'shared', ownerWaiting: true, ownerConflict: { named: jip } }), { kind: 'first', named: jip });
  assert.deepEqual(ownerStep({ phase: 'shared', ownerWaiting: true, ownerConflict: { current: jip, named: { ...bram, email: 'b@example.com' } } }).kind, 'conflict');
  assert.deepEqual(ownerStep({ phase: 'shared', ownerWaiting: true, ownerConflict: { named: bram } }), { kind: 'email', named: bram });
  assert.deepEqual(ownerStep({ phase: 'shared', ownerWaiting: true, ownerConflict: { current: jip, named: bram } }), { kind: 'email', named: bram, current: jip });
  // A page that is not the owner's is told only that it waits, and where the owner confirms it.
  assert.deepEqual(ownerStep({ phase: 'shared', ownerWaiting: true }), { kind: 'elsewhere' });
  assert.deepEqual(ownerStep({ phase: 'shared', connected: true }), { kind: 'none' });
  assert.deepEqual(ownerStep(null), { kind: 'none' });
});
