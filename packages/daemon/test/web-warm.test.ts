import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';
import type { ScreenMap } from '@avec/protocol';
import { captureWeb } from '../src/capture/web.ts';
import { webSubjectKey } from '../src/capture/web-budget.ts';
import { WarmPages, landed, relevant, bounded, MAX_WARM_PAGES, MAX_WARM_TOTAL, type Warm } from '../src/capture/web-warm.ts';
import { Store } from '../src/store.ts';
import { Lanes } from '../src/lanes.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'avec-warm-'));
const KEY = webSubjectKey('Home', 'desktop');

// A dev server in miniature: the page listens on /hmr and applies what comes, logging the line Vite logs; "reload"
// makes it load again, "error" shows Vite's error overlay.
const page = `<!doctype html><html><head><style>body{margin:0}h1{margin:0;height:40px;background:red}</style></head><body><h1 id="title">Live</h1><script>
new EventSource('/hmr').onmessage = (e) => {
  if (e.data === 'reload') return location.reload();
  if (e.data === 'error') return document.body.append(document.createElement('vite-error-overlay'));
  if (e.data === 'hang') for (;;) {}
  document.querySelector('h1').style.background = e.data;
  console.log('[vite] hot updated: /index.html');
};
</script></body></html>`;

test('a web lane with hot reload keeps what is in view open, shoots it after the HMR update without loading it again, and takes it cold when it cannot be trusted', { skip: !existsSync(chromium.executablePath()) }, async () => {
  const root = temp(), home = temp();
  let loads = 0;
  const streams = new Set<ServerResponse>();
  const server = createServer((req, res) => {
    if (req.url === '/hmr') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': open\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return; }
    loads++;
    res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const push = async (data: string) => { for (const s of streams) s.write(`data: ${data}\n\n`); await new Promise((r) => setTimeout(r, 300)); };
  const map: ScreenMap = { version: 1, app: { appearances: ['light'], name: 'Web', web: { origin } }, screens: [{ id: 'Home', title: 'Home', source: 'index.html', states: [{ id: 'desktop', title: 'Desktop', web: { path: '/', viewport: { width: 800, height: 600 }, ready: '#title' } }] }], transitions: [], flows: [] };
  const store = new Store(home), lanes = new Lanes(store), pages = new WarmPages(() => chromium.launch({ headless: true }));
  const warm = { pages, keep: new Set([KEY]) };
  const edit = (text: string) => { writeFileSync(join(root, 'index.html'), text); lanes.syncVersion(lane); return store.state.laneVersions[lane.id]!.at(-1)!; };
  execFileSync('git', ['init', '-q', '-b', 'main', root]); writeFileSync(join(root, 'index.html'), 'red');
  mkdirSync(join(root, '.avec'), { recursive: true }); writeFileSync(join(root, '.avec/map.json'), JSON.stringify(map));
  const lane = lanes.register(root, 'p_local');
  try {
    // The first version is taken cold and its page kept.
    assert.equal((await captureWeb(store, lane, origin, store.state.laneVersions[lane.id]!.at(-1)!, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 1);
    assert.equal(pages.count(lane.id), 1);

    // The change is saved, the update reaches the open page: the next version's still is taken from it, with no load.
    const second = edit('blue');
    await push('blue');
    const open = pages.get(lane.id, KEY)!;
    assert.equal(open.lines.length, 1, 'the update reached the open page');
    assert.equal((await captureWeb(store, lane, origin, second, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(open.tree, store.state.versions[second]!.tree, 'its still is of that version');
    assert.equal(loads, 1, 'the warm page was not loaded again');
    const frame = Object.values(store.state.frames).filter((f) => f.versionId === second).at(-1)!;
    assert.ok(frame.change && frame.change.ratio > 0, 'the still shows the update');

    // An update that comes late (after `LANDED_MS`) is not waited for: taken cold, so the still never shows the version
    // before. And its line, once it comes, does not count for the version after: that one is cold too.
    const late = edit('late');
    assert.equal((await captureWeb(store, lane, origin, late, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 2, 'no update came: taken cold');
    const lateUpdate = edit('late again');
    await push('green');
    const after = edit('after the late update');
    assert.ok(lateUpdate);
    assert.equal((await captureWeb(store, lane, origin, after, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 3, 'an update from before the save is not this version\'s');

    // A page whose script hangs does not hold up the capture (nor every project's after it): closed, taken cold.
    const hang = edit('hang');
    await push('hang');
    const t = Date.now();
    assert.equal((await captureWeb(store, lane, origin, hang, undefined, undefined, undefined, warm)).frames, 1);
    assert.ok(Date.now() - t < 20_000, 'it was not waited on');
    assert.equal(loads, 4, 'taken cold');
    assert.equal(pages.count(lane.id), 1, 'and kept anew');

    // A page that loaded itself again has lost its steps: taken cold, and kept anew.
    const third = edit('reload');
    await push('reload');
    assert.equal((await captureWeb(store, lane, origin, third, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 6, 'its own reload, then the cold load');
    assert.equal(pages.count(lane.id), 1);

    // A page showing the dev server's error is taken cold too.
    const fourth = edit('error');
    await push('error');
    assert.equal((await captureWeb(store, lane, origin, fourth, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 7);

    // Out of view, a page still open and trusted is used; once let go (hot reload off, preview stopped), it is cold
    // and nothing is kept.
    const fifth = edit('out of view');
    await push('out of view');
    assert.equal((await captureWeb(store, lane, origin, fifth, undefined, undefined, undefined, { pages, keep: new Set() })).frames, 1);
    assert.equal(loads, 7);
    // Guarded since (asked just before keeping): the page is used for nothing and nothing new is kept open.
    let allowed = false;
    const guarded = { pages, keep: new Set([KEY]), allowed: () => allowed };
    pages.dropLane(lane.id);
    const sixthGuarded = edit('guarded');
    assert.equal((await captureWeb(store, lane, origin, sixthGuarded, undefined, undefined, undefined, guarded)).frames, 1);
    assert.equal(loads, 8);
    assert.equal(pages.count(lane.id), 0, 'nothing kept while guarded');
    allowed = true;
    const sixth = edit('let go');
    assert.equal((await captureWeb(store, lane, origin, sixth, undefined, undefined, undefined, { pages, keep: new Set() })).frames, 1);
    assert.equal(loads, 9);
    assert.equal(pages.count(lane.id), 0);
  } finally {
    await pages.close();
    store.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
  }
});

/** A page and context that only record what is asked of them. */
function fake(url = 'http://127.0.0.1:1/') {
  const closed = { value: false };
  const listeners: Record<string, ((arg: any) => void)[]> = {};
  const page = { url: () => url, isClosed: () => closed.value, on: (event: string, fn: (arg: any) => void) => { (listeners[event] ??= []).push(fn); }, locator: () => ({ count: async () => 0 }) };
  const context = { close: async () => { closed.value = true; } };
  const stopped = { value: false };
  return { page: page as any, context: context as any, requests: { stop() { stopped.value = true; }, inFlight: () => 0, lastSettled: () => 0 }, closed, stopped, emit: (event: string, arg?: any) => listeners[event]?.forEach((fn) => fn(arg)) };
}

test('warm pages are capped per project and across projects, the least recently used closed first', async () => {
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const made = Array.from({ length: MAX_WARM_PAGES + 2 }, () => fake());
  made.forEach((f, i) => pages.keep('lane_a', `k${i}`, 'sig', f.context, f.page, f.requests, 't'));
  assert.equal(pages.count('lane_a'), MAX_WARM_PAGES);
  assert.equal(made.filter((f) => f.closed.value).length, 2);
  assert.ok(made[0]!.closed.value && made[1]!.closed.value, 'the two oldest');
  const b = fake();
  pages.keep('lane_b', 'k0', 'sig', b.context, b.page, b.requests, 't');
  assert.equal(pages.count('lane_a'), MAX_WARM_PAGES, 'another project has its own pages');
  for (let i = 0; i < MAX_WARM_TOTAL; i++) { const f = fake(); pages.keep(`lane_${i % 3}`, `x${i}`, 'sig', f.context, f.page, f.requests, 't'); }
  assert.equal(pages.count(), MAX_WARM_TOTAL, 'no more than this across projects');
  assert.ok(made.every((f) => f.closed.value) && b.closed.value, 'the oldest closed first');
  // Kept again under the same subject: the page before is closed and stops listening.
  const again = fake();
  pages.keep('lane_0', 'x0', 'sig', again.context, again.page, again.requests, 't');
  const next = fake();
  pages.keep('lane_0', 'x0', 'sig', next.context, next.page, next.requests, 't');
  assert.ok(again.closed.value && again.stopped.value);
});

test('a warm page counts an update only after the change was saved, waits for the lines to go quiet, and gives up without one', async () => {
  const root = temp();
  writeFileSync(join(root, 'App.jsx'), 'x');
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const f = fake();
  const warm: Warm = pages.keep('lane_a', 'k', 'sig', f.context, f.page, f.requests, 't');
  const line = () => f.emit('console', { text: () => '[vite] hot updated: /src/App.jsx' });
  try {
    assert.equal(await landed(warm, root, []), true, 'nothing it could show changed: no wait');
    let t = Date.now();
    assert.equal(await landed(warm, root, ['App.jsx'], 150), false, 'nothing came: cold');
    assert.ok(Date.now() - t >= 140);
    line();
    await new Promise((r) => setTimeout(r, 30));
    writeFileSync(join(root, 'App.jsx'), 'y');
    assert.equal(await landed(warm, root, ['App.jsx'], 150), false, 'a line from before the save is not this change\'s');
    setTimeout(line, 50); setTimeout(line, 200);
    t = Date.now();
    assert.equal(await landed(warm, root, ['App.jsx'], 2_000, 250), true);
    assert.ok(Date.now() - t >= 440 && Date.now() - t < 1_500, 'until the second line had been quiet for the settle');
    assert.equal(await landed(warm, root, ['Gone.jsx'], 150), false, 'a file gone: cold');
    f.emit('console', { text: () => 'something else' });
    assert.equal(warm.lines.length, 3, 'other console lines do not count');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('on Vite only the changed files a page loaded matter; elsewhere every changed file but the map and notes', () => {
  const vite = { modules: new Set(['/@vite/client', '/', '/src/main.tsx', '/src/App.tsx', '/src/index.css', '/@fs/repo/packages/ui/Button.tsx']) };
  assert.deepEqual(relevant(vite, '/repo', ['web/src/App.tsx', 'src/Other.tsx', 'src/index.css', 'packages/ui/Button.tsx', 'README.md']), ['web/src/App.tsx', 'src/index.css', 'packages/ui/Button.tsx']);
  assert.deepEqual(relevant({ modules: new Set(['/_next/static/chunks/main.js']) }, '/repo', ['app/page.tsx', '.avec/map.json', 'NOTES.md']), ['app/page.tsx']);
});

test('a bounded wait drops the page and gives up when the page does not answer', async () => {
  let dropped = false;
  await assert.rejects(bounded(50, () => { dropped = true; }, () => new Promise(() => {})), /did not answer/);
  assert.ok(dropped);
  assert.equal(await bounded(1_000, () => { throw new Error('not dropped'); }, async () => 1), 1);
});
