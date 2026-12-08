// Hot reload in the preview host: both gates come before every launch and every reload, a change to what a type
// stores builds instead, and each reload ends as reloaded, did not compile, or needs a build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { subjectKey, type Actor, type Lane, type ScreenMap } from '@avec/protocol';
import { xcodePath, CHOSEN_MS, hintKeys, HOT_RELOAD_DEFAULT, HOT_SETTINGS, HotHosts, type HotOptions, IN_VIEW_MS, liveRects, MAX_CHOSEN, MAX_PAGES_PER_PERSON, MAX_ROOM_PAGES, RELOAD_MAX_FILES, RELOAD_MAX_MS, RELOAD_SLOW_RUNS, theGate } from '../src/capture/hot.ts';
import { buildPreviews, catchUp, exactSoon, exactStills, launchHot, OVERTAKEN, RELOAD_WAITS, reloadPreviews } from '../src/capture/hot-previews.ts';
import { WebSocket } from 'ws';
import { drawSizes, IPHONE_SIZES, otherSizes, ownSize } from '../src/capture/sizes.ts';
import { markEnded, Queue } from '../src/capture/simulator.ts';
import { DuoGroup, DUO_POSTURES, type DuoDevices } from '../src/capture/duo.ts';
import { duoKey } from '../src/capture/hot.ts';
import sharp from 'sharp';
import { Lanes } from '../src/lanes.ts';
import { Runs } from '../src/runs.ts';
import { startDaemon } from '../src/server.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-hot-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8' }).trim();
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 150 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok(), what); };
const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
const anna: Actor = { kind: 'person', id: 'p_anna', name: 'Anna' };

const view = 'import SwiftUI\nstruct Home: View {\n    let title: String\n    var body: some View { Text(title) }\n}\n';
const map: ScreenMap = { version: 1, app: { name: 'App', project: 'App.xcodeproj', scheme: 'App', previewHost: { scheme: 'AppPreviewHost', bundleId: 'com.example.host' } }, screens: [], transitions: [], flows: [] } as unknown as ScreenMap;

function repo() {
  const root = temp('repo');
  sh(root, 'git', 'init', '-q', '-b', 'main'); sh(root, 'git', 'config', 'user.email', 't@l'); sh(root, 'git', 'config', 'user.name', 'T');
  mkdirSync(join(root, '.avec', 'host'), { recursive: true });
  writeFileSync(join(root, '.avec', 'host', 'PreviewHostApp.swift'), '// host\n.onReceive(NotificationCenter.default.publisher(for: Notification.Name("INJECTION_BUNDLE_NOTIFICATION")))\n');
  writeFileSync(join(root, 'Home.swift'), view);
  writeFileSync(join(root, 'Other.swift'), 'func other() -> Int { 1 }\n');
  sh(root, 'git', 'add', '-A'); sh(root, 'git', 'commit', '-q', '-m', 'First');
  return root;
}
const treeOf = (root: string) => { const index = join(root, '.git', 'avec-test-index'); rmSync(index, { force: true }); const env = { ...process.env, GIT_INDEX_FILE: index }; execFileSync('git', ['add', '-A'], { cwd: root, env }); return execFileSync('git', ['write-tree'], { cwd: root, env, encoding: 'utf8' }).trim(); };

/**
 * A simulator and a preview host that does what Avec's library does: takes request files and answers in the log.
 * `outcome` says how each file's reload ends.
 */
function fakeSimulator(outcome: (file: string) => 'reloaded' | 'error' | 'needsRebuild' | 'crash' | 'dies' = () => 'reloaded') {
  const calls: string[][] = [];
  const opened: string[] = [];
  /** Each reload request's files, in order. */
  const requested: string[][] = [];
  // `behind`: another app is in front, and iOS has suspended the host: it reads nothing until brought forward.
  let alive = false, behind = false, env: Record<string, string> = {};
  const timer = setInterval(() => {
    const requests = env.SIMCTL_CHILD_AVEC_RELOAD_REQUESTS, log = env.SIMCTL_CHILD_AVEC_RELOAD_LOG;
    if (!alive || behind || !requests || !existsSync(requests)) return;
    for (const name of readdirSync(requests).filter((n) => n.endsWith('.open'))) {
      const link = readFileSync(join(requests, name), 'utf8');
      opened.push(link);
      rmSync(join(requests, name));
      // A preview named Map has a map on it, which the host reports as live content.
      writeFileSync(join(requests, name.replace('.open', '.opened')), link.includes('name=Map') ? JSON.stringify({ live: [{ x: 0, y: 100, width: 402, height: 300 }, { x: 'no' }] }) : '');
    }
    // What the host file's AvecSizes does: each asked picture as <n>.png and <n>.json, a line each, then done.
    for (const name of readdirSync(requests).filter((n) => n.endsWith('.sizes'))) {
      const ask = JSON.parse(readFileSync(join(requests, name), 'utf8')) as { out: string; pictures: { file: string; name: string; width: number; height: number; dark: boolean; whole?: boolean }[] };
      rmSync(join(requests, name));
      mkdirSync(ask.out, { recursive: true });
      const log = join(ask.out, 'pictures.jsonl');
      ask.pictures.forEach((p, n) => {
        if (p.name === 'Stop') { alive = false; return; }
        if (p.name === 'Missing') { appendFileSync(log, JSON.stringify({ n, problem: `no preview ${p.name} in ${p.file}` }) + '\n'); return; }
        writeFileSync(join(ask.out, `${n}.png`), picture(p.width, p.height, p.dark));
        writeFileSync(join(ask.out, `${n}.json`), JSON.stringify([{ type: 'Application', frame: { x: 0, y: 0, width: p.width, height: p.height }, children: [{ type: 'Button', AXUniqueId: 'Home.menuButton', AXLabel: 'Menu', frame: { x: 16, y: 70, width: 44, height: 44 }, children: [] }] }]));
        // `Tall` scrolls and its scroll view grows (drawn whole when asked); `Sheet` scrolls inside a sheet, which does not.
        const said = p.name === 'Tall' && p.whole ? { tall: { top: 100, bottom: 34, height: p.height } } : p.name === 'Sheet' && p.whole ? { first: true } : {};
        appendFileSync(log, JSON.stringify({ n, ...said }) + '\n');
      });
      if (alive) appendFileSync(log, JSON.stringify({ done: true }) + '\n');
    }
    // As the engine does: every file of a request compiled first, then one library loaded; a file that does not
    // compile loads nothing.
    for (const name of readdirSync(requests).filter((n) => n.endsWith('.request')).sort()) {
      const files = readFileSync(join(requests, name), 'utf8').split('\n');
      rmSync(join(requests, name));
      requested.push(files);
      const request = name.replace('.request', '');
      const file = files.join('\n');
      const say = (event: string, detail?: string) => appendFileSync(log!, JSON.stringify({ t: Date.now() / 1000, event, request, file, ...(detail ? { detail } : {}) }) + '\n');
      say('begin');
      const ends = files.map(outcome);
      const broken = files.find((f, n) => ends[n] === 'error');
      const end = broken ? 'error' : ends.find((e) => e !== 'reloaded') ?? 'reloaded';
      if (end === 'reloaded') { say('compiled'); say('reloaded'); }
      if (end === 'error') { say('failed'); say('error', `${broken}:3:5: error: cannot find 'titel' in scope`); }
      if (end === 'needsRebuild') say('needsRebuild', 'Size of type changed');
      if (end === 'crash') { say('reloaded'); alive = false; }
      // Stops while redrawing, before the engine says it has finished.
      if (end === 'dies') { say('reloaded'); alive = false; continue; }
      say('finished');
    }
  }, 10);
  timer.unref();
  const sim = {
    udid: 'SIM-1',
    calls,
    opened,
    requested,
    get alive() { return alive; },
    kill() { alive = false; },
    away() { behind = true; },
    async simctl(...args: string[]) {
      calls.push(args);
      if (args[0] === 'launch') behind = false;
      if (args[0] === 'ui' && args.length === 3) return { stdout: 'light', stderr: '' };
      if (args[0] === 'spawn') return { stdout: alive ? 'UIKitApplication:com.example.host[1234]' : 'UIKitApplication:com.apple.springboard', stderr: '' };
      if (args[0] === 'terminate') alive = false;
      return { stdout: '', stderr: '' };
    },
    async simctlWith(e: Record<string, string>, ...args: string[]) {
      calls.push(args);
      env = e;
      if (args[0] === 'launch') { alive = true; behind = false; if (e.SIMCTL_CHILD_AVEC_RELOAD_LOG) appendFileSync(e.SIMCTL_CHILD_AVEC_RELOAD_LOG, JSON.stringify({ t: Date.now() / 1000, event: 'started' }) + '\n'); }
      return { stdout: '', stderr: '' };
    },
    async install() { calls.push(['install']); },
    get env() { return env; },
  };
  return sim;
}

/** A real PNG, one colour, at a size in points and scale 1: dark ones are dark. */
const picture = (width: number, height: number, dark: boolean) => pictures.get(`${width}x${height}:${dark}`) ?? Buffer.alloc(0);
const pictures = new Map<string, Buffer>();
for (const size of IPHONE_SIZES) for (const dark of [false, true]) {
  pictures.set(`${size.width}x${size.height}:${dark}`, await sharp({ create: { width: size.width, height: size.height, channels: 3, background: dark ? '#111' : '#eee' } }).png().toBuffer());
}

/** A build that writes a log with each Swift file's compile command, as Xcode does with the hot settings. */
function fakeBuild(root: string, builds: { n: number }, logged: (path: string) => string = (path) => path) {
  return (async (_home: string, _lane: Lane, _map: ScreenMap, _sim: unknown, target: { scheme?: string }, extra: { derived: string }) => {
    if (!target?.scheme) return undefined; // As buildAndInstall: no scheme, nothing to build.
    builds.n++;
    const logs = join(extra.derived, 'Logs', 'Build');
    mkdirSync(logs, { recursive: true });
    const files = ['Home.swift', 'Other.swift'].map((f) => logged(join(root, f)));
    const line = `0#1"/Applications/Xcode.app/usr/bin/swift-frontend -frontend -c ${files.map((f) => `-primary-file ${f}`).join(' ')} -module-name App -o /tmp/x.o`;
    writeFileSync(join(logs, `${builds.n}.xcactivitylog`), gzipSync(Buffer.from(`${line}\r`)));
    return { seconds: 1, app: '/tmp/App.app', derived: extra.derived };
  }) as never;
}

function setup(outcome?: Parameters<typeof fakeSimulator>[0], caps: Partial<HotOptions> = {}) {
  const root = repo();
  const store = new Store(temp('home'));
  const lanes = new Lanes(store);
  lanes.here = { host: 'here', owners: new Set(['p_me']) };
  const lane = lanes.register(root, 'p_me');
  const runs = new Runs(store, lanes, { stopPreview: () => { void hot.stop(lane.id, sim); return false; }, run: () => undefined });
  store.append(me, { type: 'grant.changed', host: 'here', person: 'p_anna', level: 2 });
  const builds = { n: 0 };
  const sim = fakeSimulator(outcome);
  const hot: HotHosts = new HotHosts({ home: store.dir, mayRun: theGate(runs), reloads: () => true, library: async () => '/lib/AvecHotReload', build: fakeBuild(root, builds), reloadMs: 3000, ...caps });
  return { root, store, lanes, lane, runs, hot, sim, builds, allow: () => store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId }) };
}

