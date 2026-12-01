import test from 'node:test';
import assert from 'node:assert/strict';
import { projectId, projectUrl, projectStorage } from '../src/model/projects.ts';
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
