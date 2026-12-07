import test from 'node:test';
import assert from 'node:assert/strict';
import { firstProject, projectId, projectLabel, projectUrl, projectStorage, roomProjects } from '../src/model/projects.ts';
import type { Lane } from '@avec/protocol';
import { loadPlace, savePlace } from '../src/model/place.ts';
import { loadRailWidth, saveRailWidth } from '../src/model/rail.ts';

test('project URLs survive cleared selection and old discussion links select their own project', () => {
  assert.equal(projectId('?local&project=a', ''), 'a');
  assert.equal(projectId('?local&project=a', '#lane=b&thread=discussion'), 'b');
  assert.equal(projectId('?local', '#lane=c'), 'c');
  const url = projectUrl('?local&project=a&daemon=4758', 'b');
  assert.equal(new URL(url, 'http://localhost').searchParams.get('project'), 'b');
  assert.equal(new URL(url, 'http://localhost').searchParams.get('daemon'), '4758');
  assert.equal(projectId(new URL(projectUrl('?local&project=a'), 'http://localhost').search, ''), undefined);
});
test('three projects persist viewport, panels and rail width without overwriting each other', async (t) => {
  const data = new Map<string, string>();
  const backing = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  for (const [n, id] of ['a', 'b', 'c'].entries()) {
    const storage = projectStorage(id, backing);
    savePlace({ view: 'grid', viewports: { [`${id}:grid`]: { x: n * 100, y: n, k: n + 1 } }, panels: { navigator: n === 0, comments: n === 1, versions: n === 2 } }, storage);
    saveRailWidth(400 + n * 40, storage);
  }
  await new Promise((r) => setTimeout(r, 300));
  for (const [n, id] of ['a', 'b', 'c'].entries()) {
    const storage = projectStorage(id, backing), saved = loadPlace(['grid'], storage);
    assert.deepEqual(Object.keys(saved.viewports), [`${id}:grid`]);
    assert.equal(saved.viewports[`${id}:grid`]?.x, n * 100);
    assert.equal(saved.panels?.comments, n === 1);
    assert.equal(loadRailWidth(storage), 400 + n * 40);
  }
});

test('worktree lanes show under their project, and retired lanes nowhere', async () => {
  const { localProjects, worktreeLanes } = await import('../src/model/projects.ts');
  const base = { platform: 'ios' as const, repoRoot: '/r', branch: 'main', owner: 'p', createdAt: 1 };
  const lanes = {
    a: { ...base, id: 'a', title: 'App' },
    b: { ...base, id: 'b', title: 'feature', project: 'a', createdAt: 2 },
    c: { ...base, id: 'c', title: 'old', project: 'a', retiredAt: 3 },
    d: { ...base, id: 'd', title: 'Gone', retiredAt: 3 },
  };
  assert.deepEqual(localProjects(lanes).map((l) => l.id), ['a']);
  assert.deepEqual(worktreeLanes(lanes, 'a').map((l) => l.id), ['b']);
});

const lane = (id: string, title: string, owner: string, branch = 'main', extra: Partial<Lane> = {}): Lane => ({ id, title, owner, branch, platform: 'ios', repoRoot: title, createdAt: Number(id.replace(/\D/g, '')) || 0, ...extra });

test('a shared canvas opens on the viewer’s own project, then the default branch’s, then the first', () => {
  const lanes = Object.fromEntries([
    lane('l1', 'Kitchen', 'p_jip', 'main'),
    lane('l2', 'Kitchen', 'p_anna', 'anna/port'),
    lane('l3', 'Kitchen', 'p_anna', 'main'),
    lane('l4', 'Old', 'p_anna', 'main', { retiredAt: 5 }),
    lane('l5', 'Kitchen wt', 'p_anna', 'main', { project: 'l3' }),
  ].map((l) => [l.id, l]));
  assert.equal(firstProject(lanes, 'p_anna')?.id, 'l3', 'hers, on the default branch');
  assert.equal(firstProject(lanes, 'p_jip')?.id, 'l1');
  assert.equal(firstProject(lanes, 'p_bo')?.id, 'l1', 'not on it: the default branch’s, the first of them');
  assert.equal(firstProject(lanes, null)?.id, 'l1');
  assert.equal(firstProject({ l2: lanes.l2! }, null)?.id, 'l2', 'no default branch: the first there is');
  assert.deepEqual(roomProjects(lanes).map((l) => l.id), ['l1', 'l2', 'l3'], 'no retired project, no worktree lane');
  // On a repository's canvas its checkouts come first: her other project there does not.
  const repo = { ...lanes, g1: lane('g1', 'Garden', 'p_anna'), l1: { ...lanes.l1!, repo: 'c_kitchen' }, l3: { ...lanes.l3!, repo: 'c_kitchen' } };
  assert.equal(firstProject(repo, 'p_anna', 'c_kitchen')?.id, 'l3');
  assert.equal(firstProject(repo, 'p_anna')?.id, 'g1', 'not on a repository’s canvas: her first own project');
  assert.equal(firstProject(repo, 'p_bo', 'c_kitchen')?.id, 'l1');
});

test('projects with the same title are told apart by their owner, and by branch when one person has two', () => {
  const names: Record<string, string> = { p_jip: 'Jip', p_anna: 'Anna' };
  const lanes = Object.fromEntries([lane('l1', 'Kitchen', 'p_jip'), lane('l2', 'kitchen', 'p_anna', 'anna/port'), lane('l3', 'Kitchen', 'p_anna'), lane('l6', 'Garden', 'p_jip')].map((l) => [l.id, l]));
  const label = (id: string) => projectLabel(lanes[id]!, lanes, (p) => names[p] ?? 'Someone');
  assert.equal(label('l6'), 'Garden');
  assert.equal(label('l1'), 'Kitchen · Jip');
  assert.equal(label('l2'), 'kitchen · Anna · anna/port');
  assert.equal(label('l3'), 'Kitchen · Anna · main');
  assert.equal(projectLabel(lanes.l3!, lanes, (p) => names[p] ?? 'Someone', false), 'Kitchen · Anna', 'where the branch shows beside it');
});