/** Anna, who may not start processes, asked for a change and the agent made it: the hold's gate now says no. */
function holdForAnna(s: ReturnType<typeof setup>) {
  writeFileSync(join(s.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).italic()'));
  s.store.append(anna, { type: 'thread.opened', thread: { id: 'th_h', anchor: { laneId: s.lane.id }, status: 'open', createdAt: 1 }, comment: { id: 'c_h', threadId: 'th_h', author: anna, text: '@claude italic', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 1 } });
  s.store.append({ kind: 'agent', agent: 'claude', laneId: s.lane.id, sessionId: 's_h' }, { type: 'comment.delivered', commentId: 'c_h', sessionId: 's_h' });
  assert.equal(s.runs.mayRun(s.lane)?.kind, 'held', 'held');
}

async function running(s: ReturnType<typeof setup>) {
  s.allow();
  assert.ok(await s.hot.build(s.lane, map, s.sim));
  assert.equal(await s.hot.launch(s.lane, map, s.sim, treeOf(s.root)), true);
}

test('a new project’s first build waits: no hot-reload build, no launch, no reload, and the card is raised', async () => {
  const s = setup();
  assert.ok(s.lanes.newCheckout(s.lane.id, true), 'a new project');
  assert.equal(await s.hot.build(s.lane, map, s.sim), undefined);
  assert.equal(s.builds.n, 0, 'nothing was built');
  assert.equal(await s.hot.launch(s.lane, map, s.sim, treeOf(s.root)), false);
  assert.equal(s.sim.calls.length, 0, 'nothing was launched');
  assert.equal(s.store.state.runs?.[s.lane.id]?.by.id, 'new-checkout', 'the first-build card is up');
});

test('a held change is never reloaded: the reload waits, no request reaches the host, and the hold stops it', async () => {
  const s = setup();
  await running(s);
  writeFileSync(join(s.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).bold()'));
  // Anna's words reach the agent: from now on the project holds her change.
  s.store.append(anna, { type: 'thread.opened', thread: { id: 'th_a', anchor: { laneId: s.lane.id }, status: 'open', createdAt: 1 }, comment: { id: 'c_a', threadId: 'th_a', author: anna, text: '@claude bold', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 1 } });
  s.store.append({ kind: 'agent', agent: 'claude', laneId: s.lane.id, sessionId: 's1' }, { type: 'comment.delivered', commentId: 'c_a', sessionId: 's1' });
  assert.equal(s.runs.mayRun(s.lane)?.kind, 'held', 'held');
  assert.equal(s.hot.running(s.lane.id), undefined, 'the hold stopped the host');
  assert.equal(s.sim.alive, false);
  assert.deepEqual(await s.hot.reload(s.lane, s.sim, treeOf(s.root)), { kind: 'rebuild', reason: 'no preview host was running with hot reload' });
  // Even a host that somehow still ran is not asked: the gate comes before anything is written.
  const builds = s.builds.n;
  assert.equal(await s.hot.build(s.lane, map, s.sim), undefined, 'and no hot-reload build');
  assert.equal(s.builds.n, builds);
  assert.equal(await s.hot.launch(s.lane, map, s.sim, treeOf(s.root)), false, 'and no launch');
  // The card says whose words once the copy is made: the gate asked as every route asks it (runs.ts `mayRunNow`).
  await s.runs.mayRunNow(s.lane);
  assert.equal(s.store.state.runs?.[s.lane.id]?.by.id, 'p_anna', 'the card for Anna’s change is up');
});

test('a held change waits even with the host still running', async () => {
  const s = setup();
  await running(s);
  writeFileSync(join(s.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).bold()'));
  // Held behind the hold's back, as a hold that came up between two checks would be: the host still runs.
  const gate = { held: false };
  const hot: HotHosts = new HotHosts({ home: s.store.dir, mayRun: (lane) => !gate.held && theGate(s.runs)(lane), reloads: () => true, library: async () => '/lib/AvecHotReload', build: fakeBuild(s.root, s.builds), reloadMs: 3000 });
  assert.ok(await hot.build(s.lane, map, s.sim));
  assert.equal(await hot.launch(s.lane, map, s.sim, treeOf(s.root)), true);
  const spawns = s.sim.calls.filter((c) => c[0] === 'spawn').length;
  gate.held = true;
  assert.deepEqual(await hot.reload(s.lane, s.sim, treeOf(s.root)), { kind: 'waits' });
  assert.equal(s.sim.calls.filter((c) => c[0] === 'spawn').length, spawns, 'the host was not even asked whether it runs');
  assert.equal(s.sim.calls.filter((c) => c[0] === 'spawn').length, 0, 'the host was not even asked whether it runs');
});

test('the gate is read off the event loop before a build, a launch and a reload, and asked as starting just before code goes in', async () => {
  const s = setup();
  s.allow();
  const asked: string[] = [];
  const hot: HotHosts = new HotHosts({
    home: s.store.dir, mayRun: (lane, starting) => { asked.push(starting ? 'starting' : 'ask'); return theGate(s.runs)(lane, starting); },
    prepare: async () => { asked.push('prepare'); }, reloads: () => true, library: async () => '/lib/AvecHotReload', build: fakeBuild(s.root, s.builds), reloadMs: 3000,
  });
  assert.ok(await hot.build(s.lane, map, s.sim));
  assert.deepEqual(asked.splice(0), ['prepare', 'starting'], 'a build');
  assert.equal(await hot.launch(s.lane, map, s.sim, treeOf(s.root)), true);
  assert.deepEqual(asked.splice(0), ['prepare', 'ask', 'prepare', 'starting'], 'a launch');
  assert.equal((await hot.reload(s.lane, s.sim, edit(s.root))).kind, 'reloaded');
  assert.deepEqual(asked.splice(0), ['prepare', 'ask', 'prepare', 'starting'], 'a reload of one file');
});

test('a hold that comes up during a reload stops it before any code goes in', async () => {
  const s = setup();
  s.allow();
  // The gate says yes at the start of the reload, and no by the time the file would be injected.
  let asks = 0, holdAt = Infinity;
  const hot: HotHosts = new HotHosts({ home: s.store.dir, mayRun: (lane) => ++asks < holdAt && theGate(s.runs)(lane), reloads: () => true, library: async () => '/lib/AvecHotReload', build: fakeBuild(s.root, s.builds), reloadMs: 3000 });
  assert.ok(await hot.build(s.lane, map, s.sim));
  assert.equal(await hot.launch(s.lane, map, s.sim, treeOf(s.root)), true);
  writeFileSync(join(s.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).bold()'));
  holdAt = asks + 2;
  assert.deepEqual(await hot.reload(s.lane, s.sim, treeOf(s.root)), { kind: 'waits' });
  assert.equal(asks, holdAt, 'asked again just before the inject');
  assert.ok(!readdirSync(s.sim.env.SIMCTL_CHILD_AVEC_RELOAD_REQUESTS!).some((f) => f.endsWith('.request')), 'no file was injected');
});

test('a change inside a body reloads; the host keeps running and now has that tree', async () => {
  const s = setup();
  await running(s);
  assert.deepEqual(s.sim.env.SIMCTL_CHILD_DYLD_INSERT_LIBRARIES, '/lib/AvecHotReload', 'launched with the library inserted');
  assert.ok(s.sim.calls.some((c) => c.includes('-HotReloadingBuildLogsDir')), 'pointed at Avec’s own compile commands');
  writeFileSync(join(s.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).bold()'));
  const tree = treeOf(s.root);
  const result = await s.hot.reload(s.lane, s.sim, tree);
  assert.equal(result.kind, 'reloaded');
  assert.deepEqual(result.kind === 'reloaded' && result.files, ['Home.swift']);
  assert.equal(s.hot.running(s.lane.id), tree);
});

test('a second file reloads into the same host: a host started again crashed the same way, so it is not started again', async () => {
  const s = setup();
  await running(s);
  const launches = () => s.sim.calls.filter((c) => c[0] === 'launch' && c.includes('--terminate-running-process')).length;
  const before = launches();
  assert.equal((await s.hot.reload(s.lane, s.sim, edit(s.root))).kind, 'reloaded');
  writeFileSync(join(s.root, 'Other.swift'), 'func other() -> Int { 2 }\n');
  const result = await s.hot.reload(s.lane, s.sim, treeOf(s.root));
  assert.deepEqual(result.kind === 'reloaded' && result.files, ['Other.swift'], 'only the newly changed file goes in');
  assert.equal(launches(), before, 'never started again');
});

test('a stored property added to a view struct builds instead, and the host is never asked', async () => {
  const s = setup();
  await running(s);
  writeFileSync(join(s.root, 'Home.swift'), view.replace('    let title: String\n', '    let title: String\n    var flag = false\n'));
  const result = await s.hot.reload(s.lane, s.sim, treeOf(s.root));
  assert.equal(result.kind, 'rebuild');
  assert.match(result.kind === 'rebuild' ? result.reason : '', /stored property of Home/);
  assert.equal(s.sim.calls.filter((c) => c[0] === 'spawn').length, 1, 'only asked whether it still runs');
});

test('a file that is not Swift, a new file, and a file with no kept command each build instead', async () => {
  const s = setup();
  await running(s);
  writeFileSync(join(s.root, 'project.yml'), 'name: App\n');
  assert.match((await s.hot.reload(s.lane, s.sim, treeOf(s.root)) as { reason: string }).reason, /project.yml is not Swift code/);
  rmSync(join(s.root, 'project.yml'));
  writeFileSync(join(s.root, 'New.swift'), 'struct New {}\n');
  assert.match((await s.hot.reload(s.lane, s.sim, treeOf(s.root)) as { reason: string }).reason, /New.swift was added/);
  rmSync(join(s.root, 'New.swift'));
  writeFileSync(join(s.root, '.avec', 'host', 'PreviewHostApp.swift'), '// host changed INJECTION_BUNDLE_NOTIFICATION\n');
  assert.match((await s.hot.reload(s.lane, s.sim, treeOf(s.root)) as { reason: string }).reason, /no compile command for .avec\/host\/PreviewHostApp.swift/);
});

test('a project in a temporary folder reloads: its compile commands are found under the path Xcode logs (/tmp, /var)', async () => {
  assert.equal(xcodePath('/private/tmp/a/B.swift'), '/tmp/a/B.swift');
  assert.equal(xcodePath('/private/var/folders/x/B.swift'), '/var/folders/x/B.swift');
  assert.equal(xcodePath('/private/etc/B.swift'), '/private/etc/B.swift');
  assert.equal(xcodePath('/Users/me/private/tmp/B.swift'), '/Users/me/private/tmp/B.swift');
  const s = setup();
  assert.match(s.root, /^\/private\/(tmp|var)\//, 'the test folder is one Xcode logs without /private');
  s.allow();
  const hot: HotHosts = new HotHosts({ home: s.store.dir, mayRun: theGate(s.runs), reloads: () => true, library: async () => '/lib/AvecHotReload', build: fakeBuild(s.root, s.builds, xcodePath), reloadMs: 3000 });
  assert.ok(await hot.build(s.lane, map, s.sim));
  assert.equal(await hot.launch(s.lane, map, s.sim, treeOf(s.root)), true);
  writeFileSync(join(s.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).bold()'));
  assert.equal((await hot.reload(s.lane, s.sim, treeOf(s.root))).kind, 'reloaded');
});

test('did not compile: said with file and line, and the host keeps the last good code', async () => {
  const s = setup(() => 'error');
  await running(s);
  const before = s.hot.running(s.lane.id);
  writeFileSync(join(s.root, 'Home.swift'), view.replace('Text(title)', 'Text(titel)'));
  const result = await s.hot.reload(s.lane, s.sim, treeOf(s.root));
  assert.equal(result.kind, 'failed');
  assert.match(result.kind === 'failed' ? result.errors[0]! : '', /Home.swift:3:5: error: cannot find 'titel'/);
  assert.equal(s.hot.running(s.lane.id), before, 'still the last good tree');
});

test('the engine’s own “needs a rebuild”, and a host that dies, even before the engine is done, build again and drop the host', async () => {
  const s = setup(() => 'needsRebuild');
  await running(s);
  writeFileSync(join(s.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).italic()'));
  assert.deepEqual(await s.hot.reload(s.lane, s.sim, treeOf(s.root)), { kind: 'rebuild', reason: 'Size of type changed' });
  assert.equal(s.hot.running(s.lane.id), undefined);

  const c = setup(() => 'crash');
  await running(c);
  writeFileSync(join(c.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).italic()'));
  assert.deepEqual(await c.hot.reload(c.lane, c.sim, treeOf(c.root)), { kind: 'rebuild', reason: 'the preview host stopped during the reload', stopped: true });
  assert.equal(c.hot.running(c.lane.id), undefined, 'the next change rebuilds and relaunches');

  const e = setup(() => 'dies');
  await running(e);
  writeFileSync(join(e.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).italic()'));
  assert.deepEqual(await e.hot.reload(e.lane, e.sim, treeOf(e.root)), { kind: 'rebuild', reason: 'the preview host stopped during the reload of Home.swift', stopped: true }, 'noticed before the reload’s time is up');

  const d = setup();
  await running(d);
  d.sim.kill();
  writeFileSync(join(d.root, 'Home.swift'), view.replace('Text(title)', 'Text(title).italic()'));
  assert.deepEqual(await d.hot.reload(d.lane, d.sim, treeOf(d.root)), { kind: 'rebuild', reason: 'the preview host had stopped', stopped: true });
});

test('after a capture the host starts with hot reload; one that does not start leaves the capture standing', async () => {
  const s = setup();
  s.allow();
  assert.ok(await s.hot.build(s.lane, map, s.sim));
  const queue = { run: <T>(job: () => Promise<T>) => job() };
  await launchHot(s.hot, s.lane, map, Object.assign(s.sim, { queue }) as never, treeOf(s.root));
  assert.ok(s.hot.running(s.lane.id) !== undefined, 'running, ready for the next change');
  await s.hot.stop(s.lane.id, s.sim);
  const failing = Object.assign(s.sim, { simctlWith: async () => { throw new Error('Unable to launch'); } });
  await launchHot(s.hot, s.lane, map, failing as never, treeOf(s.root));
  assert.equal(s.hot.running(s.lane.id), undefined, 'no host, so the next change takes today’s build');
});

const withPreviews = { ...map, app: { ...map.app, appearances: ['light', 'dark'] }, screens: [
  { id: 'Home', title: 'Home', source: 'Home.swift', states: [{ id: 'list', title: 'List', preview: { file: 'App/Home.swift', name: 'List' } }, { id: 'gone', title: 'Gone', preview: { file: 'App/Home.swift', name: 'Missing' } }, { id: 'live', title: 'Live' }] },
] } as unknown as ScreenMap;

test('after a reload every other iPhone size is drawn off screen, light and dark, as size previews with their regions', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const own = { width: 402, height: 874 };
  const sizes = otherSizes(own);
  assert.deepEqual(sizes.map((z) => z.name), ['iPhone SE 3', 'iPhone 17e', 'iPhone Air', 'iPhone 18 Pro Max'], 'the project’s own size stays the exact one');
  const shot = await drawSizes(s.hot, s.store, s.lane, withPreviews, s.sim, versionId, sizes);
  const frames = shot.frames.map((id) => s.store.state.frames[id]!);
  assert.equal(frames.length, 8, 'one state with a preview × 4 sizes × light and dark');
  assert.ok(frames.every((f) => f.sizePreview === true && f.subject.screenId === 'Home' && f.subject.stateId === 'list'));
  assert.deepEqual([...new Set(frames.map((f) => `${f.subject.size}:${f.subject.appearance}`))].length, 8, 'each size and appearance is its own subject');
  const se = frames.find((f) => f.subject.size === 'iPhone SE 3' && f.subject.appearance === 'dark')!;
  assert.deepEqual([se.image.width, se.image.height], [375, 667]);
  assert.equal(se.regions[0]?.identifier, 'Home.menuButton', 'regions read inside the app, so comments pin to the element');
  assert.equal(shot.problems.length, 8, 'a missing preview is said, at every size');
  assert.match(shot.problems[0]!, /no preview Missing/);
});

test('size previews line up with the same size in the next version, and never with the exact still', async () => {
  const s = setup();
  await running(s);
  const first = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const one = [IPHONE_SIZES[0]!];
  await drawSizes(s.hot, s.store, s.lane, withPreviews, s.sim, first, one);
  const second = 'v_two';
  s.store.append({ kind: 'system' }, { type: 'version.created', version: { id: second, laneId: s.lane.id, n: 2, kind: 'turn', tree: treeOf(s.root), files: [], summary: 'x', createdAt: Date.now() } });
  const shot = await drawSizes(s.hot, s.store, s.lane, withPreviews, s.sim, second, one);
  assert.equal(shot.frames.length, 0, 'the same pictures as the same size before: nothing is logged');
  const key = subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'light', size: 'iPhone SE 3' });
  const light = s.store.state.frames[s.store.state.current[s.lane.id]![key]!]!;
  assert.equal(light.versionId, first, 'the screen keeps its still from the version that last changed it');
  // A still of the project's own size, with no size, is another subject.
  assert.notEqual(subjectKey(light.subject), subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'light' }));
});

test('a host that stops while drawing sizes is noticed in seconds and dropped, and the pictures it drew are kept', async () => {
  const s = setup((file) => 'reloaded');
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const stopping = { ...withPreviews, screens: [{ ...withPreviews.screens[0]!, states: [withPreviews.screens[0]!.states[0]!, { id: 'stop', title: 'Stop', preview: { file: 'App/Home.swift', name: 'Stop' } }] }] } as unknown as ScreenMap;
  const started = Date.now();
  const shot = await drawSizes(s.hot, s.store, s.lane, stopping, s.sim, versionId, [IPHONE_SIZES[0]!]);
  assert.ok(Date.now() - started < 6000, 'not the whole timeout');
  assert.ok(shot.frames.length >= 1, 'what was drawn before it stopped is kept');
  assert.match(shot.problems.join(), /stopped while drawing/);
  assert.equal(s.hot.running(s.lane.id), undefined, 'dropped: the next change builds');
});

test('what someone has on screen is drawn first: that picture, then other sizes of it, then the rest', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const two = { ...withPreviews, screens: [{ ...withPreviews.screens[0]!, states: [withPreviews.screens[0]!.states[0]!, { id: 'other', title: 'Other', preview: { file: 'App/Home.swift', name: 'Other' } }] }] } as unknown as ScreenMap;
  s.hot.inView(s.lane.id, ['dark:screen:Home/other@iPhone Air']);
  const shot = await drawSizes(s.hot, s.store, s.lane, two, s.sim, versionId, [IPHONE_SIZES[0]!, IPHONE_SIZES[3]!]);
  const order = shot.frames.map((id) => { const f = s.store.state.frames[id]!; return `${f.subject.appearance}:${f.subject.stateId}@${f.subject.size}`; });
  assert.equal(order[0], 'dark:other@iPhone Air', 'the picture on screen');
  assert.equal(order[1], 'dark:other@iPhone SE 3', 'then the same state at the other size');
  assert.equal(order.length, 8);
});

test('a state is opened through the host’s request folder, never a link iOS may ask about', async () => {
  const s = setup();
  writeFileSync(join(s.root, '.avec', 'host', 'PreviewHostApp.swift'), '// host\nINJECTION_BUNDLE_NOTIFICATION AvecSizes\n');
  await running(s);
  await s.hot.open(s.lane, s.sim, { file: 'App/Home.swift', name: 'List' });
  assert.deepEqual(s.sim.opened, ['avecpreview://open?file=App%2FHome.swift&name=List']);
  assert.ok(!s.sim.calls.some((c) => c[0] === 'openurl'));
  await s.hot.open(s.lane, s.sim, { file: 'App/Home.swift', name: 'Other' });
  assert.equal(s.sim.calls.filter((c) => c[0] === 'launch' && c.length === 3).length, 1, 'brought to the front once, without a relaunch');
});

test('a size drawn after the flows reaches the host: it is brought forward, not left suspended behind the app', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const own = ownSize({ width: 402, height: 874 })!;
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, versionId, [own], own);
  s.sim.away();
  s.hot.behind(s.lane.id);
  const se = otherSizes(own, IPHONE_SIZES).find((size) => size.name === 'iPhone SE 3')!;
  const drawn = await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, versionId, [se]);
  assert.deepEqual(drawn.problems, []);
  assert.equal(drawn.frames.length, 2, 'light and dark of the one state');
});

test('a host behind another app is brought forward: a reload and a state opened after the flows were walked both reach it', async () => {
  const s = setup();
  writeFileSync(join(s.root, '.avec', 'host', 'PreviewHostApp.swift'), '// host\nINJECTION_BUNDLE_NOTIFICATION AvecSizes\n');
  await running(s);
  await s.hot.open(s.lane, s.sim, { file: 'App/Home.swift', name: 'List' });
  // The app is launched for the flows: the host is suspended behind it, and Avec was not told.
  s.sim.away();
  const started = Date.now();
  await s.hot.open(s.lane, s.sim, { file: 'App/Home.swift', name: 'Other' });
  assert.ok(Date.now() - started < 4500, 'opened after one nudge, not after the deadline');
  s.sim.away();
  const result = await s.hot.reload(s.lane, s.sim, edit(s.root));
  assert.equal(result.kind, 'reloaded');
});

test('a held change draws no sizes, and a host that is not running draws none', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  holdForAnna(s);
  const held = await drawSizes(s.hot, s.store, s.lane, withPreviews, s.sim, versionId, IPHONE_SIZES);
  assert.equal(held.frames.length, 0);
  assert.equal(s.hot.running(s.lane.id), undefined, 'the hold stopped the host');
  const requests = s.sim.env.SIMCTL_CHILD_AVEC_RELOAD_REQUESTS!;
  assert.ok(!existsSync(requests) || !readdirSync(requests).length, 'nothing was asked of it');
  const t = setup();
  t.allow();
  assert.equal((await drawSizes(t.hot, t.store, t.lane, withPreviews, t.sim, t.store.state.laneVersions[t.lane.id]!.at(-1)!, IPHONE_SIZES)).frames.length, 0);
});

