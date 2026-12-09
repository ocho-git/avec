import test from 'node:test';
// These tests are about what is kept warm and what is taken cold, not priority (priority.test.ts): Chromium lowered
// to the efficiency cores misses a page's own deadline on a busy Mac.
process.env.AVEC_PRIORITY = 'normal';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';
import type { Lane, ScreenMap } from '@avec/protocol';
import { captureWeb } from '../src/capture/web.ts';
import { browserProcesses, closeBrowser, launchTracked } from '../src/capture/web-warm.ts';
import { webSubjectKey } from '../src/capture/web-budget.ts';
import { WarmPages, landed, relevant, bounded, warmLaneStays, MAX_WARM_PAGES, MAX_WARM_TOTAL, WARM_IDLE_MS, type Warm } from '../src/capture/web-warm.ts';
import { WebProjects } from '../src/web.ts';
import { Store } from '../src/store.ts';
import { Lanes } from '../src/lanes.ts';

const saveMap = (dir: string, map: ScreenMap) => { mkdirSync(join(dir, '.avec'), { recursive: true }); writeFileSync(join(dir, '.avec/map.json'), JSON.stringify(map)); };
const temp = () => mkdtempSync(join(tmpdir(), 'avec-warm-'));
const KEY = webSubjectKey('Home', 'desktop');

