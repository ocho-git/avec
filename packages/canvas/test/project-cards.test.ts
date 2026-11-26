import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, type Lane } from '@avec/protocol';
import { localProjectCard } from '../src/model/project-cards.ts';
import { frame } from './helpers.ts';

test('homepage cards use only their project’s newest captured screen and retain local destinations', () => {
  const state = emptyState();
  const lane: Lane = { id: 'a', title: 'Project A', repoRoot: '/a', branch: 'feature', platform: 'ios', owner: 'local', createdAt: 1 };
  state.frames.old = frame('old', { screenId: 'List' }, { laneId: 'a', capturedAt: 10 });
  state.frames.new = frame('new', { screenId: 'Detail' }, { laneId: 'a', capturedAt: 20, image: { hash: 'new', width: 1206, height: 2622, scale: 3 } });
  state.frames.other = frame('other', { screenId: 'Other' }, { laneId: 'b', capturedAt: 30 });
  const card = localProjectCard(state, lane, '?local', 'http://127.0.0.1:4758');
  assert.equal(card.cover?.hash, 'new');
  assert.equal(card.cover?.lane, 'Project A');
  assert.equal(card.detail, 'On this Mac · feature');
  assert.equal(new URL(card.href, 'http://localhost').searchParams.get('project'), 'a');
  assert.equal(card.imageBase, 'http://127.0.0.1:4758');
  assert.equal(localProjectCard(emptyState(), lane, '', '').cover, undefined);
});