/** A Duo simulator and the Mac's side of it: every call written down. */
function fakeDuo() {
  const sim = Object.assign(fakeSimulator(), { udid: 'DUO-1', display: undefined as number | undefined, queue: { run: <T>(job: () => Promise<T>) => job() } });
  const said: string[] = [];
  let booted = false;
  const simctl = sim.simctl.bind(sim);
  Object.assign(sim, {
    async simctl(...args: string[]) { return args[0] === 'ui' ? { stdout: 'light', stderr: '' } : simctl(...args); },
    async ready() { booted = true; said.push('ready'); },
    async capture() { said.push(`shot:${sim.display}`); return { png: picture(375, 667, false), screen: { width: 375, height: 667 }, regions: [], elements: [] }; },
  });
  const devices: DuoDevices = {
    async find() { said.push('find'); return 'DUO-1'; },
    async booted() { return booted; },
    async shutdown() { booted = false; said.push('shutdown'); },
    async fold(_udid, degrees) { said.push(`fold:${degrees}`); },
    simulator: () => sim as never,
  };
  return { sim, devices, said };
}

const duoMap = { ...withPreviews, app: { ...withPreviews.app, appearances: ['light'], devices: [{ family: 'iphone' }, { family: 'duo' }] } } as unknown as ScreenMap;

