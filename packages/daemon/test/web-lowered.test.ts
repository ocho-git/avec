// Chromium runs lowered for a round. A page that misses its own deadline that way is taken once more with its browser
// lifted: a still is not lost to a busy Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir, cpus } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';
import type { ScreenMap } from '@avec/protocol';
import { captureWeb } from '../src/capture/web.ts';
import { Store } from '../src/store.ts';
import { Lanes } from '../src/lanes.ts';

const mac = process.platform === 'darwin' && existsSync(chromium.executablePath());

/** A web project whose page is served by `page(load)`, with one still of `timeoutMs`; returns a capture of it. */
async function project(page: (load: number) => string, timeoutMs: number) {
  const root = mkdtempSync(join(tmpdir(), 'avec-lowered-')), home = mkdtempSync(join(tmpdir(), 'avec-lowered-home-'));
  let loads = 0;
  const server = createServer((_req, res) => { loads++; res.writeHead(200, { 'content-type': 'text/html' }).end(page(loads)); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const map: ScreenMap = { version: 1, app: { appearances: ['light'], name: 'Web', web: { origin } }, screens: [{ id: 'Home', title: 'Home', source: 'index.html', states: [{ id: 'desktop', title: 'Desktop', web: { path: '/', viewport: { width: 800, height: 600 }, ready: '#title', timeoutMs } }] }], transitions: [], flows: [] };
  execFileSync('git', ['init', '-q', '-b', 'main', root]); writeFileSync(join(root, 'index.html'), 'x');
  mkdirSync(join(root, '.avec'), { recursive: true }); writeFileSync(join(root, '.avec/map.json'), JSON.stringify(map));
  const store = new Store(home), lanes = new Lanes(store), lane = lanes.register(root, 'p_local');
  return {
    loads: () => loads,
    capture: () => captureWeb(store, lane, origin, store.state.laneVersions[lane.id]!.at(-1)!),
    /** A new version of the project, captured. */
    next: (n: number) => { writeFileSync(join(root, 'index.html'), `x${n}`); lanes.syncVersion(lane); return captureWeb(store, lane, origin, store.state.laneVersions[lane.id]!.at(-1)!); },
    close: () => { store.close(); server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); },
  };
}

/** A page that is never ready until `ms` after it was made: a first try (which may not even load it, on a busy Mac)
 * misses its deadline of `ms`; a second try, after that deadline, finds it ready. */
const readyAfter = (ms: number) => { const made = Date.now(); return () => (Date.now() - made < ms ? '<p>never ready</p>' : '<h1 id="title">Ready</h1>'); };

test('lowered, a page that missed its deadline is taken once more with its browser lifted', { skip: !mac }, async () => {
  const prior = process.env.AVEC_PRIORITY;
  delete process.env.AVEC_PRIORITY;
  const p = await project(readyAfter(4000), 4000);
  try {
    const result = await p.capture();
    assert.equal(result.frames, 1, `the still was taken on the second try: ${result.problems.join('; ')}`);
    assert.ok(p.loads() >= 1);
  } finally { p.close(); if (prior !== undefined) process.env.AVEC_PRIORITY = prior; }
});

test('at normal priority a missed deadline is a missed still, as before: no second try', { skip: !mac }, async () => {
  const prior = process.env.AVEC_PRIORITY;
  process.env.AVEC_PRIORITY = 'normal';
  const p = await project(readyAfter(4000), 4000);
  try {
    const result = await p.capture();
    assert.equal(result.frames, 0);
    assert.ok(p.loads() <= 1, 'no second try');
    assert.match(result.problems.join('\n'), /Home \/ Desktop/);
  } finally { p.close(); if (prior === undefined) delete process.env.AVEC_PRIORITY; else process.env.AVEC_PRIORITY = prior; }
});

test('on a busy Mac, a page with a tight deadline still gets its still while Chromium runs lowered', { skip: !mac || !process.env.AVEC_LOAD_TESTS }, async () => {
  const prior = process.env.AVEC_PRIORITY;
  delete process.env.AVEC_PRIORITY;
  // Every core busy at normal priority, as a person's build would keep them.
  const load = Array.from({ length: cpus().length }, () => spawn('/usr/bin/yes', { stdio: 'ignore' }));
  const p = await project(() => '<script>const t=Date.now();while(Date.now()-t<300){}</script><h1 id="title">Ready</h1>', 4000);
  try {
    for (let i = 0; i < 5; i++) assert.equal((await p.next(i)).frames, 1, `round ${i + 1}`);
  } finally { load.forEach((c) => c.kill('SIGKILL')); p.close(); if (prior !== undefined) process.env.AVEC_PRIORITY = prior; }
});
