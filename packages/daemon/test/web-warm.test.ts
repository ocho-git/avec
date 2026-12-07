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
import { WarmPages, landed, MAX_WARM_PAGES, type Warm } from '../src/capture/web-warm.ts';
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

    // The update reaches the open page: the next version's still is taken from it, with no load.
    await push('blue');
    const second = edit('blue');
    const open = pages.get(lane.id, KEY)!;
    for (let i = 0; i < 100 && open.updates <= open.shown; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(open.updates > open.shown, 'the update reached the open page');
    assert.equal((await captureWeb(store, lane, origin, second, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(open.shown, open.updates, 'its still shows that update');
    assert.equal(loads, 1, 'the warm page was not loaded again');
    const frame = Object.values(store.state.frames).filter((f) => f.versionId === second).at(-1)!;
    assert.ok(frame.change && frame.change.ratio > 0, 'the still shows the update');

    // A page that loaded itself again has lost its steps: taken cold, and kept anew.
    await push('reload');
    const third = edit('reload');
    assert.equal((await captureWeb(store, lane, origin, third, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 3, 'its own reload, then the cold load');
    assert.equal(pages.count(lane.id), 1);

    // A page showing the dev server's error is taken cold too.
    await push('error');
    const fourth = edit('error');
    assert.equal((await captureWeb(store, lane, origin, fourth, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 4);

    // Out of view, a page still open and trusted is used; once let go (hot reload off, preview stopped), it is cold
    // and nothing is kept.
    const fifth = edit('out of view');
    assert.equal((await captureWeb(store, lane, origin, fifth, undefined, undefined, undefined, { pages, keep: new Set() })).frames, 1);
    assert.equal(loads, 4);
    // Guarded since (asked just before keeping): the page is used for nothing and nothing new is kept open.
    let allowed = false;
    const guarded = { pages, keep: new Set([KEY]), allowed: () => allowed };
    pages.dropLane(lane.id);
    const sixthGuarded = edit('guarded');
    assert.equal((await captureWeb(store, lane, origin, sixthGuarded, undefined, undefined, undefined, guarded)).frames, 1);
    assert.equal(loads, 5);
    assert.equal(pages.count(lane.id), 0, 'nothing kept while guarded');
    allowed = true;
    const sixth = edit('let go');
    assert.equal((await captureWeb(store, lane, origin, sixth, undefined, undefined, undefined, { pages, keep: new Set() })).frames, 1);
    assert.equal(loads, 6);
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
  return { page: page as any, context: context as any, requests: { stop() {}, inFlight: () => 0, lastSettled: () => 0 }, closed, emit: (event: string, arg?: any) => listeners[event]?.forEach((fn) => fn(arg)) };
}

test('warm pages are capped per project, the least recently used closed first', async () => {
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const made = Array.from({ length: MAX_WARM_PAGES + 2 }, () => fake());
  made.forEach((f, i) => pages.keep('lane_a', `k${i}`, 'sig', f.context, f.page, f.requests));
  assert.equal(pages.count('lane_a'), MAX_WARM_PAGES);
  assert.equal(made.filter((f) => f.closed.value).length, 2);
  assert.ok(made[0]!.closed.value && made[1]!.closed.value, 'the two oldest');
  pages.keep('lane_b', 'k0', 'sig', fake().context, fake().page, fake().requests);
  assert.equal(pages.count('lane_a'), MAX_WARM_PAGES, 'another project has its own pages');
});

test('a warm page waits for its HMR line, or gives up after the time given', async () => {
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const f = fake();
  const warm: Warm = pages.keep('lane_a', 'k', 'sig', f.context, f.page, f.requests);
  let t = Date.now();
  await landed(warm, 150);
  assert.ok(Date.now() - t >= 140, 'nothing came: waited the time given');
  setTimeout(() => f.emit('console', { text: () => '[vite] hot updated: /src/App.jsx' }), 50);
  t = Date.now();
  await landed(warm, 2_000);
  assert.ok(Date.now() - t < 1_000, 'the line ended the wait');
  pages.shot(warm);
  assert.equal(warm.shown, warm.updates);
  f.emit('console', { text: () => 'something else' });
  assert.equal(warm.updates, 1, 'other console lines do not count');
});
