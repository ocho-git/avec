import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedProjects } from '../src/projects.ts';

test('local homepage exposes linked shared destination without host credentials', () => {
  const value = sharedProjects({ url: 'https://avec.dev/?private=never-show', canvasId: 'project-one', host: 'host-one', token: 'test-secret', dev: { secret: 'test-dev-secret', owner: { id: 'p', name: 'Person' } } }, true);
  assert.deepEqual(value, { home: 'https://avec.dev', projects: [{ id: 'project-one', name: 'Shared project', href: 'https://avec.dev/c/project-one', connected: true }] });
  assert.doesNotMatch(JSON.stringify(value), /secret|private|host-one/);
  assert.deepEqual(sharedProjects(undefined, false).projects, []);
  assert.deepEqual(sharedProjects({ url: 'https://name:password@avec.dev', canvasId: 'one', host: 'host' }, false).projects, []);
  assert.deepEqual(sharedProjects({ url: 'javascript:alert(1)', canvasId: 'one', host: 'host' }, false).projects, []);
});