test('the Duo: nothing boots until someone wants it; then closed and open of every state, from its own simulator', async () => {
  const s = setup();
  s.allow();
  const d = fakeDuo();
  let now = 0;
  const duo = new DuoGroup({ hot: s.hot, mayRun: theGate(s.runs), devices: d.devices, now: () => now, idleMs: 1000 });
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  assert.deepEqual((await duo.capture(s.store, s.lane, duoMap, treeOf(s.root), versionId)).frames, []);
  assert.equal(d.said.length, 0, 'not wanted: not even found');
  duo.want(s.lane.id);
  assert.deepEqual((await duo.capture(s.store, s.lane, duoMap, treeOf(s.root), versionId)).frames, []);
  assert.equal(d.said.length, 0, 'wanted, but no host built yet: not booted for nothing');
  duo.built(s.lane.id, '/tmp/App.app', treeOf(s.root));
  const shot = await duo.capture(s.store, s.lane, duoMap, treeOf(s.root), versionId);
  assert.ok(d.said.includes('find') && d.said.includes('ready'));
  assert.deepEqual(d.said.filter((x) => x.startsWith('fold') || x.startsWith('shot')), ['fold:0', 'shot:1', 'shot:1', 'fold:180', 'shot:3', 'shot:3'], 'closed on the outer display, open on the inner');
  assert.ok(s.hot.running(duoKey(s.lane.id)) !== undefined, 'its own hot host, for the next change');
  const frames = shot.frames.map((id) => s.store.state.frames[id]!);
  assert.deepEqual(frames.map((f) => f.subject.size), [DUO_POSTURES[0].size, DUO_POSTURES[0].size, DUO_POSTURES[1].size, DUO_POSTURES[1].size], 'both states with a preview, closed and open');
  assert.ok(frames.every((f) => !f.sizePreview), 'exact: a real simulator');
  // Still on screen an hour later: kept up. Out of view for a while: shut down. Not before.
  now = 3_600_000;
  await duo.idle();
  assert.ok(!d.said.includes('shutdown'), 'kept while someone has it on screen');
  duo.look(s.lane.id, false);
  await duo.idle();
  assert.ok(!d.said.includes('shutdown'), 'not the moment they look away');
  now += 2000;
  await duo.idle();
  assert.ok(d.said.includes('shutdown'));
  assert.equal(s.hot.running(duoKey(s.lane.id)), undefined);
});

test('the Duo meets both gates: a first build and a held change install and launch nothing on it', async () => {
  const s = setup();
  const d = fakeDuo();
  const duo = new DuoGroup({ hot: s.hot, mayRun: theGate(s.runs), devices: d.devices });
  duo.built(s.lane.id, '/tmp/App.app', treeOf(s.root));
  duo.want(s.lane.id);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  assert.deepEqual((await duo.capture(s.store, s.lane, duoMap, treeOf(s.root), versionId)).frames, []);
  assert.equal(d.said.length, 0, 'first build waits: nothing booted');
  assert.equal(s.store.state.runs?.[s.lane.id]?.by.id, 'new-checkout');
  s.allow();
  holdForAnna(s);
  assert.deepEqual((await duo.capture(s.store, s.lane, duoMap, treeOf(s.root), s.store.state.laneVersions[s.lane.id]!.at(-1)!)).frames, []);
  assert.equal(d.said.length, 0, 'held: nothing booted, installed or launched');
  assert.ok(!d.sim.calls.some((c) => c[0] === 'install' || c[0] === 'launch'));
});

test('while guarded the Duo installs only a host built from the approved copy, and hot reload is off with no hot settings', async () => {
  const s = setup();
  s.allow();
  const d = fakeDuo();
  let guarded = true;
  const { builtFromCopy, guardedDerived } = await import('../src/capture/build.ts');
  const duo = new DuoGroup({ hot: s.hot, mayRun: theGate(s.runs), mayInstall: (_lane, app) => !guarded || builtFromCopy(s.store.dir, app), devices: d.devices });
  duo.want(s.lane.id);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  // Built from the live folder before the guard began: it waits for a build from the copy.
  duo.built(s.lane.id, join(s.store.dir, 'derived', s.lane.id, 'Build', 'Products', 'Debug-iphonesimulator', 'App.app'), treeOf(s.root));
  const refused = await duo.capture(s.store, s.lane, duoMap, treeOf(s.root), versionId);
  assert.deepEqual(refused.frames, []);
  assert.match(refused.problems.join(), /approved project/);
  assert.ok(!d.sim.calls.some((c) => c[0] === 'install' || c[0] === 'launch'), 'nothing installed or launched on the Duo');
  // Built from the copy: it goes on.
  duo.built(s.lane.id, join(guardedDerived(s.store.dir, s.lane.id), 'Build', 'Products', 'Debug-iphonesimulator', 'App.app'), treeOf(s.root));
  assert.equal((await duo.capture(s.store, s.lane, duoMap, treeOf(s.root), versionId)).frames.length, 4);
  // Hot reload: on in the project's settings, off while guarded, and the host builds with today's settings only.
  const seen: string[][] = [];
  const hot = new HotHosts({ home: s.store.dir, mayRun: () => true, reloads: () => true, guarded: () => guarded, library: async () => '/lib/AvecHotReload', build: (async (...a: unknown[]) => { seen.push([...((a[5] as { settings: string[] }).settings)]); return { seconds: 1, app: '/tmp/App.app', derived: '', root: s.root }; }) as never });
  assert.equal(hot.reloads(s.lane), false);
  await hot.build(s.lane, map, s.sim);
  assert.deepEqual(seen.at(-1), [], 'no hot-reload settings');
  guarded = false;
  assert.equal(hot.reloads(s.lane), true);
  await hot.build(s.lane, map, s.sim);
  assert.deepEqual(seen.at(-1), HOT_SETTINGS);
});

test('a hold stops the Duo’s host as well as the project’s own', async () => {
  const s = setup();
  s.allow();
  const d = fakeDuo();
  const duo = new DuoGroup({ hot: s.hot, mayRun: theGate(s.runs), devices: d.devices });
  duo.built(s.lane.id, '/tmp/App.app', treeOf(s.root));
  duo.want(s.lane.id);
  await duo.capture(s.store, s.lane, duoMap, treeOf(s.root), s.store.state.laneVersions[s.lane.id]!.at(-1)!);
  assert.ok(s.hot.running(duoKey(s.lane.id)) !== undefined);
  await s.hot.stop(s.lane.id, s.sim);
  assert.equal(s.hot.running(duoKey(s.lane.id)), undefined);
  assert.ok(s.sim.calls.some((c) => c[0] === 'terminate' && c[1] === 'DUO-1'), 'terminated on the Duo');
});

test('in the daemon, the hold on a project stops its host with hot reload', async () => {
  const root = repo();
  // Every simulator the daemon would make is this fake one: no real simctl runs on a made-up UDID.
  const sim = fakeSimulator();
  const own = await startDaemon({ port: 0, home: temp('home-d'), tidyStills: false, hotLibrary: async () => '/lib/AvecHotReload', simulator: () => sim as never });
  try {
    const at = `http://127.0.0.1:${own.port}`;
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    assert.equal(await own.hot.launch(lane, map, sim, treeOf(root)), false, 'not before the first build’s yes');
    own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
    await until(() => own.lanes.newCheckout(lane.id) === undefined, 'allowed');
    mkdirSync(join(own.store.dir, 'derived', `${lane.id}-hot`, 'Logs', 'Build'), { recursive: true });
    assert.equal(await own.hot.launch(lane, map, sim, treeOf(root)), true);
    own.store.append(own.me, { type: 'grant.changed', host: own.lanes.here.host ?? 'here', person: 'p_anna', level: 2 });
    own.store.append(anna, { type: 'thread.opened', thread: { id: 'th_a', anchor: { laneId: lane.id }, status: 'open', createdAt: 1 }, comment: { id: 'c_a', threadId: 'th_a', author: anna, text: '@claude bold', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: 1 } });
    own.store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's1' }, { type: 'comment.delivered', commentId: 'c_a', sessionId: 's1' });
    await until(() => own.store.meta(`run-hold:${lane.id}`)?.includes('Anna') === true, 'held');
    assert.equal(own.hot.running(lane.id), undefined, 'the host is gone with the hold');
    await until(() => sim.calls.some((c) => c[0] === 'terminate' && c[1] === 'SIM-1'), 'stopped on the fake simulator');
  } finally { await own.close(); }
});

const oneState = { ...withPreviews, screens: [{ ...withPreviews.screens[0]!, states: [withPreviews.screens[0]!.states[0]!] }] } as unknown as ScreenMap;

/** What is on screen at the project's own size: the preview's picture in the simulator's appearance, with a status bar. */
const statusBar = await sharp({ create: { width: 402, height: 62, channels: 3, background: '#808080' } }).png().toBuffer();
const withStatusBar = (dark: boolean) => sharp(picture(402, 874, dark)).composite([{ input: statusBar, left: 0, top: 0 }]).png().toBuffer();

/** Someone has every picture of the lane at the project's own size in view: exact stills are taken only for those. */
function seeAll(s: { hot: HotHosts; store: Store; lane: Lane }) {
  s.hot.inView(s.lane.id, Object.keys(s.store.state.current[s.lane.id] ?? {}).filter((k) => !k.includes('@')), 'test');
}

/** The fake simulator, able to take exact stills: a screen, a queue, and what is on screen in the appearance last set. */
function onScreen(sim: ReturnType<typeof fakeSimulator>, captured: () => void = () => undefined) {
  const region = { kind: 'button', identifier: 'Home.menuButton', label: 'Menu', frame: { x: 16, y: 70, width: 44, height: 44 } };
  const dark = () => sim.calls.filter((c) => c[0] === 'ui' && c[2] === 'appearance' && c[3]).at(-1)?.[3] === 'dark';
  return Object.assign(sim, {
    screen: { width: 402, height: 874 }, queue: new Queue(),
    async ready() {}, async tree() { return { regions: [region] }; },
    async capture() { captured(); return { png: await withStatusBar(dark()), screen: { width: 402, height: 874 }, regions: [region], elements: [] }; },
  }) as never;
}

