import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedProjects } from '../src/projects.ts';

test('local homepage exposes linked shared destination without host credentials', () => {
  const value = sharedProjects([{ config: { url: 'https://avec.dev/?private=never-show', canvasId: 'project-one', laneId: 'lane_k', host: 'host-one', token: 'test-secret', dev: { secret: 'test-dev-secret', owner: { id: 'p', name: 'Person' } } }, connected: true }]);
  assert.deepEqual(value, { home: 'https://avec.dev', projects: [{ id: 'project-one', name: 'Shared project', href: 'https://avec.dev/c/project-one', connected: true, project: 'lane_k' }] });
  assert.doesNotMatch(JSON.stringify(value), /secret|private|host-one/);
  assert.deepEqual(sharedProjects([]).projects, []);
  assert.deepEqual(sharedProjects([{ config: { url: 'https://name:password@avec.dev', canvasId: 'one', host: 'host' }, connected: false }]).projects, []);
  assert.deepEqual(sharedProjects([{ config: { url: 'javascript:alert(1)', canvasId: 'one', host: 'host' }, connected: false }]).projects, []);
});

test('several shared projects: one destination each, by the project it shares', () => {
  const value = sharedProjects([
    { config: { url: 'https://avec.dev', canvasId: 'cv_k', laneId: 'lane_k', host: 'host_a' }, connected: true },
    { config: { url: 'https://avec.dev', canvasId: 'cv_g', laneId: 'lane_g', host: 'host_b' }, connected: false },
  ]);
  assert.deepEqual(value.projects.map((p) => [p.project, p.id, p.connected]), [['lane_k', 'cv_k', true], ['lane_g', 'cv_g', false]]);
});
