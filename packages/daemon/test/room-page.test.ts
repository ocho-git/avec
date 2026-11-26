import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roomPage } from '../src/server.ts';

const share = (connected: boolean) => ({ config: { url: 'https://avec.dev/', canvasId: 'jfs8ycfgc7', host: 'host_x' }, status: { syncing: false, connected, sent: 0, have: 0, pictures: 0 } });
const at = (path: string) => new URL(`http://127.0.0.1:4747${path}`);

test('the page goes to the room while this Mac shares and the room answers', () => {
  assert.equal(roomPage(at('/'), share(true)), 'https://avec.dev/c/jfs8ycfgc7');
  assert.equal(roomPage(at('/anything'), share(true)), 'https://avec.dev/c/jfs8ycfgc7');
});

test('it stays here when not shared, when the room cannot be reached, or with ?local', () => {
  assert.equal(roomPage(at('/'), undefined), undefined);
  assert.equal(roomPage(at('/'), share(false)), undefined);
  assert.equal(roomPage(at('/?local'), share(true)), undefined);
});

test('files and the daemon\'s own routes are never sent away', () => {
  for (const path of ['/assets/index-abc.js', '/favicon.svg', '/images/0123', '/tools/reply', '/hooks/x', '/health', '/sync', '/stills']) {
    assert.equal(roomPage(at(path), share(true)), undefined, path);
  }
});


test('sharing one project never redirects another project or the local project list', () => {
  const scoped = share(true); Object.assign(scoped.config, { laneId: 'lane_selected' });
  assert.equal(roomPage(at('/?project=lane_selected'), scoped), 'https://avec.dev/c/jfs8ycfgc7');
  assert.equal(roomPage(at('/?project=lane_private'), scoped), undefined);
  assert.equal(roomPage(at('/'), scoped), undefined);
});