// A dev server in miniature: the page listens on /hmr and applies what comes, logging the line Vite logs; "reload"
// makes it load again, "error" shows Vite's error overlay, "hang" loops forever at once and "hang on the shot" once the
// still is being taken (on `document.fonts.ready`).
const page = `<!doctype html><html><head><style>body{margin:0}h1{margin:0;height:40px;background:red}</style></head><body><h1 id="title">Live</h1><script>
Object.defineProperty(document.fonts, 'ready', { get() { if (window.hangOnShot) for (;;) {} return Promise.resolve(document.fonts); } });
new EventSource('/hmr').onmessage = (e) => {
  if (e.data === 'reload') return location.reload();
  if (e.data === 'error') return document.body.append(document.createElement('vite-error-overlay'));
  if (e.data === 'hang') for (;;) {}
  if (e.data === 'hang on the shot') window.hangOnShot = true;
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
  // At least 300 ms, and until the open page logged the update (up to 3 s): a busy Mac runs the page slowly.
  const push = async (data: string) => {
    const open = pages.get(lane.id, KEY), before = open?.lines.length ?? 0;
    for (const s of streams) s.write(`data: ${data}\n\n`);
    const until = Date.now() + 3000;
    await new Promise((r) => setTimeout(r, 300));
    while (open && open.lines.length === before && Date.now() < until && !/hang|error/.test(data)) await new Promise((r) => setTimeout(r, 50));
  };
  const map: ScreenMap = { version: 1, app: { appearances: ['light'], name: 'Web', web: { origin } }, screens: [{ id: 'Home', title: 'Home', source: 'index.html', states: [{ id: 'desktop', title: 'Desktop', web: { path: '/', viewport: { width: 800, height: 600 }, ready: '#title', timeoutMs: 4_000 } }] }], transitions: [], flows: [] };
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

    // A page that loaded itself again has lost its steps: taken cold, and kept anew.
    const third = edit('reload');
    await push('reload');
    assert.equal((await captureWeb(store, lane, origin, third, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 5, 'its own reload, then the cold load');
    assert.equal(pages.count(lane.id), 1);

    // A page showing the dev server's error is taken cold too.
    const fourth = edit('error');
    await push('error');
    assert.equal((await captureWeb(store, lane, origin, fourth, undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 6);

    // Out of view, a page still open and trusted is used; once let go (hot reload off, preview stopped), it is cold
    // and nothing is kept.
    const fifth = edit('out of view');
    await push('out of view');
    assert.equal((await captureWeb(store, lane, origin, fifth, undefined, undefined, undefined, { pages, keep: new Set() })).frames, 1);
    assert.equal(loads, 6);
    // Guarded since (asked just before keeping): the page is used for nothing and nothing new is kept open.
    let allowed = false;
    const guarded = { pages, keep: new Set([KEY]), allowed: () => allowed };
    pages.dropLane(lane.id);
    const sixthGuarded = edit('guarded');
    assert.equal((await captureWeb(store, lane, origin, sixthGuarded, undefined, undefined, undefined, guarded)).frames, 1);
    assert.equal(loads, 7);
    assert.equal(pages.count(lane.id), 0, 'nothing kept while guarded');
    allowed = true;
    const sixth = edit('let go');
    assert.equal((await captureWeb(store, lane, origin, sixth, undefined, undefined, undefined, { pages, keep: new Set() })).frames, 1);
    assert.equal(loads, 8);
    assert.equal(pages.count(lane.id), 0);

    // Kept again, then a page whose script hangs while its still is taken: the cold page's deadline closes it, the
    // capture goes on cold, and the subject is not kept open again for a while.
    assert.equal((await captureWeb(store, lane, origin, edit('kept again'), undefined, undefined, undefined, warm)).frames, 1);
    assert.equal(loads, 9);
    assert.equal(pages.count(lane.id), 1);
    const onShot = edit('hang on the shot');
    await push('hang on the shot');
    let t = Date.now();
    assert.equal((await captureWeb(store, lane, origin, onShot, undefined, undefined, undefined, warm)).frames, 1);
    assert.ok(Date.now() - t < 15_000, 'it was not waited on');
    assert.equal(loads, 10, 'taken cold');
    assert.equal(pages.count(lane.id), 0, 'not kept again while it backs off');
    assert.equal(pages.mayKeep(lane.id, KEY), false);

    // A page whose script hangs when it is checked does not hold up the capture (nor every project's after it).
    const other = new WarmPages(() => chromium.launch({ headless: true }));
    try {
      const warm2 = { pages: other, keep: new Set([KEY]) };
      assert.equal((await captureWeb(store, lane, origin, edit('kept elsewhere'), undefined, undefined, undefined, warm2)).frames, 1);
      assert.equal(other.count(lane.id), 1);
      const hang = edit('hang');
      await push('hang');
      t = Date.now();
      assert.equal((await captureWeb(store, lane, origin, hang, undefined, undefined, undefined, warm2)).frames, 1);
      assert.ok(Date.now() - t < 20_000, 'it was not waited on');
      assert.equal(loads, 12, 'taken cold');
      assert.equal(other.count(lane.id), 0);
    } finally { await other.close(); }
  } finally {
    server.closeAllConnections(); server.close();
    await pages.close();
    store.close();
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

test('a page is not trusted when what changed cannot be told: the diff failed, or on Vite a stylesheet, HTML or config it never loaded by that path', async () => {
  const vite = { modules: new Set(['/@vite/client', '/src/main.tsx', '/src/App.tsx', '/src/index.css']) };
  assert.equal(relevant(vite, '/repo', undefined), undefined, 'the diff failed');
  for (const file of ['src/partial.css', 'src/theme.scss', 'index.html', 'tailwind.config.js', 'postcss.config.cjs', 'vite.config.ts', 'package.json', '.env.local'])
    assert.equal(relevant(vite, '/repo', [file]), undefined, file);
  assert.deepEqual(relevant(vite, '/repo', ['src/index.css', 'src/Other.tsx']), ['src/index.css'], 'a module it never loaded is not shown');
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const f = fake();
  assert.equal(await landed(pages.keep('lane_a', 'k', 'sig', f.context, f.page, f.requests, 't'), '/repo', undefined, 50), false);
});

test('a line from before the page\'s last still never counts, even when the files kept older save times', async () => {
  const root = temp();
  writeFileSync(join(root, 'App.jsx'), 'x');
  utimesSync(join(root, 'App.jsx'), new Date(2000, 0, 1), new Date(2000, 0, 1));
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const f = fake();
  const warm = pages.keep('lane_a', 'k', 'sig', f.context, f.page, f.requests, 't');
  try {
    f.emit('console', { text: () => '[vite] hot updated: /src/App.jsx' });
    await new Promise((r) => setTimeout(r, 10));
    pages.shot(warm, 't2');
    assert.equal(await landed(warm, root, ['App.jsx'], 150), false, 'the line came before the last still');
    setTimeout(() => f.emit('console', { text: () => '[vite] hot updated: /src/App.jsx' }), 20);
    assert.equal(await landed(warm, root, ['App.jsx'], 1_000, 50), true, 'one after it does');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dropping a page closes only that page: one kept since under the same subject stays; a page that hung backs off', () => {
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const a = fake(), b = fake();
  const first = pages.keep('lane_a', 'k', 'sig', a.context, a.page, a.requests, 't');
  const second = pages.keep('lane_a', 'k', 'sig', b.context, b.page, b.requests, 't');
  pages.drop('lane_a', 'k', first);
  assert.equal(pages.get('lane_a', 'k'), second, 'the newer page stays');
  assert.equal(b.closed.value, false);
  assert.equal(pages.mayKeep('lane_a', 'k'), true);
  pages.hung('lane_a', 'k', second);
  assert.equal(pages.count('lane_a'), 0);
  assert.equal(pages.mayKeep('lane_a', 'k'), false, 'backing off');
  assert.equal(pages.mayKeep('lane_a', 'other'), true, 'only that subject');
});

test('a project\'s warm pages close when nobody had it in view for three minutes, it retired, or its preview stopped', () => {
  const now = 1_000_000_000;
  const lane = {};
  assert.equal(warmLaneStays(lane, true, now - 60_000, now), true, 'in view a minute ago');
  assert.equal(warmLaneStays(lane, true, now - WARM_IDLE_MS, now), false, 'nobody for three minutes');
  assert.equal(warmLaneStays(lane, true, undefined, now), false, 'never said');
  assert.equal(warmLaneStays({ retiredAt: now - 1 }, true, now, now), false, 'retired');
  assert.equal(warmLaneStays(undefined, true, now, now), false, 'gone');
  assert.equal(warmLaneStays(lane, false, now, now), false, 'its preview stopped');
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const a = fake(), b = fake();
  pages.keep('lane_a', 'k', 'sig', a.context, a.page, a.requests, 't');
  pages.keep('lane_b', 'k', 'sig', b.context, b.page, b.requests, 't');
  pages.sweep((laneId) => laneId === 'lane_b');
  assert.ok(a.closed.value && a.stopped.value && !b.closed.value);
  assert.deepEqual(pages.lanes(), ['lane_b']);
});

test('a preview whose own server exits by itself says so, and its warm pages close', async () => {
  const root = temp(), home = temp(), reserve = createServer();
  reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = (reserve.address() as { port: number }).port; await new Promise<void>((ok) => reserve.close(() => ok()));
  writeFileSync(join(root, 'server.mjs'), `import {createServer} from 'node:http';createServer((req,res)=>{res.end('ok');if(req.url==='/quit')setTimeout(()=>process.exit(0),20);}).listen(${port},'127.0.0.1');`);
  const map: ScreenMap = { version: 1, app: { appearances: ['light'], name: 'Web', web: { origin: `http://127.0.0.1:${port}`, command: [process.execPath, 'server.mjs'] } }, screens: [], transitions: [], flows: [] };
  saveMap(root, map);
  const lane: Lane = { id: 'lane_exits', repoRoot: root, title: 'Exits', branch: 'main', platform: 'web', owner: 'local', createdAt: 1 };
  const runtime = new WebProjects(home, () => ['http://127.0.0.1:4747']);
  const pages = new WarmPages(async () => { throw new Error('no browser in this test'); });
  const f = fake();
  pages.keep(lane.id, 'k', 'sig', f.context, f.page, f.requests, 't');
  const exited = new Promise<string>((ok) => { runtime.onServerExit = (laneId) => { pages.dropLane(laneId); ok(laneId); }; });
  try {
    await runtime.start(lane);
    await fetch(`http://127.0.0.1:${port}/quit`).catch(() => {});
    assert.equal(await exited, lane.id);
    assert.equal(pages.count(lane.id), 0);
    assert.ok(f.closed.value);
  } finally { await runtime.close(); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test('a browser whose close never ends is killed, so neither a round nor a test waits on it forever', { skip: !existsSync(chromium.executablePath()) }, async () => {
  const browser = await launchTracked(() => chromium.launch({ headless: true }));
  const disconnected = new Promise<void>((resolve) => browser.on('disconnected', () => resolve()));
  // A close that hangs: the real one is never called.
  browser.close = () => new Promise<void>(() => {});
  const started = Date.now();
  await closeBrowser(browser, 300);
  assert.ok(Date.now() - started < 3000);
  await disconnected;
  assert.equal(browser.isConnected(), false);
  // What ran below it went too (they held its pipe open, so a call on it waited forever): calls fail at once.
  const answer = await Promise.race([browser.newContext().then(() => 'opened', () => 'failed'), new Promise((r) => setTimeout(() => r('waited'), 5000))]);
  assert.equal(answer, 'failed');
});

test('warm pages, once closed, start no browser again', async () => {
  let launched = 0;
  const pages = new WarmPages(async () => { launched++; throw new Error('no browser in this test'); });
  await pages.close();
  await assert.rejects(pages.browser());
  assert.equal(launched, 0);
});

test('killing a browser never touches a process that is not still its own', { skip: !existsSync(chromium.executablePath()) }, async () => {
  const browser = await launchTracked(() => chromium.launch({ headless: true }));
  const pids = browserProcesses(browser);
  assert.ok(pids.length >= 1);
  await browser.close();
  // Gone: its ids may be reused by anything. A sleeping process stands in for one that got such an id.
  const { spawn } = await import('node:child_process');
  const stranger = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
  const { killBrowser: kill } = await import('../src/capture/web-warm.ts');
  (pids as number[]).splice(0, pids.length, stranger.pid!);
  await kill(browser);
  assert.doesNotThrow(() => process.kill(stranger.pid!, 0), 'not Chromium: left alone');
  stranger.kill('SIGKILL');
});

test('a browser that died by itself, its helpers still holding the pipe, is ended with them: calls on it fail', { skip: !existsSync(chromium.executablePath()) }, async () => {
  const browser = await launchTracked(() => chromium.launch({ headless: true }));
  await (await browser.newContext()).newPage();
  const [leader] = browserProcesses(browser);
  const helpers = () => execFileSync('/bin/ps', ['-A', '-o', 'pid=,pgid=']).toString().split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter(([pid, pgid]) => pgid === leader && pid !== leader).length;
  assert.ok(helpers() > 0, 'helpers run in the browser’s group');
  process.kill(leader!, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 300));
  const { killBrowser: kill } = await import('../src/capture/web-warm.ts');
  await kill(browser);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(helpers(), 0, 'no helper left');
  const answer = await Promise.race([browser.newContext().then(() => 'opened', () => 'failed'), new Promise((r) => setTimeout(() => r('waited'), 5000))]);
  assert.equal(answer, 'failed');
});