test('the project’s own size is drawn first, as the same screen its exact still will be, and a scrolling screen whole where it can be', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const own = ownSize({ width: 402, height: 874 })!;
  assert.ok(own, 'a size Avec knows');
  const three = { ...withPreviews, screens: [{ ...withPreviews.screens[0]!, states: [withPreviews.screens[0]!.states[0]!, { id: 'tall', title: 'Tall', preview: { file: 'App/Home.swift', name: 'Tall' } }, { id: 'sheet', title: 'Sheet', preview: { file: 'App/Home.swift', name: 'Sheet' } }] }] } as unknown as ScreenMap;
  const shot = await drawSizes(s.hot, s.store, s.lane, three, s.sim, versionId, [IPHONE_SIZES[0]!, own], own);
  const frames = shot.frames.map((id) => s.store.state.frames[id]!);
  assert.equal(frames.length, 12);
  assert.ok(frames.slice(0, 6).every((f) => f.subject.size === undefined && f.sizePreview), 'its own size first, with no size: the exact still’s subject');
  assert.ok(frames.slice(6).every((f) => f.subject.size === 'iPhone SE 3'));
  const tall = frames.find((f) => f.subject.stateId === 'tall' && !f.subject.size)!;
  assert.deepEqual([tall.viewport, tall.pinned], [{ width: 402, height: 874 }, { top: 100, bottom: 34 }], 'whole, laid out at the device’s height');
  assert.equal(frames.find((f) => f.subject.stateId === 'tall' && f.subject.size)!.pinned, undefined, 'other sizes are one screen');
  assert.deepEqual(Object.fromEntries(shot.tall), { 'Home/list': 'fits', 'Home/tall': 'whole', 'Home/sheet': 'first' });
  assert.ok(shot.ownMs !== undefined && shot.ownMs >= 0);
});

test('the exact still replaces its preview quietly: the same screen of the same version, pinned to the same element, compared like with like', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const own = ownSize({ width: 402, height: 874 })!;
  const sim = onScreen(s.sim);
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, versionId, [own], own);
  const key = subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'light' });
  const preview = s.store.state.frames[s.store.state.current[s.lane.id]![key]!]!;
  assert.equal(preview.sizePreview, true);
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, versionId, s.hot.generation(s.lane.id));
  const exact = s.store.state.frames[s.store.state.current[s.lane.id]![key]!]!;
  assert.notEqual(exact.id, preview.id, 'replaced');
  assert.equal(exact.sizePreview, undefined, 'exact: the mark goes');
  assert.equal(exact.versionId, preview.versionId);
  assert.equal(exact.regions[0]?.identifier, preview.regions[0]?.identifier, 'a comment pinned to the element stays on it');
  assert.equal(s.hot.running(s.lane.id) !== undefined, true, 'the host keeps running');

  // The next version: its preview is compared with this version's preview, its exact still with this exact still.
  const next = 'v_next';
  s.store.append({ kind: 'system' }, { type: 'version.created', version: { id: next, laneId: s.lane.id, n: 9, kind: 'turn', tree: treeOf(s.root), files: [], summary: 'x', createdAt: Date.now() } });
  const again = await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, next, [own], own);
  const light = again.frames.map((id) => s.store.state.frames[id]!).find((f) => f.subject.appearance === 'light')!;
  assert.equal(light.change, undefined, 'the same preview as before: nothing changed, though the exact still differs');
});

test('an exact pass is in the simulator’s queue before what is asked after it, such as the build for the flows', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const own = ownSize({ width: 402, height: 874 })!;
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, versionId, [own], own);
  const order: string[] = [];
  const sim = onScreen(s.sim, () => { order.push('exact'); });
  seeAll(s);
  const pass = exactSoon(s.hot, s.store, s.lane, oneState, sim, versionId);
  const build = (sim as unknown as { queue: Queue }).queue.run(async () => { order.push('build'); });
  await Promise.all([pass, build]);
  assert.deepEqual(order, ['exact', 'exact', 'build']);
});

test('an exact still waits for nothing the host’s answer already says: no blank-screen wait, no check of the host per state', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const own = ownSize({ width: 402, height: 874 })!;
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, versionId, [own], own);
  let trees = 0;
  const sim = onScreen(s.sim);
  const tree = (sim as unknown as { tree: () => Promise<unknown> }).tree;
  Object.assign(sim, { async tree() { trees++; return tree(); } });
  const listed = () => s.sim.calls.filter((c) => c[0] === 'spawn').length;
  const before = listed();
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, versionId, s.hot.generation(s.lane.id));
  assert.equal(listed() - before, 1, 'the host is looked for once, at the end of the pass');
  assert.equal(trees, 0, 'the tree is read only by the capture itself');
});

test('exact stills stop between two states when something newer comes, and are not started for a version that is not the newest', async () => {
  const s = setup();
  await running(s);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const own = ownSize({ width: 402, height: 874 })!;
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, versionId, [own], own);
  let shots = 0;
  const sim = onScreen(s.sim, () => { if (++shots === 1) s.hot.supersede(s.lane.id); });
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, versionId, s.hot.generation(s.lane.id));
  const current = s.store.state.current[s.lane.id]!;
  const kind = (appearance: 'light' | 'dark') => s.store.state.frames[current[subjectKey({ screenId: 'Home', stateId: 'list', appearance })]!]!.sizePreview;
  assert.deepEqual([shots, kind('light'), kind('dark')], [1, undefined, true], 'light was taken; dark stays a preview');

  s.store.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_newer', laneId: s.lane.id, n: 9, kind: 'turn', tree: treeOf(s.root), files: [], summary: 'x', createdAt: Date.now() } });
  shots = 5;
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, versionId, s.hot.generation(s.lane.id));
  assert.equal(shots, 5, 'nothing taken for an older version');
});

test('a state whose previews did not change keeps its exact stills from the version before; nothing is taken on screen', async () => {
  const s = setup();
  await running(s);
  const own = ownSize({ width: 402, height: 874 })!;
  let shots = 0;
  const sim = onScreen(s.sim, () => { shots++; });
  const first = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, first, [own], own);
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, first, s.hot.generation(s.lane.id));
  assert.equal(shots, 2, 'the first version has no exact stills to keep');
  const key = subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'light' });
  const was = s.store.state.frames[s.store.state.current[s.lane.id]![key]!]!;

  s.store.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_same', laneId: s.lane.id, n: 9, kind: 'turn', tree: treeOf(s.root), files: [], summary: 'x', createdAt: Date.now() } });
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, 'v_same', [own], own);
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, 'v_same', s.hot.generation(s.lane.id));
  assert.equal(shots, 2, 'nothing taken again');
  const now = s.store.state.frames[s.store.state.current[s.lane.id]![key]!]!;
  assert.deepEqual([now.versionId, now.sizePreview, now.image.hash, now.regions, now.change], ['v_same', undefined, was.image.hash, was.regions, undefined], 'the exact still, logged again for this version');
});


test('exact stills are kept per picture: light unchanged and dark changed, only dark is taken on screen', async () => {
  const s = setup();
  await running(s);
  const own = ownSize({ width: 402, height: 874 })!;
  const taken: string[] = [];
  let appearance = 'light';
  const sim = onScreen(s.sim, () => { taken.push(appearance); });
  const ui = s.sim.simctl.bind(s.sim);
  s.sim.simctl = async (...args: string[]) => { if (args[0] === 'ui' && args.length === 4) appearance = args[3]!; return ui(...args); };
  const first = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, first, [own], own);
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, first, s.hot.generation(s.lane.id));
  taken.length = 0;

  s.store.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_dark', laneId: s.lane.id, n: 9, kind: 'turn', tree: treeOf(s.root), files: [], summary: 'x', createdAt: Date.now() } });
  const dark = pictures.get('402x874:true')!;
  pictures.set('402x874:true', await sharp({ create: { width: 402, height: 874, channels: 3, background: '#333' } }).png().toBuffer());
  try {
    await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, 'v_dark', [own], own);
    seeAll(s);
    await exactStills(s.hot, s.store, s.lane, oneState, sim, 'v_dark', s.hot.generation(s.lane.id));
  } finally { pictures.set('402x874:true', dark); }
  assert.deepEqual(taken, ['dark'], 'only the changed picture');
  const current = s.store.state.current[s.lane.id]!;
  const now = (a: 'light' | 'dark') => s.store.state.frames[current[subjectKey({ screenId: 'Home', stateId: 'list', appearance: a })]!]!;
  assert.deepEqual([now('light').versionId, now('light').sizePreview, now('dark').versionId, now('dark').sizePreview], ['v_dark', undefined, 'v_dark', undefined], 'both exact for this version');
});

/** A body-only edit to Home, committed, and its tree. */
function edit(root: string, text = 'title + "!"') {
  writeFileSync(join(root, 'Home.swift'), view.replace('Text(title)', `Text(${text})`));
  return treeOf(root);
}

test('the Duo starts on the code its app was built from and reloads the newer version into it; what it cannot reload is not shown', async () => {
  const s = setup();
  s.allow();
  const built = treeOf(s.root);
  const d = fakeDuo();
  const duo = new DuoGroup({ hot: s.hot, mayRun: theGate(s.runs), devices: d.devices });
  assert.ok(await s.hot.build(s.lane, duoMap, s.sim));
  duo.built(s.lane.id, '/tmp/App.app', built);
  duo.want(s.lane.id);
  const newer = edit(s.root);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const shot = await duo.capture(s.store, s.lane, duoMap, newer, versionId);
  assert.ok(shot.frames.length > 0);
  assert.equal(s.hot.running(duoKey(s.lane.id)), newer, 'launched on the built tree, then reloaded to this version');
  assert.ok(d.sim.calls.some((c) => c[0] === 'launch'), 'launched');

  // A change that needs a build: nothing is taken, and no host is left claiming the newer tree.
  await s.hot.stop(s.lane.id, d.sim as never, duoKey(s.lane.id));
  writeFileSync(join(s.root, 'Home.swift'), view.replace('let title: String', 'let title: String\n    let other: Int'));
  const shape = treeOf(s.root);
  const none = await duo.capture(s.store, s.lane, duoMap, shape, versionId);
  assert.deepEqual(none.frames, []);
  assert.match(none.problems.join(), /needs a build first/);
  assert.equal(s.hot.running(duoKey(s.lane.id)), undefined);
});

test('a reload is checked against the disk before and after: a save in between drops the pictures and the host', async () => {
  const s = setup();
  await running(s);
  const sim = onScreen(s.sim);
  const tree = edit(s.root);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  await assert.rejects(reloadPreviews(s.hot, s.store, s.lane, oneState, sim, tree, versionId, () => { throw new Error('Source changed'); }), /Source changed/);
  assert.ok(s.hot.running(s.lane.id) !== undefined, 'refused before the reload: the host is untouched');
  let calls = 0;
  const frames = Object.keys(s.store.state.frames).length;
  await assert.rejects(reloadPreviews(s.hot, s.store, s.lane, oneState, sim, tree, versionId, () => { if (++calls > 1) throw new Error('Source changed'); }), /Source changed/);
  assert.equal(s.hot.running(s.lane.id), undefined, 'saved during the reload: the host goes, and is built again');
  assert.equal(Object.keys(s.store.state.frames).length, frames, 'nothing drawn under the older version');
});

test('the Duo checks the disk before a reload and after it, as the project\'s own simulator does', async () => {
  const s = setup();
  s.allow();
  const built = treeOf(s.root);
  const d = fakeDuo();
  const duo = new DuoGroup({ hot: s.hot, mayRun: theGate(s.runs), devices: d.devices });
  assert.ok(await s.hot.build(s.lane, duoMap, s.sim));
  duo.built(s.lane.id, '/tmp/App.app', built);
  duo.want(s.lane.id);
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const newer = edit(s.root);
  // Changed on disk before the reload: nothing is loaded.
  const requested = d.sim.requested?.length ?? 0;
  await assert.rejects(duo.capture(s.store, s.lane, duoMap, newer, versionId, () => { throw new Error('Source changed'); }), /Source changed/);
  assert.equal(d.sim.requested?.length ?? 0, requested, 'no reload asked');
  // Saved again while it compiled: the Duo's host goes, and nothing is drawn under the older version.
  let calls = 0;
  const frames = Object.keys(s.store.state.frames).length;
  await assert.rejects(duo.capture(s.store, s.lane, duoMap, newer, versionId, () => { if (++calls > 1) throw new Error('Source changed'); }), /Source changed/);
  assert.equal(s.hot.running(duoKey(s.lane.id)), undefined, 'the host goes');
  assert.equal(Object.keys(s.store.state.frames).length, frames);
});

