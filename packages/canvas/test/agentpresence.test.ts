import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState } from '@avec/protocol';
import { agentPresence, macOf, presenceLine, promptText, WAKE_WAIT } from '../src/model/agentpresence.ts';

function lane() {
  const state = emptyState();
  state.lanes.l_a = { id: 'l_a', title: 'app', platform: 'ios', repoRoot: 'app', branch: 'main', owner: 'p_jip', createdAt: 0 };
  return state;
}

test('offline beats working beats listening', () => {
  const state = lane();
  state.turns.tu_1 = { id: 'tu_1', laneId: 'l_a', sessionId: 's', startedAt: 1, touched: [] };
  state.running.s = 'tu_1';
  assert.equal(agentPresence(state, 'l_a', ['l_a'], true, 10).kind, 'offline');
  assert.equal(agentPresence(state, 'l_a', ['l_a'], false, 10).kind, 'working');
  delete state.running.s;
  assert.equal(agentPresence(state, 'l_a', ['l_a'], false, 10).kind, 'listening');
  assert.equal(agentPresence(state, 'l_a', [], false, 10).kind, 'away');
  assert.equal(agentPresence(state, 'l_a', null, false, 10).kind, 'listening', 'unknown is never shown as away');
});

test('woken: waking until the Mac answers, then listening until the time it gave, or away with its reason', () => {
  const state = lane();
  state.wakes.l_a = { askedAt: 1000, askedBy: 'p_jip' };
  assert.equal(agentPresence(state, 'l_a', [], false, 2000).kind, 'waking');
  assert.equal(agentPresence(state, 'l_a', [], false, 1000 + WAKE_WAIT + 1).kind, 'away', 'no answer: not waking for ever');
  state.wakes.l_a = { askedAt: 1000, at: 1500, until: 60_000 };
  assert.deepEqual(agentPresence(state, 'l_a', ['l_a'], false, 2000), { kind: 'listening', until: 60_000 });
  state.wakes.l_a = { askedAt: 1000, at: 1500, until: null, note: 'Only people who may start processes on this Mac can wake its agent.' };
  assert.deepEqual(agentPresence(state, 'l_a', [], false, 2000), { kind: 'away', note: 'Only people who may start processes on this Mac can wake its agent.' });
  // Asked again: the old reason no longer applies.
  state.wakes.l_a = { askedAt: 3000, at: 1500, until: null };
  assert.equal(agentPresence(state, 'l_a', [], false, 3500).kind, 'waking');
});

test('lines and prompts', () => {
  assert.equal(presenceLine({ kind: 'offline' }, macOf('Jip', false)), 'Jip’s Mac is offline');
  assert.equal(presenceLine({ kind: 'offline' }, macOf('Jip', true)), 'Your Mac is offline');
  assert.equal(promptText(' make it blue ', 'claude'), '@claude make it blue');
  assert.equal(promptText('@Claude make it blue', 'claude'), '@Claude make it blue');
  assert.equal(promptText('ask @claudette', 'claude'), '@claude ask @claudette');
});