test('only Playwright’s own Chromium is taken for the browser: not a project process whose path says "chrom"', { skip: !existsSync(chromium.executablePath()) }, async () => {
  const { mkdtempSync: temp, symlinkSync } = await import('node:fs');
  const dir = join(temp(join(tmpdir(), 'avec-chromebar-')), 'chromebar');
  mkdirSync(dir);
  symlinkSync('/bin/sleep', join(dir, 'chrome-headless-shell'));
  const { spawn } = await import('node:child_process');
  // A project's own process, started by the daemon, leading its own group, with "chrom" all over its path.
  const project = spawn(join(dir, 'chrome-headless-shell'), ['30'], { detached: true, stdio: 'ignore' });
  try {
    const browser = await launchTracked(() => chromium.launch({ headless: true }));
    try {
      assert.equal(browserProcesses(browser).length, 1, 'the browser alone');
      assert.notEqual(browserProcesses(browser)[0], project.pid);
    } finally { await closeBrowser(browser); }
    assert.doesNotThrow(() => process.kill(project.pid!, 0), 'left alone');
  } finally { project.kill('SIGKILL'); }
});

test('a lift and a lower asked one after the other apply in that order: the browser ends lowered', { skip: !existsSync(chromium.executablePath()) || process.platform !== 'darwin' }, async () => {
  const prior = process.env.AVEC_PRIORITY;
  delete process.env.AVEC_PRIORITY;
  const { setBrowserPriority } = await import('../src/capture/web-warm.ts');
  const { priorityOf } = await import('../src/priority.ts');
  const browser = await launchTracked(() => chromium.launch({ headless: true }));
  try {
    const [leader] = browserProcesses(browser);
    const lift = setBrowserPriority(browser, 'normal');
    const lower = setBrowserPriority(browser, 'background');
    await Promise.all([lift, lower]);
    assert.equal(await priorityOf(leader!), 4);
  } finally { await closeBrowser(browser); process.env.AVEC_PRIORITY = prior ?? 'normal'; }
});