test('a preview host the map names no scheme for is captured as installed, not taken for a gate that waits', async () => {
  const s = setup();
  s.allow();
  const noScheme = { ...oneState, app: { ...oneState.app, previewHost: { bundleId: 'com.example.host' } } } as ScreenMap;
  let shots = 0;
  const shot = await buildPreviews(s.hot, s.store, s.lane, noScheme, onScreen(s.sim, () => shots++), { records: {} as never }, s.store.state.laneVersions[s.lane.id]!.at(-1)!, () => undefined);
  assert.equal(s.builds.n, 0, 'nothing built');
  assert.equal(shot.ready, false, 'no host is launched for reloads');
  assert.ok(shots > 0, 'the installed host is captured');
});

test('a project\'s first build that waits says so in its own words', async () => {
  const s = setup();
  await assert.rejects(buildPreviews(s.hot, s.store, s.lane, oneState, onScreen(s.sim), { records: {} as never }, undefined, () => undefined, async () => 'Its first build waits for your yes on the canvas, in your own browser.'), /Its first build waits/);
  assert.equal(s.builds.n, 0);
});

test('a build the gate holds back is not made any other way', async () => {
  const s = setup();
  const records = { records: {} as never };
  await assert.rejects(buildPreviews(s.hot, s.store, s.lane, oneState, onScreen(s.sim), records, undefined, () => undefined), new RegExp(RELOAD_WAITS.slice(0, 20)));
  assert.equal(s.builds.n, 0);
});

test('a reload is one library of every file changed since the build: one that does not compile loads nothing, and the host keeps its code', async () => {
  const s = setup((file) => (file.endsWith('Other.swift') && readFileSync(file, 'utf8').includes('titel') ? 'error' : 'reloaded'));
  await running(s);
  const launched = s.hot.running(s.lane.id)!;
  edit(s.root);
  writeFileSync(join(s.root, 'Other.swift'), 'func other() -> Int { titel }\n');
  const tree = treeOf(s.root);
  const result = await s.hot.reload(s.lane, s.sim, tree);
  assert.equal(result.kind, 'failed');
  assert.equal(s.sim.requested.length, 1, 'one request for both files');
  assert.deepEqual(s.sim.requested[0]!.map((f) => f.split('/').at(-1)), ['Home.swift', 'Other.swift']);
  assert.equal(s.hot.running(s.lane.id), launched, 'still running the code it had');
  assert.ok(!s.sim.calls.some((c) => c[0] === 'terminate'), 'not stopped');
  // Other.swift is fixed: the next reload still carries Home.swift. Then Home.swift goes back to how it was built: it
  // is loaded again all the same, since its last library still holds the edit.
  writeFileSync(join(s.root, 'Other.swift'), 'func other() -> Int { 2 }\n');
  assert.equal((await s.hot.reload(s.lane, s.sim, treeOf(s.root))).kind, 'reloaded');
  assert.deepEqual(s.sim.requested[1]!.map((f) => f.split('/').at(-1)), ['Home.swift', 'Other.swift']);
  writeFileSync(join(s.root, 'Home.swift'), view);
  const back = await s.hot.reload(s.lane, s.sim, treeOf(s.root));
  assert.ok(back.kind === 'reloaded' && back.files.length === 1 && back.files[0] === 'Home.swift', 'the change is one file');
  assert.deepEqual(s.sim.requested[2]!.map((f) => f.split('/').at(-1)), ['Home.swift', 'Other.swift'], 'the library holds both');
});

test('an exact still is not carried where the preview shows less than it: a stitched still over a first-screen preview', async () => {
  const s = setup();
  await running(s);
  const own = ownSize({ width: 402, height: 874 })!;
  let shots = 0;
  const sim = onScreen(s.sim, () => { shots++; });
  // The exact still is stitched (tall); the preview, one screen.
  const capture = (sim as unknown as { capture: () => Promise<Record<string, unknown>> }).capture;
  (sim as unknown as { capture: () => Promise<unknown> }).capture = async () => ({ ...(await capture()), pinned: { top: 0, bottom: 0 } });
  const first = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, first, [own], own);
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, first, s.hot.generation(s.lane.id));
  s.store.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_tall', laneId: s.lane.id, n: 9, kind: 'turn', tree: treeOf(s.root), files: [], summary: 'x', createdAt: Date.now() } });
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, 'v_tall', [own], own);
  shots = 0;
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, oneState, sim, 'v_tall', s.hot.generation(s.lane.id));
  assert.equal(shots, 2, 'taken again on screen');
});

test('the Duo stops between states when a hold comes, at once', async () => {
  const s = setup();
  s.allow();
  const d = fakeDuo();
  const three = { ...duoMap, screens: [{ ...duoMap.screens[0]!, states: [0, 1, 2].map((n) => ({ id: `s${n}`, title: `S${n}`, preview: { file: 'App/Home.swift', name: `S${n}` } })) }] } as unknown as ScreenMap;
  let allowed = true;
  const duo = new DuoGroup({ hot: s.hot, mayRun: (lane) => allowed && theGate(s.runs)(lane), devices: d.devices });
  assert.ok(await s.hot.build(s.lane, three, s.sim));
  duo.built(s.lane.id, '/tmp/App.app', treeOf(s.root));
  duo.want(s.lane.id);
  const capture = (d.sim as unknown as { capture: () => Promise<unknown> }).capture.bind(d.sim);
  let shots = 0;
  Object.assign(d.sim, { async capture() { if (++shots === 1) allowed = false; return capture(); } });
  const started = Date.now();
  const shot = await duo.capture(s.store, s.lane, three, treeOf(s.root), s.store.state.laneVersions[s.lane.id]!.at(-1)!);
  assert.equal(shots, 1, 'nothing after the hold');
  assert.equal(shot.frames.length, 1);
  assert.ok(Date.now() - started < 3000, 'no waiting on states that will not come');
});

test('what is in view counts only from the owner’s page, for a project here, and is bounded', async () => {
  const root = repo();
  const own = await startDaemon({ port: 0, home: temp('home-v'), tidyStills: false, hotLibrary: async () => '/lib/AvecHotReload' });
  try {
    const at = `http://127.0.0.1:${own.port}`;
    const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: JSON.stringify({ cwd: root }) })).json()) as Lane;
    const ws = new WebSocket(`ws://127.0.0.1:${own.port}/sync`, { headers: { 'x-avec-owner': own.ownerKey } });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    ws.send(JSON.stringify({ t: 'inView', laneId: 'lane_nowhere', keys: ['light:screen:Home/list'] }));
    ws.send(JSON.stringify({ t: 'inView', laneId: lane.id, keys: [...Array.from({ length: 499 }, (_, i) => `light:screen:Home/s${i}`), `light:screen:${'x'.repeat(400)}`] }));
    await until(() => own.hot.inView(lane.id).size > 0, 'heard');
    assert.equal(own.hot.inView('lane_nowhere').size, 0, 'a project that is not here is ignored');
    assert.equal(own.hot.inView(lane.id).size, 499, 'bounded: a key too long is left out');
    ws.close();
  } finally { await own.close(); }
});

test('a tall state’s exact still is its whole preview with the status bar from the screen: as high, pinned the same, its regions kept', async () => {
  const s = setup();
  await running(s);
  const own = ownSize({ width: 402, height: 874 })!;
  const tall = { ...oneState, screens: [{ ...oneState.screens[0]!, states: [{ id: 'tall', title: 'Tall', preview: { file: 'App/Home.swift', name: 'Tall' } }] }] } as unknown as ScreenMap;
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  await drawSizes(s.hot, s.store, s.lane, tall, s.sim, versionId, [own], own);
  const key = subjectKey({ screenId: 'Home', stateId: 'tall', appearance: 'light' });
  const preview = s.store.state.frames[s.store.state.current[s.lane.id]![key]!]!;
  assert.ok(preview.sizePreview && preview.pinned, 'drawn whole');
  seeAll(s);
  await exactStills(s.hot, s.store, s.lane, tall, onScreen(s.sim), versionId, s.hot.generation(s.lane.id));
  const shown = s.store.state.frames[s.store.state.current[s.lane.id]![key]!]!;
  assert.equal(shown.sizePreview, undefined, 'exact');
  assert.deepEqual([shown.image.height, shown.pinned, shown.viewport, shown.regions], [preview.image.height, preview.pinned, preview.viewport, preview.regions]);
  const { data, info } = await s.store.image(shown.image.hash)!.raw().toBuffer({ resolveWithObject: true });
  assert.equal(data[(10 * info.width + 10) * info.channels], 0x80, 'the status bar is the screen’s');
});

test('a screen that does not show what its preview shows leaves the preview, marked, and says why', async () => {
  const s = setup();
  await running(s);
  const own = ownSize({ width: 402, height: 874 })!;
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  await drawSizes(s.hot, s.store, s.lane, oneState, s.sim, versionId, [own], own);
  const sim = onScreen(s.sim);
  // The simulator shows something else: say, a sheet the preview host left open.
  (sim as unknown as { capture: () => Promise<unknown> }).capture = async () => ({ png: picture(402, 874, true), screen: { width: 402, height: 874 }, regions: [], elements: [] });
  const said: string[] = [];
  const log = console.log;
  console.log = (line: string) => void said.push(line);
  seeAll(s);
  try { await exactStills(s.hot, s.store, s.lane, oneState, sim, versionId, s.hot.generation(s.lane.id)); } finally { console.log = log; }
  const shown = s.store.state.frames[s.store.state.current[s.lane.id]![subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'light' })]!]!;
  assert.equal(shown.sizePreview, true, 'the preview stays');
  assert.match(said.join('\n'), /Home\/list: the screen differed from its preview in \d+\.\d% of it; the preview stays\./);
});

test('hot-reload builds erase `some View` to AnyView, so a new modifier or subview reloads', () => {
  assert.ok(HOT_SETTINGS.includes('SWIFT_ENABLE_OPAQUE_TYPE_ERASURE=YES'));
});

test('what is in view is kept per page for ten minutes, and a size someone chose for half an hour', () => {
  const s = setup();
  s.hot.inView(s.lane.id, ['screen:Home/list', 'screen:Home/list@iPhone SE 3'], 'here:a', 0);
  s.hot.inView(s.lane.id, ['dark:screen:Home/list@iPhone Air'], 'room:b', 1000);
  assert.deepEqual([...s.hot.inView(s.lane.id, undefined, 'x', 2000)].sort(), ['dark:screen:Home/list@iPhone Air', 'screen:Home/list', 'screen:Home/list@iPhone SE 3'], 'both pages count');
  assert.deepEqual([...s.hot.chosen(s.lane.id, 2000)].sort(), ['iPhone Air', 'iPhone SE 3']);
  s.hot.leftView(s.lane.id, 'here:a');
  assert.deepEqual([...s.hot.inView(s.lane.id, undefined, 'x', 2000)], ['dark:screen:Home/list@iPhone Air'], 'a page that closed no longer counts');
  assert.deepEqual([...s.hot.inView(s.lane.id, undefined, 'x', 1001 + IN_VIEW_MS)], [], 'quiet for ten minutes: gone');
  assert.deepEqual([...s.hot.chosen(s.lane.id, 1000 + IN_VIEW_MS)].sort(), ['iPhone Air', 'iPhone SE 3'], 'the sizes stay');
  assert.deepEqual([...s.hot.chosen(s.lane.id, 1 + CHOSEN_MS)], ['iPhone Air'], 'half an hour on, only the later one');
});

