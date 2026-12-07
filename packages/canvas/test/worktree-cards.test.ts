// A project's worktrees show under its card, by branch, newest first; never as projects of their own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CanvasState, Lane } from '@avec/protocol';
import { localProjectCard } from '../src/model/project-cards.ts';
import { localProjects } from '../src/model/projects.ts';

const lane = (id: string, extra: Partial<Lane> = {}): Lane => ({ id, title: 'zwaailicht', platform: 'ios', repoRoot: `/r/${id}`, branch: 'main', owner: 'p_me', createdAt: 1, ...extra } as Lane);

test('worktree lanes are listed under their project by branch, and are no project of their own', () => {
  const lanes = {
    lane_main: lane('lane_main'),
    lane_pay: lane('lane_pay', { project: 'lane_main', branch: 'feature/pay', createdAt: 3 }),
    lane_old: lane('lane_old', { project: 'lane_main', branch: 'fix/old', createdAt: 2, retiredAt: 5 }),
    lane_login: lane('lane_login', { project: 'lane_main', branch: 'fix/login', createdAt: 2 }),
  } as Record<string, Lane>;
  const state = { lanes, versions: {}, laneVersions: {}, frames: {}, maps: {} } as unknown as CanvasState;
  assert.deepEqual(localProjects(lanes).map((l) => l.id), ['lane_main']);
  const card = localProjectCard(state, lanes.lane_main!, '', '');
  assert.deepEqual(card.branches?.map((b) => b.branch), ['feature/pay', 'fix/login']);
  assert.deepEqual(card.branches?.map((b) => b.href), ['/?local=&project=lane_pay', '/?local=&project=lane_login'], 'each opens its own canvas');
  assert.equal(localProjectCard(state, lane('lane_alone'), '', '').branches, undefined);
});
