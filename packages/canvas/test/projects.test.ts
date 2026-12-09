import test from 'node:test';
import assert from 'node:assert/strict';
import { barTitle, firstProject, projectId, projectLabel, projectUrl, projectStorage, roomProjects, switcherProjects } from '../src/model/projects.ts';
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

test('the switcher lists each project and its branches, so every branch on a canvas (the demo’s too) can be opened', () => {
  const lanes = Object.fromEntries([
    lane('l1', 'Coin', 'p_mira'),
    lane('l2', 'Coin', 'p_teo', 'send-redesign', { project: 'l1' }),
    lane('l3', 'Coin', 'p_mira', 'activity-list', { project: 'l1' }),
    lane('l4', 'Garden', 'p_mira'),
    lane('l5', 'Coin', 'p_mira', 'old', { project: 'l1', retiredAt: 9 }),
  ].map((l) => [l.id, l]));
  const name = (p: string) => ({ p_mira: 'Mira', p_teo: 'Teo' })[p] ?? 'Someone';
  assert.deepEqual(switcherProjects(lanes, name), [
    { value: 'l1', label: 'Coin · main' },
    { value: 'l2', label: 'Coin · send-redesign' },
    { value: 'l3', label: 'Coin · activity-list' },
    { value: 'l4', label: 'Garden' },
  ]);
  assert.equal(barTitle(lanes.l2!, lanes, name), 'Coin', 'a branch goes by its project’s name, not its owner’s');
  // Two checkouts of the same title on a shared canvas keep their owners' names, branches after them.
  lanes.l6 = lane('l6', 'Coin', 'p_teo');
  assert.deepEqual(switcherProjects(lanes, name).map((o) => o.label), ['Coin · Mira · main', 'Coin · Mira · send-redesign', 'Coin · Mira · activity-list', 'Coin · Teo', 'Garden']);
  assert.equal(barTitle(lanes.l2!, lanes, name), 'Coin · Mira');
});

test('a lane shared by itself stays a project on its own canvas, whatever project it has on its Mac', () => {
  const lane = (id: string, extra: Partial<Lane> = {}): Lane => ({ id, title: id, platform: 'web', platforms: ['web'], repoRoot: id, branch: 'main', owner: 'p_a', agent: 'claude', createdAt: 1, ...extra }) as Lane;
  // Its own canvas: the folded duplicate came up with a project this canvas does not hold.
  const own = { dup: lane('dup', { project: 'autoiq' }) };
  assert.deepEqual(roomProjects(own).map((l) => l.id), ['dup']);
  // The project's canvas, which holds the project: the lane shows under it, not beside it.
  const both = { autoiq: lane('autoiq'), dup: lane('dup', { project: 'autoiq' }) };
  assert.deepEqual(roomProjects(both).map((l) => l.id), ['autoiq']);
});