test('after a reload only the project’s own size is drawn; a size someone picks is drawn then, and after every change for half an hour', async () => {
  const s = setup();
  writeFileSync(join(s.root, '.avec', 'host', 'PreviewHostApp.swift'), '// host\nINJECTION_BUNDLE_NOTIFICATION AvecSizes\n');
  await running(s);
  const sim = onScreen(s.sim);
  const version = (tree: string, n: number) => {
    const id = `v_turn${n}`;
    s.store.append({ kind: 'system' }, { type: 'version.created', version: { id, laneId: s.lane.id, n: 10 + n, kind: 'turn', tree, files: [], summary: 'x', createdAt: Date.now() } });
    return id;
  };
  const tree = edit(s.root);
  const versionId = version(tree, 1);
  const said: string[] = [];
  const log = console.log;
  console.log = (line: string) => void said.push(line);
  try {
    const first = await reloadPreviews(s.hot, s.store, s.lane, oneState, sim, tree, versionId, () => undefined);
    assert.ok(first);
    const drawn = first.frames.map((id) => s.store.state.frames[id]!);
    assert.deepEqual(drawn.map((f) => f.subject.size), [undefined, undefined], 'its own size, light and dark, nothing else');
    await first.exact!();
    assert.match(said.join('\n'), /2 exact stills wait until someone has them in view/);
    // Someone on the shared canvas picks the iPhone SE 3, with the light picture in view.
    s.hot.inView(s.lane.id, ['screen:Home/list@iPhone SE 3', 'screen:Home/list'], 'room:anna');
    await catchUp(s.hot, s.store, s.lane, sim);
    const se = Object.values(s.store.state.frames).filter((f) => f.subject.size === 'iPhone SE 3' && f.versionId === versionId);
    assert.equal(se.length, 2, 'that size, light and dark, for the same version');
    const light = s.store.state.frames[s.store.state.current[s.lane.id]![subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'light' })]!]!;
    const dark = s.store.state.frames[s.store.state.current[s.lane.id]![subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'dark' })]!]!;
    assert.deepEqual([light.sizePreview, dark.sizePreview], [true, true], 'someone else’s view never moves the simulator: no exact still');
    // The owner's own page has the light one in view: its exact still is taken on screen.
    s.hot.inView(s.lane.id, ['screen:Home/list'], 'here:owner');
    await catchUp(s.hot, s.store, s.lane, sim);
    const exact = s.store.state.frames[s.store.state.current[s.lane.id]![subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'light' })]!]!;
    assert.equal(exact.sizePreview, undefined, 'the exact still of what the owner has in view');
    assert.equal(Object.values(s.store.state.frames).filter((f) => f.subject.size === 'iPhone SE 3').length, 2, 'asked again: nothing drawn twice');
    const nextTree = edit(s.root, 'title + "?"');
    assert.ok(await reloadPreviews(s.hot, s.store, s.lane, oneState, sim, nextTree, version(nextTree, 2), () => undefined));
    const again = s.hot.drawnFor(s.lane.id)!;
    assert.deepEqual([again.versionId, [...again.sizes]], ['v_turn2', ['iPhone SE 3']], 'chosen in the last half hour: drawn with the change');
  } finally { console.log = log; }
});

test('a size someone else picks never brings the host in front: not over the owner\'s live view, not from behind; it is drawn on the owner\'s next pass', async () => {
  const s = setup();
  writeFileSync(join(s.root, '.avec', 'host', 'PreviewHostApp.swift'), '// host\nINJECTION_BUNDLE_NOTIFICATION AvecSizes\n');
  await running(s);
  const sim = onScreen(s.sim);
  const tree = edit(s.root);
  const versionId = 'v_turn1';
  s.store.append({ kind: 'system' }, { type: 'version.created', version: { id: versionId, laneId: s.lane.id, n: 11, kind: 'turn', tree, files: [], summary: 'x', createdAt: Date.now() } });
  const log = console.log;
  console.log = () => undefined;
  try {
    assert.ok(await reloadPreviews(s.hot, s.store, s.lane, oneState, sim, tree, versionId, () => undefined));
    const se = () => Object.values(s.store.state.frames).filter((f) => f.subject.size === 'iPhone SE 3' && f.versionId === versionId).length;
    const launches = () => s.sim.calls.filter((c) => c[0] === 'launch').length;
    // The owner watches the app live: the host is behind it.
    s.hot.behind(s.lane.id);
    let live = true;
    const before = launches();
    s.hot.inView(s.lane.id, ['screen:Home/list@iPhone SE 3'], 'room:anna');
    await catchUp(s.hot, s.store, s.lane, sim, () => live);
    assert.equal(launches(), before, 'no launch over the live view');
    assert.equal(se(), 0, 'not drawn yet');
    // Live view closed, the host still behind: someone else's hint alone does not bring it forward either.
    live = false;
    s.hot.inView(s.lane.id, ['screen:Home/list@iPhone SE 3'], 'room:anna');
    await catchUp(s.hot, s.store, s.lane, sim, () => live);
    assert.equal(launches(), before, 'no launch from behind for someone else');
    assert.equal(se(), 0);
    // The owner's own page says something: that pass brings the host forward and draws what Anna chose.
    s.hot.inView(s.lane.id, ['screen:Home/list'], 'here:owner');
    await catchUp(s.hot, s.store, s.lane, sim, () => live);
    assert.equal(launches(), before + 1, 'brought forward once, for the owner');
    assert.equal(se(), 2, 'Anna\'s size, light and dark');
  } finally { console.log = log; }
});

test('an exact pass stopped for something newer is taken again once on the next catch-up, without the owner scrolling', async () => {
  const s = setup();
  writeFileSync(join(s.root, '.avec', 'host', 'PreviewHostApp.swift'), '// host\nINJECTION_BUNDLE_NOTIFICATION AvecSizes\n');
  await running(s);
  const sim = onScreen(s.sim);
  const tree = edit(s.root);
  const versionId = 'v_turn1';
  s.store.append({ kind: 'system' }, { type: 'version.created', version: { id: versionId, laneId: s.lane.id, n: 11, kind: 'turn', tree, files: [], summary: 'x', createdAt: Date.now() } });
  const log = console.log;
  console.log = () => undefined;
  try {
    assert.ok(await reloadPreviews(s.hot, s.store, s.lane, oneState, sim, tree, versionId, () => undefined));
    // The owner had the light picture in view; that pass was stopped for something newer (its view already counted).
    s.hot.inView(s.lane.id, ['screen:Home/list'], 'here:owner');
    s.hot.ownerViewChanged(s.lane.id);
    s.hot.exactDropped(s.lane.id);
    const light = () => s.store.state.frames[s.store.state.current[s.lane.id]![subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'light' })]!]!;
    assert.equal(light().sizePreview, true);
    await catchUp(s.hot, s.store, s.lane, sim);
    assert.equal(light().sizePreview, undefined, 'taken on the next catch-up');
    // Once: a retry that is stopped again waits for the owner's next look.
    s.hot.exactDropped(s.lane.id);
    assert.equal(s.hot.exactAgain(s.lane.id), true);
    s.hot.exactDropped(s.lane.id);
    assert.equal(s.hot.exactAgain(s.lane.id), false, 'not again and again');
  } finally { console.log = log; }
});

test('the host says where live content is when it opens a state; what it says is checked', async () => {
  const s = setup();
  writeFileSync(join(s.root, '.avec', 'host', 'PreviewHostApp.swift'), '// host\nINJECTION_BUNDLE_NOTIFICATION AvecSizes\n');
  await running(s);
  assert.deepEqual(await s.hot.open(s.lane, s.sim, { file: 'App/Home.swift', name: 'Map' }), [{ x: 0, y: 100, width: 402, height: 300 }], 'the map; the broken one is dropped');
  assert.deepEqual(await s.hot.open(s.lane, s.sim, { file: 'App/Home.swift', name: 'List' }), [], 'nothing live: nothing said');
  assert.deepEqual(liveRects([{ x: 1, y: 2, width: 0, height: 4 }, { x: 1, y: 2, width: 3, height: Infinity }, 'x']), []);
  assert.equal(liveRects(Array.from({ length: 30 }, () => ({ x: 0, y: 0, width: 1, height: 1 }))).length, 20, 'at most twenty');
});

test('past the cap of files changed since the build, or after two slow reloads in a row, the next change is a build', async () => {
  const s = setup(undefined, { maxFiles: 1 });
  await running(s);
  assert.equal((await s.hot.reload(s.lane, s.sim, edit(s.root))).kind, 'reloaded');
  writeFileSync(join(s.root, 'Other.swift'), 'func other() -> Int { 2 }\n');
  const many = await s.hot.reload(s.lane, s.sim, treeOf(s.root));
  assert.ok(many.kind === 'rebuild' && /2 files changed since the build/.test(many.reason), many.kind === 'rebuild' ? many.reason : many.kind);
  // Every reload is over the line here: one slow reload is noise, two in a row make the next change a build.
  let behind = false;
  const t = setup(undefined, { maxMs: 0, overtaken: () => behind });
  await running(t);
  assert.equal((await t.hot.reload(t.lane, t.sim, edit(t.root))).kind, 'reloaded');
  assert.equal((await t.hot.reload(t.lane, t.sim, edit(t.root, 'title + "?"'))).kind, 'reloaded', 'one slow reload: reloaded again');
  // A round a newer version has overtaken keeps the host as it is: the build is the newest round's.
  behind = true;
  assert.equal((await t.hot.reload(t.lane, t.sim, edit(t.root, 'title + "!"'))).kind, 'reloaded', 'overtaken: no build for slowness');
  behind = false;
  const slow = await t.hot.reload(t.lane, t.sim, edit(t.root, 'title + "."'));
  assert.ok(slow.kind === 'rebuild' && /the last 3 reloads took over 0\.0 s/.test(slow.reason), slow.kind === 'rebuild' ? slow.reason : slow.kind);
  // A fast reload in between starts the count again.
  const u = setup(undefined, { maxMs: 60_000 });
  await running(u);
  assert.equal((await u.hot.reload(u.lane, u.sim, edit(u.root))).kind, 'reloaded');
  assert.equal((await u.hot.reload(u.lane, u.sim, edit(u.root, 'title + "?"'))).kind, 'reloaded');
});

test('a guard that starts while a reload waits for the round\'s copy turns that reload into a build', async () => {
  let guarded = false;
  const s = setup(undefined, { guarded: () => guarded, hold: async (_lane, run) => { guarded = true; return run(); } });
  await running(s);
  const result = await s.hot.reload(s.lane, s.sim, edit(s.root));
  assert.ok(result.kind === 'rebuild' && /guarded/.test(result.reason), result.kind === 'rebuild' ? result.reason : result.kind);
});

test('an overtaken round that would need a build takes no stills the slow way: it ends, and the newer version\'s round builds', async () => {
  const s = setup(undefined, { maxFiles: 1, overtaken: () => true });
  await running(s);
  const sim = onScreen(s.sim);
  assert.equal((await s.hot.reload(s.lane, s.sim, edit(s.root))).kind, 'reloaded');
  writeFileSync(join(s.root, 'Other.swift'), 'func other() -> Int { 2 }\n');
  const versionId = s.store.state.laneVersions[s.lane.id]!.at(-1)!;
  const frames = Object.keys(s.store.state.frames).length;
  await assert.rejects(reloadPreviews(s.hot, s.store, s.lane, oneState, sim, treeOf(s.root), versionId, () => undefined), (e: Error) => e.message === OVERTAKEN);
  assert.equal(Object.keys(s.store.state.frames).length, frames, 'nothing drawn');
  assert.equal(s.builds.n, 1, 'no build: only the first one');
});

test('the caps: six files since the build, or two reloads in a row over five seconds (the 20-edit session took at most 4.5 s at six; four files once took 5.07 s)', () => {
  assert.equal(RELOAD_MAX_FILES, 6);
  assert.equal(RELOAD_MAX_MS, 5000);
  assert.equal(RELOAD_SLOW_RUNS, 2);
});

test('a size chosen for every screen is kept when the map draws it, and chooses that size', () => {
  const mapped = { ...map, app: { ...map.app, devices: [{ family: 'iphone', sizes: ['iPhone SE 3', 'iPhone Air'] }] }, screens: [{ id: 'Home', states: [{ id: 'list' }] }] } as unknown as ScreenMap;
  assert.deepEqual(hintKeys(mapped, ['screen:*@iPhone SE 3', 'screen:*@iPhone 99', 'screen:*', 'dark:screen:*@iPhone SE 3', 'screen:*@__proto__']), ['screen:*@iPhone SE 3']);
  const s = setup();
  s.hot.inView(s.lane.id, hintKeys(mapped, ['screen:*@iPhone SE 3']), 'room:anna');
  assert.deepEqual([...s.hot.chosen(s.lane.id)], ['iPhone SE 3']);
});

test('other people’s pages are bounded: keys once, a few tabs per person, a few dozen in all, gone when they close', () => {
  const s = setup();
  const now = Date.now();
  s.hot.inView(s.lane.id, ['screen:Home/list', 'screen:Home/list'], 'room:p_anna/c1', now);
  assert.deepEqual([...s.hot.inView(s.lane.id)], ['screen:Home/list'], 'once');
  for (let i = 2; i <= 9; i++) s.hot.inView(s.lane.id, [`screen:Home/t${i}`], `room:p_anna/c${i}`, now + i);
  assert.equal([...s.hot.inView(s.lane.id, undefined, 'here', now + 10)].length, MAX_PAGES_PER_PERSON, 'her newest tabs only');
  for (let i = 0; i < 40; i++) s.hot.inView(s.lane.id, [`screen:Home/p${i}`], `room:p_${i}/c`, now + 20 + i);
  assert.ok([...s.hot.inView(s.lane.id, undefined, 'here', now + 70)].length <= MAX_ROOM_PAGES, 'a few dozen in all');
  s.hot.inView(s.lane.id, [], 'room:p_39/c', now + 80);
  assert.ok(![...s.hot.inView(s.lane.id, undefined, 'here', now + 81)].includes('screen:Home/p39'), 'closed: gone');
  // None of it is the owner's: exact stills are not asked for by it.
  assert.equal(s.hot.ownerViewChanged(s.lane.id), true, 'first look');
  assert.equal(s.hot.ownerViewChanged(s.lane.id), false, 'other people changed nothing the owner sees');
  s.hot.inView(s.lane.id, ['screen:Home/list'], 'here:owner');
  assert.equal(s.hot.ownerViewChanged(s.lane.id), true);
});

test('a hint naming the record’s own properties draws nothing', () => {
  const mapped = { ...map, screens: [{ id: 'Home', states: [{ id: 'list' }] }] } as unknown as ScreenMap;
  assert.deepEqual(hintKeys(mapped, ['screen:__proto__/list', 'screen:Home/constructor', 'screen:constructor/list', '__proto__', 'screen:Home/list@toString']), []);
});

test('someone else’s hint keeps only pictures the map has, and the sizes chosen stay few', () => {
  const mapped = { ...map, app: { ...map.app, devices: [{ family: 'iphone', sizes: ['iPhone SE 3', 'iPhone Air'] }] }, screens: [{ id: 'Home', states: [{ id: 'list' }, { id: 'empty' }] }] } as unknown as ScreenMap;
  assert.deepEqual(hintKeys(mapped, [
    'screen:Home/list', 'dark:screen:Home/empty@iPhone SE 3', 'screen:Home@iPhone Air',
    'screen:Home/gone', 'screen:Elsewhere/list', 'screen:Home/list@iPhone 99', 'flow:signin#0', 'nonsense', 'screen:Home/list@a@b',
  ]), ['screen:Home/list', 'dark:screen:Home/empty@iPhone SE 3', 'screen:Home@iPhone Air']);
  assert.deepEqual(hintKeys(undefined, ['screen:Home/list']), [], 'no map, nothing');
  const s = setup();
  s.hot.inView(s.lane.id, Array.from({ length: 200 }, (_, n) => `screen:Home/list@size${n}`), 'here', 0);
  assert.equal(s.hot.chosen(s.lane.id, 0).size, MAX_CHOSEN);
  // Half an hour on, the old ones are gone and new ones fit again.
  s.hot.inView(s.lane.id, ['screen:Home/list@iPhone Air'], 'here', CHOSEN_MS + 1);
  assert.deepEqual([...s.hot.chosen(s.lane.id, CHOSEN_MS + 1)], ['iPhone Air']);
});

test('a host that has stopped is never started again to bring it forward: not for a reload, an open or a draw', async () => {
  const s = setup();
  await running(s);
  s.hot.behind(s.lane.id);
  s.sim.kill();
  const launches = () => s.sim.calls.filter((c) => c[0] === 'launch').length;
  const before = launches();
  const own = ownSize({ width: 402, height: 874 })!;
  assert.deepEqual(await s.hot.draw(s.lane, s.sim, [{ file: 'Home.swift', name: 'Home', width: own.width, height: own.height, scale: 1, top: 0, bottom: 0, dark: false }], () => undefined), ['the preview host stopped while drawing previews']);
  await assert.rejects(s.hot.open(s.lane, s.sim, { file: 'Home.swift', name: 'Home' }));
  assert.equal(launches(), before, 'nothing launched');
});

test('hot reload off: built as today, launched without the library, never reloaded; the host still draws', async () => {
  let libraries = 0;
  const s = setup(undefined, { reloads: () => false });
  s.allow();
  let settings: string[] | undefined, derived: string | undefined;
  const build = fakeBuild(s.root, s.builds) as unknown as (...args: unknown[]) => Promise<unknown>;
  const hot: HotHosts = new HotHosts({ home: s.store.dir, mayRun: theGate(s.runs), reloads: () => false, library: async () => { libraries++; return '/lib/AvecHotReload'; }, build: (async (...args: unknown[]) => { ({ settings, derived } = args[5] as { settings: string[]; derived: string }); return build(...args); }) as never });
  assert.equal(HOT_RELOAD_DEFAULT, true, 'on by default');
  assert.equal(new HotHosts({ home: s.store.dir, mayRun: theGate(s.runs), reloads: () => undefined }).reloads(s.lane), true, 'nobody set it: the default, on');
  assert.equal(hot.reloads(s.lane), false, 'set to false for this project: off');
  assert.ok(await hot.build(s.lane, map, s.sim));
  assert.deepEqual(settings, [], 'today’s build, none of the hot-reload settings');
  assert.equal(derived, join(s.store.dir, 'derived', s.lane.id), 'and today’s folder');
  assert.equal(await hot.launch(s.lane, map, s.sim, treeOf(s.root)), true);
  assert.equal(libraries, 0, 'the library is never built');
  assert.deepEqual(Object.keys(s.sim.env!), ['SIMCTL_CHILD_AVEC_RELOAD_REQUESTS'], 'nothing inserted: only where to ask for sizes');
  assert.ok(hot.running(s.lane.id), 'the host runs, to draw sizes and exact stills');
  assert.deepEqual(await hot.reload(s.lane, s.sim, edit(s.root)), { kind: 'rebuild', reason: 'hot reload is off for this project' });
  assert.equal(s.sim.requested.length, 0, 'no reload reached the host');
  // Off in the project's setting: the same.
  assert.equal(s.hot.reloads(s.lane), false);
  await running(s);
  assert.equal((await s.hot.reload(s.lane, s.sim, edit(s.root, 'title + "?"'))).kind, 'rebuild');
  assert.equal(s.sim.requested.length, 0);
});

test('a host with reloads runs with the engine\'s command cache off: every reload compiles with this build\'s own command', async () => {
  const s = setup();
  await running(s);
  assert.equal(s.sim.env!.SIMCTL_CHILD_NO_CACHING, '1');
});

test('a reload that stops the host takes the project off hot reload until Avec starts again, said once', async () => {
  const stopped: [string, string][] = [];
  const s = setup(() => 'crash', { onStopped: (laneId, udid) => stopped.push([laneId, udid]) });
  await running(s);
  const first = await s.hot.reload(s.lane, s.sim, edit(s.root));
  assert.ok(first.kind === 'rebuild' && first.stopped, 'stopped by itself');
  assert.equal(s.hot.reloads(s.lane), false, 'builds from now on');
  assert.deepEqual(stopped, [[s.lane.id, 'SIM-1']], 'said once, with its simulator');
  // The next build launches the host without the library, and nothing is said again.
  await running(s);
  assert.deepEqual(Object.keys(s.sim.env!), ['SIMCTL_CHILD_AVEC_RELOAD_REQUESTS']);
  assert.deepEqual(await s.hot.reload(s.lane, s.sim, edit(s.root, 'title + "?"')), { kind: 'rebuild', reason: 'hot reload is off for this project' });
  s.hot.lost(s.lane.id);
  assert.equal(stopped.length, 1);
});

test('a host Avec ended itself (an install over it, the input repair) is not taken as a reload crash', async () => {
  const stopped: string[] = [];
  const s = setup(() => 'reloaded', { onStopped: (laneId) => stopped.push(laneId) });
  await running(s);
  // An install of another app on the same simulator says nothing about the host: its crash is still one (below).
  markEnded('SIM-1', 'com.example.app');
  // An install over the host itself, or the input repair restarting every app: the host ends.
  markEnded('SIM-1', 'com.example.host');
  s.sim.kill();
  const after = await s.hot.reload(s.lane, s.sim, edit(s.root));
  assert.equal(after.kind, 'rebuild');
  assert.ok(after.kind === 'rebuild' && !after.stopped, 'not a crash');
  assert.equal(s.hot.reloads(s.lane), true, 'still on hot reload');
  assert.deepEqual(stopped, [], 'no "simulator stopped" card');
  // Launched again after that, a host that ends by itself is a crash again.
  await new Promise((resolve) => setTimeout(resolve, 2));
  await running(s);
  markEnded('SIM-1', 'com.example.app');
  s.sim.kill();
  const crash = await s.hot.reload(s.lane, s.sim, edit(s.root, 'title + "!"'));
  assert.ok(crash.kind === 'rebuild' && crash.stopped);
  assert.deepEqual(stopped, [s.lane.id]);
});
