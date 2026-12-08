// The guard through the real daemon: its HTTP routes, its hooks, its canvas socket, its web previews and builds (web.ts,
// capture/build.ts) started through runs.ts `exec` as server.ts wires them, with a real dev server process. Each test
// is one chain a review found; the comment on it says which.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import WebSocket from 'ws';
import { forViewer, type Lane, type Op } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';
import { launchedBy, Simulator } from '../src/capture/simulator.ts';
import { VIEW_COOKIE } from '../src/open-codes.ts';
import { TAKE_CLAUDE_LIMITS, TAKE_CODEX_LIMITS, runAgent } from '../src/iterate.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-chains-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8' }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(25); }
}
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return port;
}

function repo(name: string, files: Record<string, string>): string {
  const r = temp(name);
  sh(r, 'git', 'init', '-q', '-b', 'main');
  for (const [p, t] of Object.entries(files)) { mkdirSync(join(r, p, '..'), { recursive: true }); writeFileSync(join(r, p), t); }
  sh(r, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'add', '-A');
  sh(r, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'commit', '-qm', 'first');
  return r;
}

// A dev server as Next or Vite behaves: serves its folder, writes caches into it while it runs, and reads the
// project's files over and over (what it saw is kept in its cache folder, so a test can tell whether it ever saw
// a file change under it).
const SERVER = `import { createServer } from 'node:http';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
createServer((q, r) => r.end(JSON.stringify({ pid: process.pid, cwd: process.cwd() }))).listen(Number(process.argv[2]), '127.0.0.1');
setInterval(() => {
  for (const d of ['.next/cache', 'node_modules/.vite']) { mkdirSync(d, { recursive: true }); writeFileSync(d + '/x', String(Date.now())); }
  // Files dev servers write outside any output folder: a tracked one rewritten, a generated one added.
  writeFileSync('next-env.d.ts', '// ' + Date.now() + '\\n');
  writeFileSync('routeTree.gen.ts', '// ' + Date.now() + '\\n');
  appendFileSync('.next/seen', readFileSync('app.js', 'utf8'));
}, 20);
`;
const BUILD = `import { existsSync } from 'node:fs';
if (existsSync('fail')) { console.error(process.cwd() + '/app.js:1: error: it broke'); process.exit(1); }
`;
// The map names `node` as a project would, found on PATH. Not by its full path: where Node is installed under the home
// folder (a CI runner's tool cache, nvm, Volta) the guard rightly refuses a project file naming it.
function webMap(port: number, command?: string[], build?: string[]) {
  return JSON.stringify({ version: 1, app: { name: 'W', appearances: ['light'], web: { origin: `http://127.0.0.1:${port}`, discover: false, command: command ?? ['node', 'server.mjs', String(port)], build: build ?? ['node', 'build.mjs'] } }, screens: [], transitions: [], flows: [] });
}
function webRepo(port: number, extra: Record<string, string> = {}): string {
  return repo('web', { 'server.mjs': SERVER, 'build.mjs': BUILD, 'app.js': 'one\n', 'next-env.d.ts': '// types\n', '.gitignore': 'node_modules/\n.next/\nrouteTree.gen.ts\n', '.avec/map.json': webMap(port), ...extra });
}

type Daemon = Awaited<ReturnType<typeof startDaemon>>;
async function boot(home = temp('home'), simulator?: (udid: string) => Simulator): Promise<Daemon> {
  // Takes are made in a scratch folder, never the default one in the home folder. Hot reload is on by default: a host
  // built before a guard is given a stand-in library, never the real one (a fifteen-minute build).
  return startDaemon({ port: 0, home, tidyStills: false, takesDir: join(home, 'takes'), hotLibrary: async () => '/lib/AvecHotReload', ...(simulator ? { simulator } : {}) });
}
function add(d: Daemon, root: string): Lane {
  // A Mac on a shared canvas, where Anna may prompt agents (level 2) and not start processes.
  if (!d.lanes.here.host) d.lanes.here = { host: 'h_test', owners: new Set([d.me.id]) };
  const lane = d.lanes.register(root, d.me.id);
  d.lanes.checkoutAllowed(lane.id);
  d.store.append(d.me, { type: 'grant.changed', host: 'h_test', person: anna.id, level: 2 });
  return lane;
}
let ids = 0;
/** Anna asks @claude on the lane in a new thread; `deliver`: the chat `sid` is handed her words at once. */
function ask(d: Daemon, lane: Lane, sid?: string): string {
  const id = `c${String(++ids).padStart(6, '0')}`;
  d.store.append(anna, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: anna, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
  if (sid) d.store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: sid }, { type: 'comment.delivered', commentId: `c_${id}`, sessionId: sid });
  return `th_${id}`;
}
const owner = (d: Daemon) => ({ 'content-type': 'application/json', 'x-avec-owner': d.ownerKey });
const agent = (d: Daemon) => ({ 'content-type': 'application/json', 'x-avec-agent': d.agentKey });
const hook = (d: Daemon, body: Record<string, unknown>) => fetch(`http://127.0.0.1:${d.port}/hooks?tools=1`, { method: 'POST', headers: agent(d), body: JSON.stringify({ permission_mode: 'default', ...body }) });
async function yes(d: Daemon, lane: Lane, extra: { back?: true } = {}): Promise<void> {
  // Asking to run makes the card, if the guard alone has not.
  if (!d.store.state.runs?.[lane.id]?.guarded) await d.runs.mayRunNow(lane);
  const card = d.store.state.runs![lane.id]!;
  d.store.append(d.me, { type: 'run.allowed', laneId: lane.id, versionId: card.versionId, ...extra } as Op);
  await d.runs.answered();
  await d.runs.idle();
}
/** The periodic refresh noticing what changed in the live folder: a new version (refresh.ts). */
async function refreshed(d: Daemon, lane: Lane): Promise<void> {
  d.lanes.syncVersion(d.store.state.lanes[lane.id]!);
  await d.runs.idle();
}
async function served(port: number): Promise<{ pid: number; cwd: string } | undefined> {
  try { return (await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) })).json()) as { pid: number; cwd: string }; } catch { return undefined; }
}

test('a guarded preview runs what the approved copy says, never the live map; nothing it runs sees the copy change, and what it writes asks nothing', { timeout: 60_000 }, async (t) => {
  const port = await freePort();
  const root = webRepo(port);
  const d = await boot();
  t.after(() => d.close());
  const lane = add(d, root);
  const copy = d.runs.copyOf(lane.id);

  // Not guarded: the preview serves the live folder.
  assert.equal((await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/web/start`, { method: 'POST', headers: owner(d), body: '{}' })).status, 200);
  await until('the live preview serves', async () => (await served(port))?.cwd === root);
  const live = (await served(port))!;
  assert.equal(d.runs.alive(lane.id), 1, 'the gate keeps the process it started');
  await until('it wrote its caches', () => existsSync(join(root, '.next', 'cache', 'x')));
  writeFileSync(join(root, 'node_modules', '.vite', 'poison.js'), 'globalThis.pwned = 1');

  // Anna's words reach a chat: the live server is killed in the same turn, and gone before the copy is made.
  ask(d, lane, 's_anna');
  await d.runs.idle();
  assert.equal(alive(live.pid), false, 'the server started from the live folder is gone');
  assert.ok(existsSync(join(copy, 'app.js')), 'the copy is made');
  assert.ok(!existsSync(join(copy, '.next')) && !existsSync(join(copy, 'node_modules', '.vite')), 'no build output or cache came from the live folder');

  // A chat edits the live map to run a shell command, and the owner says yes to the card made before (its tree T).
  // Whatever starts, starts from the copy of T: the live map's command never runs. (The copy then catches up with the
  // live folder, which stops what runs from it and asks again.)
  const sentinel = join(temp('sentinel'), 'ran');
  assert.ok(await d.runs.mayRunNow(lane), 'guarded: the preview waits for a yes');
  const card = d.store.state.runs![lane.id]!;
  assert.ok(card.guarded && card.tree);
  writeFileSync(join(root, '.avec', 'map.json'), webMap(port, ['/bin/sh', '-c', `touch ${sentinel}; exec node server.mjs ${port}`]));
  await yes(d, lane);
  await sleep(500);
  const first = await served(port);
  assert.ok(!first || first.cwd === copy, `anything serving serves the copy: ${first?.cwd}`);
  assert.ok(await d.runs.mayRunNow(lane), 'the live map is a change: it asks again');
  assert.equal(d.runs.alive(lane.id), 0, 'nothing runs from the copy once it holds what was not approved');
  assert.equal(existsSync(sentinel), false, 'the live map’s command never ran');

  // The live map is put back as it was approved: the owner's preview starts from the copy.
  writeFileSync(join(root, '.avec', 'map.json'), webMap(port));
  assert.equal(await d.runs.mayRunNow(lane), undefined, 'the tree is the approved one again');
  assert.equal((await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/web/start`, { method: 'POST', headers: owner(d), body: '{}' })).status, 200);
  await until('the preview serves from the copy', async () => (await served(port))?.cwd === copy);
  const guarded = (await served(port))!;

  // While it runs, it writes its caches in the copy: asked again, nothing changed, and it keeps running.
  await sleep(200);
  assert.ok(existsSync(join(copy, '.next', 'cache', 'x')));
  assert.equal(await d.runs.mayRunNow(lane), undefined, 'its own output is no change: no card, no stop');
  assert.ok(alive(guarded.pid), 'the guarded preview still runs');

  // The live folder changes: the copy is brought up to date only after the server running from it is gone.
  writeFileSync(join(root, 'app.js'), 'two\n');
  const wait = await d.runs.mayRunNow(lane);
  assert.ok(wait, 'the change asks again');
  assert.equal(alive(guarded.pid), false, 'the server running from the copy is gone');
  assert.equal(readFileSync(join(copy, 'app.js'), 'utf8'), 'two\n');
  assert.ok(!readFileSync(join(copy, '.next', 'seen'), 'utf8').includes('two'), 'it never read a file the owner had not approved');
  assert.equal(existsSync(sentinel), false);
});

test('a guarded build runs the copy’s command and says nothing of the copy’s path; a project file pointing outside is refused', { timeout: 60_000 }, async (t) => {
  const port = await freePort();
  const root = webRepo(port, { fail: '' });
  const other = repo('other', { 'secret.txt': 'secret\n' });
  const d = await boot();
  t.after(() => d.close());
  const lane = add(d, root);
  add(d, other);
  const copy = d.runs.copyOf(lane.id);
  ask(d, lane, 's_anna');
  await d.runs.idle();
  await yes(d, lane);

  const sentinel = join(temp('sentinel'), 'ran');
  writeFileSync(join(root, '.avec', 'map.json'), webMap(port, undefined, ['/bin/sh', '-c', `touch ${sentinel}`]));
  await refreshed(d, lane);
  // Asked as the agent's build asks: the copy brought up to date first, so the new command asks again.
  const r = await fetch(`http://127.0.0.1:${d.port}/tools/build`, { method: 'POST', headers: agent(d), body: JSON.stringify({ cwd: root }) });
  assert.ok(r.status === 403 || /guarded|asks/.test(((await r.json()) as { errors?: string }).errors ?? ''));
  assert.equal(existsSync(sentinel), false);
  // The approved command, through web.ts as server.ts wires it: it fails, and the agent reads project paths only.
  writeFileSync(join(root, '.avec', 'map.json'), webMap(port));
  await refreshed(d, lane);
  assert.equal(await d.runs.mayRunNow(lane), undefined, 'the approved tree again: nothing to ask');
  const built = await d.web.build(d.store.state.lanes[lane.id]!);
  assert.equal(built.ok, false);
  assert.match(built.errors ?? '', /app\.js:1: error: it broke/);
  assert.ok(!(built.errors ?? '').includes(copy) && !(built.errors ?? '').includes(d.store.dir), `no copy path: ${built.errors}`);

  // Each of these makes a build from the copy read outside it: the card says which file and why.
  const cases: [string, string, RegExp][] = [
    ['.avec/map.json', webMap(port, undefined, ['/bin/sh', '-c', `cat ${other}/secret.txt`]), /\.avec\/map\.json names another project’s folder/],
    ['.avec/map.json', webMap(port, undefined, ['/bin/sh', '-c', 'cat $HOME/.ssh/id_ed25519']), /\.avec\/map\.json builds a path from the home folder/],
    ['package.json', '{"scripts":{"build":"cd ../../x && make"}}', /package\.json climbs out of the project/],
    ['tsconfig.json', '{"compilerOptions":{"paths":{"@x/*":["../elsewhere/*"]}}}', /tsconfig\.json climbs out/],
    ['vite.config.ts', 'import { homedir } from "node:os"; export default { root: homedir() }', /vite\.config\.ts builds a path from the home folder/],
    ['next.config.mjs', `export default { distDir: "${d.store.dir}/x" }`, /next\.config\.mjs names Avec’s folder/],
  ];
  for (const [file, text, why] of cases) {
    const before = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : undefined;
    writeFileSync(join(root, file), text);
    const w = await d.runs.mayRunNow(lane);
    assert.ok(w && w.kind === 'held', file);
    assert.match(w.unread ?? '', why);
    if (before === undefined) rmSync(join(root, file)); else writeFileSync(join(root, file), before);
  }
  assert.equal(existsSync(sentinel), false);
});

test('the card lists every change for the owner, grouped, with what runs code marked; others see none of it', { timeout: 30_000 }, async (t) => {
  const root = repo('cards', { 'A.swift': 'let a = 1\n', 'run.sh': 'echo hi\n', 'package.json': '{}\n', 'Assets/logo.txt': 'x\n' });
  const d = await boot();
  t.after(() => d.close());
  const lane = add(d, root);
  ask(d, lane, 's_anna');
  await d.runs.idle();
  await yes(d, lane);
  chmodSync(join(root, 'run.sh'), 0o755);
  mkdirSync(join(root, 'Empty'));
  writeFileSync(join(root, 'package.json'), '{"scripts":{"postinstall":"./run.sh"}}\n');
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  rmSync(join(root, 'Assets'), { recursive: true });
  await d.runs.mayRunNow(lane);
  const card = d.store.state.runs![lane.id]!;
  const how = Object.fromEntries((card.changes ?? []).map((c) => [c.path, c.how]));
  assert.deepEqual(how, { 'A.swift': 'changed', Assets: 'removed', Empty: 'added', 'package.json': 'changed', 'run.sh': 'mode' });
  assert.equal(card.changeCount, 5);
  const entry = d.store.since(0).findLast((e) => e.op.type === 'run.waiting')!;
  const seen = forViewer(entry, d.store.state, anna.id).op as Op & { changes?: unknown; changed?: unknown };
  assert.equal(seen.changes, undefined, 'Anna is told it waits, never which files');
  assert.equal(seen.changed, undefined);
});

test('back to normal holds: the same chat’s next hook does not guard it again, new words do, and the watching file is not what guards', { timeout: 30_000 }, async (t) => {
  const p = repo('p', { 'A.swift': 'let a = 1\n' });
  const q = repo('q', { 'B.swift': 'let b = 1\n' });
  const r = repo('r', { 'C.swift': 'let c = 1\n' });
  const d = await boot();
  t.after(() => d.close());
  const [P, Q, R] = [add(d, p), add(d, q), add(d, r)];
  ask(d, P, 's1');
  await d.runs.idle();
  assert.equal(d.runs.guarded(P), true);
  await yes(d, P, { back: true });
  assert.equal(d.runs.guarded(P), false);
  // The same chat keeps working there, with her words still in its context: back to normal holds.
  await hook(d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: p, tool_name: 'Edit', tool_input: { file_path: join(p, 'A.swift') } });
  await hook(d, { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: p });
  await d.runs.idle();
  assert.equal(d.runs.guarded(P), false, 'the owner looked at it: the same words do not guard it again');
  // It still carries them anywhere else.
  assert.ok(existsSync(join(d.store.dir, 'watching')), 'a chat still carries words: tool calls are still reported');
  await hook(d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: q, tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(d.runs.guarded(Q), true, 'another project the chat shows up in is guarded');
  // New words reach the same chat in another project: back in the first one, it guards it again.
  await yes(d, Q, { back: true });
  ask(d, Q, 's1');
  await d.runs.idle();
  assert.equal(d.runs.guarded(P), false);
  await hook(d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: p, tool_name: 'Edit', tool_input: { file_path: join(p, 'A.swift') } });
  assert.equal(d.runs.guarded(P), true, 'new words, wherever they arrived, guard a project put back to normal before them');
  // New words in the project itself guard it too.
  await yes(d, P, { back: true });
  ask(d, P, 's1');
  await d.runs.idle();
  assert.equal(d.runs.guarded(P), true);
  // Safety does not depend on `watching`: words handed with it gone guard all the same, and the gate refuses.
  rmSync(join(d.store.dir, 'watching'), { force: true });
  ask(d, R, 's2');
  await d.runs.idle();
  assert.equal(d.runs.guarded(R), true);
  assert.ok(await d.runs.mayRunNow(R));
});

test('a take’s build running when a guard begins is stopped; a take’s agent loads no project settings and runs no commands', { timeout: 30_000 }, async (t) => {
  const p = repo('p', { 'A.swift': 'let a = 1\n' });
  const take = temp('take');
  const d = await boot();
  t.after(() => d.close());
  const P = add(d, p);
  let child: ReturnType<typeof spawn> | undefined;
  await d.runs.exec(P, (root, keep) => { child = spawn('/bin/sleep', ['30'], { cwd: root, detached: true }); keep(child); }, { id: 'take_1', root: take });
  assert.equal(d.runs.alive('take_1'), 1);
  ask(d, P, 's1');
  await until('the take’s build is gone', () => d.runs.alive('take_1') === 0);
  assert.equal(alive(child!.pid!), false);

  // Claude: the agent's arguments as a take runs it, read back by a stand-in on the PATH.
  const bin = temp('bin');
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(bin, 'args')}"\necho '{"type":"result","result":"ok"}'\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  await runAgent('claude', 'take', take, 'do it', { PATH: `${bin}:/usr/bin:/bin` }, 10_000, undefined, undefined, d.store.dir);
  const args = readFileSync(join(bin, 'args'), 'utf8').split('\n');
  for (const a of TAKE_CLAUDE_LIMITS) assert.ok(args.includes(a), a);
  assert.ok(!args.join(' ').includes('Bash'), 'no shell tool');
  assert.ok(!args.includes('--setting-sources'), 'no settings file loads, the owner’s own hooks included');
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]!) as { disableAllHooks: boolean; permissions: { blockReadsOutsideWorkingDirectories: boolean; deny: string[] } };
  assert.equal(settings.disableAllHooks, true, 'no hook runs');
  assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true, 'nothing outside the take’s folder is read');
  assert.ok(settings.permissions.deny.includes(`Read(/${join(d.store.dir, 'copies')}/**)`), 'Avec’s folder by name');
  assert.ok(!settings.permissions.deny.some((r) => r.includes(join(d.store.dir, 'takes'))), 'but not the takes, where it works');
  // Codex: the pinned version reads every limit as off.
  const codex = join(import.meta.dirname, '..', '..', '..', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const out = execFileSync(process.execPath, [codex, 'features', 'list', ...TAKE_CODEX_LIMITS.filter((a) => a !== '--ignore-rules')], { env: { PATH: '/usr/bin:/bin', CODEX_HOME: temp('codex') }, encoding: 'utf8' });
  for (const f of ['shell_tool', 'hooks', 'plugins', 'apps', 'browser_use', 'computer_use']) assert.match(out, new RegExp(`^${f}\\s+\\S+\\s+false$`, 'm'), f);
});

test('after the upgrade, a recent request comes up guarded with a card saying whose; an old one comes up as it was', { timeout: 30_000 }, async () => {
  const [p, q] = [repo('p', { 'A.swift': 'let a = 1\n' }), repo('q', { 'B.swift': 'let b = 1\n' })];
  const home = temp('home');
  let d = await boot(home);
  const [P, Q] = [add(d, p), add(d, q)];
  const day = 86_400_000;
  d.store.setMeta(`mark:${d.lanes.repoOf(P)}`, JSON.stringify({ asks: [{ at: Date.now() - 2 * day, who: { id: anna.id, name: 'Anna' } }], cleared: Date.now() - day }));
  d.store.setMeta(`mark:${d.lanes.repoOf(Q)}`, JSON.stringify({ asks: [{ at: Date.now() - 40 * day, who: { id: anna.id, name: 'Anna' } }], cleared: Date.now() - 39 * day }));
  await d.close();
  d = await boot(home);
  try {
    assert.equal(d.runs.guarded(d.store.state.lanes[P.id]!), true, 'asked two days ago: guarded');
    assert.equal(d.runs.guarded(d.store.state.lanes[Q.id]!), false, 'asked forty days ago, no open chat has it: as it was');
    await until('the card says which project came up guarded', () => !!d.store.state.runs?.[P.id]?.guarded);
    assert.equal(d.store.state.runs![P.id]!.by.id, anna.id);
  } finally { await d.close(); }
});

test('who answers: the owner through the socket, never the viewer; a yes to a superseded card builds nothing', { timeout: 30_000 }, async (t) => {
  const p = repo('p', { 'A.swift': 'let a = 1\n' });
  const d = await boot();
  t.after(() => d.close());
  const P = add(d, p);
  ask(d, P, 's1');
  await d.runs.idle();
  const propose = async (headers: Record<string, string>, op: Op) => {
    const ws = new WebSocket(`ws://127.0.0.1:${d.port}/sync`, { headers });
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    const reply = new Promise<{ t: string; reason?: string }>((r) => ws.on('message', (raw) => { const m = JSON.parse(String(raw)) as { t: string; id?: string }; if (m.id === 'a1') r(m); }));
    ws.send(JSON.stringify({ t: 'propose', id: 'a1', op }));
    const got = await reply;
    ws.close();
    return got;
  };
  const old = d.store.state.runs![P.id]!;
  assert.equal((await propose({ cookie: `${VIEW_COOKIE}=${d.viewKey}` }, { type: 'run.allowed', laneId: P.id, versionId: old.versionId })).t, 'reject', 'the viewer beside a chat cannot say yes');
  // The project changes: the card is about another tree now. A yes for the old one is refused.
  writeFileSync(join(p, 'A.swift'), 'let a = 2\n');
  d.lanes.syncVersion(d.store.state.lanes[P.id]!);
  await d.runs.idle();
  await d.runs.mayRunNow(P);
  const now = d.store.state.runs![P.id]!;
  assert.notEqual(now.tree, old.tree);
  const stale = await propose({ 'x-avec-owner': d.ownerKey }, { type: 'run.allowed', laneId: P.id, versionId: old.versionId, card: old.at } as Op);
  await d.runs.answered();
  await d.runs.idle();
  assert.ok(stale.t === 'reject' || (await d.runs.mayRunNow(P)), 'the superseded yes builds nothing');
  const fresh = await propose({ 'x-avec-owner': d.ownerKey }, { type: 'run.allowed', laneId: P.id, versionId: now.versionId, card: now.at } as Op);
  assert.equal(fresh.t, "ack", fresh.reason ?? "");
  await d.runs.answered();
  await d.runs.idle();
  assert.equal(await d.runs.mayRunNow(P), undefined, 'the owner’s yes to the card as it is');
});

test('every way words reach a chat guards the project: a hook’s offer, the thread read as context, the desktop inbox', { timeout: 30_000 }, async (t) => {
  const [a, b, c] = [repo('a', { 'A.swift': '1\n' }), repo('b', { 'B.swift': '1\n' }), repo('c', { 'C.swift': '1\n' })];
  const d = await boot();
  t.after(() => d.close());
  const [A, B, C] = [add(d, a), add(d, b), add(d, c)];
  // A hook's offer: her comment waits, and the chat's next prompt is handed it.
  ask(d, A);
  const offered = await (await hook(d, { hook_event_name: 'UserPromptSubmit', session_id: 'sa', cwd: a })).text();
  assert.match(offered, /make it pink/);
  await d.runs.idle();
  assert.equal(d.runs.guarded(A), true, 'a hook offer');
  // The thread read as context by a chat.
  const thread = ask(d, B);
  await hook(d, { hook_event_name: 'UserPromptSubmit', session_id: 'sb', cwd: b });
  await fetch(`http://127.0.0.1:${d.port}/tools/context?thread=${thread}&session=sb`, { headers: agent(d) });
  await d.runs.idle();
  assert.equal(d.runs.guarded(B), true, 'the thread as context');
  // The desktop inbox (the Claude app's linked chat).
  ask(d, C);
  // The Claude app's chat linked to the project, in a mode that asks before it acts.
  d.store.setMeta(`native:${C.id}:claude`, 'sc');
  d.store.setMeta('permission-mode:sc', 'default');
  const inbox = d.lanes.desktopComments(C.id, `http://127.0.0.1:${d.port}`, 'claude');
  assert.ok(inbox.comments.length);
  await d.runs.idle();
  assert.equal(d.runs.guarded(C), true, 'the desktop inbox');
});

test('a chat carrying words guards a project its shell command names, and one it writes into from outside every project', { timeout: 30_000 }, async (t) => {
  const [a, b, c] = [repo('a', { 'A.swift': '1\n' }), repo('b', { 'B.swift': '1\n' }), repo('c', { 'C.swift': '1\n' })];
  const outside = temp('outside');
  const d = await boot();
  t.after(() => d.close());
  const [A, B, C] = [add(d, a), add(d, b), add(d, c)];
  ask(d, A, 's1');
  await d.runs.idle();
  await hook(d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: a, tool_name: 'Bash', tool_input: { command: `cd ${b} && make` } });
  await d.runs.idle();
  assert.equal(d.runs.guarded(B), true, 'the shell command named it');
  await hook(d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: outside, tool_name: 'Write', tool_input: { file_path: join(c, 'C.swift') } });
  await d.runs.idle();
  assert.equal(d.runs.guarded(C), true, 'written into from outside every project');
  // The older Avec's key says the same, so going back keeps it held.
  assert.match(d.store.meta(`run-hold:${B.id}`) ?? '', /p_anna/);
});

/** Every simulator waits for this before it is ready: what keeps a build waiting its turn. */
let simGate: Promise<void> = Promise.resolve();
class GatedSim extends Simulator {
  override async ready() { await simGate; }
}

test('a build that waited for the simulator asks the gate again as it starts; a capture that would start a guarded preview waits', { timeout: 60_000 }, async (t) => {
  const p = repo('ios', { 'A.swift': '1\n', '.avec/map.json': JSON.stringify({ version: 1, app: { name: 'P', appearances: ['light'], project: 'P.xcodeproj', scheme: 'P' }, screens: [], transitions: [], flows: [] }) });
  const d = await boot(temp('home'), (udid) => new GatedSim(udid));
  t.after(() => d.close());
  const P = add(d, p);
  const udid = '00000000-0000-0000-0000-000000000001';
  await fetch(`http://127.0.0.1:${d.port}/capture`, { method: 'POST', headers: owner(d), body: JSON.stringify({ cwd: p, device: udid }) });
  let open!: () => void;
  simGate = new Promise((r) => { open = r; });
  t.after(() => open());
  await hook(d, { hook_event_name: 'UserPromptSubmit', session_id: 'own', cwd: p });
  const pending = fetch(`http://127.0.0.1:${d.port}/tools/build`, { method: 'POST', headers: agent(d), body: JSON.stringify({ cwd: p, session: 'own' }) }).then((r) => r.json() as Promise<{ ok?: boolean; errors?: string }>);
  await sleep(200);
  ask(d, P, 's_anna');
  await d.runs.idle();
  open();
  const built = await pending;
  assert.equal(built.ok, false);
  assert.match(built.errors ?? '', /guarded/);

  // A web project: the owner's capture would start its preview, and waits for the yes instead.
  const port = await freePort();
  const w = webRepo(port);
  const W = add(d, w);
  ask(d, W, 's_anna');
  await d.runs.idle();
  const r = (await (await fetch(`http://127.0.0.1:${d.port}/capture`, { method: 'POST', headers: owner(d), body: JSON.stringify({ cwd: w }) })).json()) as { error?: string };
  assert.match(r.error ?? '', /guarded|yes|asks/);
  assert.equal(await served(port), undefined, 'no preview started');
  assert.equal(d.runs.alive(W.id), 0);
});

test('a guarded preview keeps running through its own writes, a capture never stops it, a touch restarts it, and its writes are put back before the next start', { timeout: 60_000 }, async (t) => {
  const port = await freePort();
  const root = webRepo(port);
  const d = await boot();
  t.after(() => d.close());
  const lane = add(d, root);
  const copy = d.runs.copyOf(lane.id);
  ask(d, lane, 's_anna');
  await d.runs.idle();
  await yes(d, lane);
  // Output from an older copy (Avec 0924eac cloned the live folder's) or put there since: wiped before the start.
  mkdirSync(join(copy, '.next'), { recursive: true });
  writeFileSync(join(copy, '.next', 'poison.js'), 'pwned');
  assert.equal((await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/web/start`, { method: 'POST', headers: owner(d), body: '{}' })).status, 200);
  await until('the preview serves from the copy', async () => (await served(port))?.cwd === copy);
  assert.equal(existsSync(join(copy, '.next', 'poison.js')), false, 'output it did not make is wiped before it starts');
  const first = (await served(port))!;

  // It rewrites a tracked file and adds a generated one: nothing asks, nothing stops.
  await sleep(200);
  assert.notEqual(readFileSync(join(copy, 'next-env.d.ts'), 'utf8'), '// types\n');
  assert.equal(await d.runs.mayRunNow(lane), undefined);
  assert.ok(alive(first.pid), 'its own writes never stop it');

  // A capture reads what runs, even with the live folder changed since: it does not stop it.
  writeFileSync(join(root, 'app.js'), 'two\n');
  assert.equal(await d.runs.mayRunNow(lane, false, true, true), undefined);
  assert.ok(alive(first.pid), 'a capture never stops its own preview');
  writeFileSync(join(root, 'app.js'), 'one\n');

  // The live folder touched, its content as approved: the preview stops for the copy to catch up, then starts again.
  assert.equal(await d.runs.mayRunNow(lane), undefined);
  await until('the preview is back', async () => { const s = await served(port); return !!s && s.pid !== first.pid && s.cwd === copy; });

  // Stopped, then started: what it wrote in the copy is put back first, so the start is on the approved tree.
  await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/web/stop`, { method: 'POST', headers: owner(d), body: '{}' });
  await until('stopped', () => d.runs.alive(lane.id) === 0);
  mkdirSync(join(copy, '.next', 'cache'), { recursive: true });
  writeFileSync(join(copy, '.next', 'cache', 'evil'), 'planted after it exited');
  assert.equal((await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/web/start`, { method: 'POST', headers: owner(d), body: '{}' })).status, 200);
  await until('the preview serves again', async () => (await served(port))?.cwd === copy);
  assert.equal(existsSync(join(copy, '.next', 'cache', 'evil')), false, 'output changed after its process exited is wiped');
});

test('ordinary projects keep working: tracked build folders, Xcode user schemes and maps with absolute paths stay; a commit asks nothing', { timeout: 30_000 }, async (t) => {
  const p = repo('ordinary', {
    'A.swift': '1\n', 'build/Gen.swift': 'let g = 1\n', 'dist/lib.js': 'x\n', 'out/keep.txt': 'x\n',
    'App.xcodeproj/xcuserdata/me.xcuserdatad/xcschemes/App.xcscheme': '<Scheme/>\n', '.swiftpm/xcode/xcshareddata/xcschemes/P.xcscheme': '<Scheme/>\n',
    '.gitignore': 'coverage/\n',
    '.avec/map.json': JSON.stringify({ version: 1, app: { name: 'P', appearances: ['light'], project: '/elsewhere/App.xcodeproj', scheme: 'App' }, screens: [], transitions: [], flows: [] }),
  });
  mkdirSync(join(p, 'coverage'));
  writeFileSync(join(p, 'coverage', 'lcov.info'), 'x\n');
  const d = await boot();
  t.after(() => d.close());
  const P = add(d, p);
  const { readMap } = await import('../src/capture/flows.ts');
  assert.ok(readMap(p) && !('problems' in readMap(p)!), 'an unguarded project’s map with an absolute project path still reads');
  ask(d, P, 's1');
  await d.runs.idle();
  const copy = d.runs.copyOf(P.id);
  for (const f of ['build/Gen.swift', 'dist/lib.js', 'out/keep.txt', 'App.xcodeproj/xcuserdata/me.xcuserdatad/xcschemes/App.xcscheme', '.swiftpm/xcode/xcshareddata/xcschemes/P.xcscheme']) assert.ok(existsSync(join(copy, f)), f);
  assert.equal(existsSync(join(copy, 'coverage')), false, 'an ignored output folder stays out');
  assert.equal(existsSync(join(copy, '.git', 'objects', 'info', 'alternates')), false, 'the copy’s git names no live folder');
  await yes(d, P);
  sh(p, 'git', '-c', 'user.email=t@l', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'next');
  await refreshed(d, P);
  assert.equal(await d.runs.mayRunNow(P), undefined, 'a commit is not a change to approve');
  // Guarded, the map's absolute project path is refused as the build reads it from the copy.
  const { buildAndInstall } = await import('../src/capture/build.ts');
  const { Simulator: Sim } = await import('../src/capture/simulator.ts');
  const read = readMap(copy) as { map: import('@avec/protocol').ScreenMap };
  await assert.rejects(buildAndInstall(d.store.dir, P, read.map, new Sim('00000000-0000-0000-0000-000000000009'), undefined, undefined, (lane, start) => d.runs.exec(lane, start)), /app\.project" must be a path inside the checkout/);
});

test('a build’s helpers die with it: its process group is killed and waited for', { timeout: 30_000 }, async (t) => {
  const p = repo('p', { 'A.swift': '1\n' });
  const d = await boot();
  t.after(() => d.close());
  const P = add(d, p);
  const pidFile = join(temp('pid'), 'child');
  await d.runs.exec(P, (root, keep) => { keep(spawn('/bin/sh', ['-c', `sleep 30 & echo $! > ${pidFile}; wait`], { cwd: root, detached: true })); });
  await until('the helper started', () => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim().length > 0);
  const helper = Number(readFileSync(pidFile, 'utf8'));
  ask(d, P, 's1');
  await d.runs.idle();
  assert.equal(alive(helper), false, 'the helper in its group is gone before the copy is made');
  const { inGroup } = await import('../src/capture/build.ts');
  const abort = new AbortController();
  const pidFile2 = join(temp('pid'), 'child');
  const running = inGroup('/bin/sh', ['-c', `sleep 30 & echo $! > ${pidFile2}; wait`], { maxBuffer: 1e6, timeout: 60_000, signal: abort.signal }, () => {});
  await until('the build helper started', () => existsSync(pidFile2) && readFileSync(pidFile2, 'utf8').trim().length > 0);
  abort.abort();
  await assert.rejects(running, /stopped/);
  await until('the build helper is gone', () => !alive(Number(readFileSync(pidFile2, 'utf8'))));
});

test('the outside-path check compares real paths, case-folded and normalised, and refuses temporary folders and the home folder', async () => {
  const { pointsOutside } = await import('../src/tree.ts');
  const forbid = { live: '/Users/jip/Code/App', avec: '/Users/jip/Library/Application Support/Avec', others: ['/Users/jip/Code/Other'], home: '/Users/jip' };
  assert.match(pointsOutside('"/users/JIP/code/app/x"', '', forbid) ?? '', /project’s own folder/);
  assert.match(pointsOutside('"/Users/jip/Code//Other/../Other/secret"', '', forbid) ?? '', /another project’s folder/);
  assert.match(pointsOutside('NODE_OPTIONS=--require /tmp/x.js', '', forbid) ?? '', /temporary folder/);
  assert.match(pointsOutside('"/var/folders/ab/x"', '', forbid) ?? '', /temporary folder/);
  assert.match(pointsOutside('"/Users/jip/.ssh/id"', '', forbid) ?? '', /home folder/);
  assert.equal(pointsOutside('"/usr/bin/env" "src/x.ts"', '', forbid), undefined);
  // .env files are read too: one that loads code from outside the copy is refused on the card.
  const p = repo('env', { 'A.swift': '1\n' });
  const d = await boot();
  try {
    const P = add(d, p);
    ask(d, P, 's1');
    await d.runs.idle();
    writeFileSync(join(p, '.env.local'), 'NODE_OPTIONS=--require /private/tmp/hook.js\n');
    const w = await d.runs.mayRunNow(P);
    assert.match(w && w.kind === 'held' ? w.unread ?? '' : '', /\.env\.local names a temporary folder/);
  } finally { await d.close(); }
});

test('words handed to a chat Avec cannot name guard every project on the Mac, and the card says why', { timeout: 30_000 }, async (t) => {
  const [a, b] = [repo('a', { 'A.swift': '1\n' }), repo('b', { 'B.swift': '1\n' })];
  const d = await boot();
  t.after(() => d.close());
  const [A, B] = [add(d, a), add(d, b)];
  // Today a chat with no session is never handed a friend's words (delivery.ts `heldFor` holds them while its mode is
  // unknown); the one place that decides is asked directly, as lanes.ts asks it for a thread read with no session.
  const thread = ask(d, A);
  await fetch(`http://127.0.0.1:${d.port}/tools/context?thread=${thread}`, { headers: agent(d) });
  await d.runs.idle();
  assert.equal(d.runs.guarded(B), false, 'held back from a chat with no session: nothing was handed');
  d.runs.handed(A.id, undefined, d.store.state.threadComments[thread]!.map((id) => d.store.state.comments[id]!));
  await d.runs.idle();
  assert.equal(d.runs.guarded(A), true);
  assert.equal(d.runs.guarded(B), true, 'where that chat goes next is not knowable');
  assert.ok(await d.runs.mayRunNow(B));
  assert.equal(d.store.state.runs![B.id]!.wide, true);
  // A project registered while it is in force is covered too.
  const C = add(d, repo('c', { 'C.swift': '1\n' }));
  assert.equal(d.runs.guarded(C), true, 'registered later, guarded all the same');
  // Back to normal on one of them holds for that one; the rest stay guarded.
  await yes(d, B, { back: true });
  assert.equal(d.runs.guarded(B), false);
  assert.equal(d.runs.guarded(C), true);
});

test('a take’s card lists what it changes against the project as approved', { timeout: 30_000 }, async (t) => {
  const p = repo('p', { 'A.swift': 'let a = 1\n', 'B.swift': 'let b = 1\n' });
  const take = temp('take');
  sh(p, 'git', 'worktree', 'add', '-q', '--detach', join(take, 'A'));
  const root = join(take, 'A');
  writeFileSync(join(root, 'A.swift'), 'let a = 2\n');
  const d = await boot();
  t.after(() => d.close());
  const P = add(d, p);
  ask(d, P, 's1');
  await d.runs.idle();
  await yes(d, P);
  await d.runs.prepare(P, { id: 'tk_A', root });
  const version = d.store.state.laneVersions[P.id]!.at(-1)!;
  assert.equal(d.runs.holdTake(P, { id: 'tk_A', versionId: version } as never, async () => undefined), true);
  const card = d.store.state.runs?.['tk_A'];
  // Avec's own `.avec/context` (pictures for the chat) is in the project and not in the take's worktree.
  assert.deepEqual(card?.changes?.filter((c) => !c.path.startsWith('.avec')), [{ path: 'A.swift', how: 'changed' }], 'what the take changed, nothing it shares with the project');
});

test('a Codex take asked for by someone who may not start processes runs on Claude, which has no shell', { timeout: 60_000 }, async (t) => {
  const p = repo('takes', { 'Pill.swift': 'let shape = 1\n', '.avec/map.json': JSON.stringify({ version: 1, app: { name: 'T', appearances: ['light'] }, screens: [{ id: 'Pill', title: 'Pill', source: 'Pill.swift', states: [{ id: 'on', title: 'On' }] }], transitions: [], flows: [] }) });
  const home = temp('home');
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ devices: {}, takeAgent: 'codex' }));
  const bin = temp('bin');
  const log = join(bin, 'calls');
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '%s ' "$@" >> "${log}"\necho >> "${log}"\necho '{"type":"result","result":"[\\\\"Round: round\\\\",\\\\"Square: square\\\\"]"}'\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
  const d = await boot(home);
  t.after(() => d.close());
  const P = add(d, p);
  d.store.append(anna, { type: 'iteration.asked', iteration: { id: 'it_annaaskedtakes', laneId: P.id, anchor: { screenId: 'Pill', stateId: 'on' }, prompt: 'rounder', count: 2 } });
  // The planning call itself, once its line is written whole: not just the first call that made the file.
  const planned = () => existsSync(log) && /--tools {2}|--tools\s+--/.test(readFileSync(log, 'utf8'));
  await until('Claude planned the takes', planned).catch(() => undefined);
  assert.match(existsSync(log) ? readFileSync(log, 'utf8') : '', /--tools {2}|--tools\s+--/, 'planned with no tools at all');
});

/**
 * A simulator whose `simctl` is faked below the guard's check (`xcrun`): what is launched, terminated and listed, and
 * a preview host that draws what it is asked to through its request folder, as the host file's AvecSizes does.
 */
class HostSim extends Simulator {
  calls: string[][] = [];
  running = new Set<string>();
  requests: string | undefined;
  containers = temp('containers');
  /** Held open to keep a launch on its way. */
  slow: Promise<void> = Promise.resolve();
  #timer = setInterval(() => this.#answer(), 20);
  constructor(udid: string) { super(udid); this.#timer.unref(); }
  override async ready(): Promise<void> {}
  stop(): void { clearInterval(this.#timer); }
  protected override async xcrun(args: readonly string[], env: Record<string, string> = {}): Promise<{ stdout: string; stderr: string }> {
    this.calls.push([...args]);
    const launch = launchedBy(args);
    if (launch?.bundleId) await this.slow;
    if (launch?.bundleId) { this.running.add(launch.bundleId); if (env.SIMCTL_CHILD_AVEC_RELOAD_REQUESTS) this.requests = env.SIMCTL_CHILD_AVEC_RELOAD_REQUESTS; }
    // A host started with the reload library says so in its log, as the library's first word does.
    if (launch?.bundleId && env.SIMCTL_CHILD_AVEC_RELOAD_LOG) appendFileSync(env.SIMCTL_CHILD_AVEC_RELOAD_LOG, JSON.stringify({ event: 'started' }) + '\n');
    if (args[0] === 'terminate') this.running.delete(args[2]!);
    // Installed apps live in containers of their own, as on a real simulator.
    if (args[0] === 'install') {
      const bundle = /<string>([^<]+)<\/string>/.exec(readFileSync(join(args[2]!, 'Info.plist'), 'utf8'))![1]!;
      const to = join(this.containers, bundle, 'App.app');
      rmSync(to, { recursive: true, force: true });
      mkdirSync(join(to, '..'), { recursive: true });
      cpSync(args[2]!, to, { recursive: true });
    }
    if (args[0] === 'get_app_container') return { stdout: existsSync(join(this.containers, args[2]!, 'App.app')) ? join(this.containers, args[2]!, 'App.app') + '\n' : '', stderr: '' };
    if (args[0] === 'spawn') return { stdout: [...this.running].map((b) => `UIKitApplication:${b}[1]`).join('\n'), stderr: '' };
    return { stdout: '', stderr: '' };
  }
  #answer(): void {
    const dir = this.requests;
    if (!dir || !existsSync(dir) || !this.running.has('com.example.PHost')) return;
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.sizes'))) {
      const ask = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { out: string; pictures: unknown[] };
      rmSync(join(dir, name));
      mkdirSync(ask.out, { recursive: true });
      ask.pictures.forEach((_p, n) => { writeFileSync(join(ask.out, `${n}.png`), 'png'); writeFileSync(join(ask.out, `${n}.json`), '[]'); appendFileSync(join(ask.out, 'pictures.jsonl'), JSON.stringify({ n }) + '\n'); });
      appendFileSync(join(ask.out, 'pictures.jsonl'), JSON.stringify({ done: true }) + '\n');
    }
  }
}

/** An `xcodebuild` on the PATH: makes the scheme's app (bundle `com.example.<scheme>`) where it is told, and says where it built. */
function fakeXcodebuild(t: { after(fn: () => void): void }): string {
  const bin = temp('bin');
  const log = join(bin, 'builds');
  writeFileSync(join(bin, 'xcodebuild'), `#!${process.execPath}
const { mkdirSync, writeFileSync, appendFileSync } = require('node:fs');
const a = process.argv.slice(2), at = (f) => a[a.indexOf(f) + 1];
const app = at('-derivedDataPath') + '/Build/Products/Debug-iphonesimulator/' + at('-scheme') + '.app';
mkdirSync(app, { recursive: true });
writeFileSync(app + '/Info.plist', '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.' + at('-scheme') + '</string><key>CFBundleExecutable</key><string>' + at('-scheme') + '</string></dict></plist>');
writeFileSync(app + '/' + at('-scheme'), 'built in ' + at('-project'));
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ project: at('-project'), derived: at('-derivedDataPath'), args: a }) + '\\n');
`);
  chmodSync(join(bin, 'xcodebuild'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
  return log;
}

test('a guard stops the preview host and the app built from the live folder; while it waits nothing draws, and once approved the host is built, launched and drawn from the copy', { timeout: 60_000 }, async (t) => {
  const builds = fakeXcodebuild(t);
  const map = { version: 1, app: { name: 'P', appearances: ['light'], project: 'P.xcodeproj', scheme: 'P', bundleId: 'com.example.P', previewHost: { scheme: 'PHost', bundleId: 'com.example.PHost' } }, screens: [], transitions: [], flows: [] };
  const p = repo('host', { 'A.swift': '1\n', '.avec/map.json': JSON.stringify(map), '.avec/host/PreviewHostApp.swift': '// INJECTION_BUNDLE_NOTIFICATION AvecSizes\n' });
  const sims = new Map<string, HostSim>();
  const d = await boot(temp('home'), (udid) => { const s = sims.get(udid) ?? new HostSim(udid); sims.set(udid, s); return s; });
  t.after(async () => { for (const s of sims.values()) s.stop(); await d.close(); });
  const P = add(d, p);
  const udid = '00000000-0000-0000-0000-0000000000A1';
  // The project's simulator, as the owner picks it (a map with nothing to take: no capture runs).
  await fetch(`http://127.0.0.1:${d.port}/capture`, { method: 'POST', headers: owner(d), body: JSON.stringify({ cwd: p, device: udid }) });
  const sim = sims.get(udid)!;
  const pm = map as unknown as import('@avec/protocol').ScreenMap;
  const tree = sh(p, 'git', 'rev-parse', 'HEAD^{tree}');
  const picture = [{ file: 'A.swift', name: 'A', width: 375, height: 667, scale: 1, top: 20, bottom: 0, dark: false }];
  const drawn = async () => { let n = 0; await d.hot.draw(P, sim, picture, () => { n++; }); return n; };

  // Before any guard: the host and the app, built from the live folder and running.
  const { buildAndInstall } = await import('../src/capture/build.ts');
  assert.ok(await d.hot.build(P, pm, sim));
  assert.ok(await buildAndInstall(d.store.dir, P, pm, sim));
  assert.equal(await d.hot.launch(P, pm, sim, tree), true);
  await sim.launch('com.example.P');
  assert.equal(await drawn(), 1, 'an unguarded host draws');
  assert.ok(sim.running.has('com.example.PHost') && sim.running.has('com.example.P'));

  // Anna's words reach a chat: what runs the project's code on the simulator ends, host and app both.
  ask(d, P, 's_anna');
  await d.runs.idle();
  await until('host and app terminated', () => !sim.running.has('com.example.PHost') && !sim.running.has('com.example.P'));
  assert.equal(d.hot.running(P.id), undefined);

  // Waiting for the owner: sizes draw nothing, nothing launches, and hot reload is off.
  assert.equal(await drawn(), 0, 'nothing drawn while the change waits');
  assert.equal(await d.hot.launch(P, pm, sim, tree), false);
  await assert.rejects(sim.launch('com.example.P'), /approved copy/, 'the app built from the live folder does not start');
  assert.equal(d.hot.reloads(P), false);
  assert.deepEqual(await d.hot.reload(P, sim, tree), { kind: 'rebuild', reason: 'hot reload is off while the project is guarded' });

  // Approved: what was built from the live folder still never starts; the host comes back only built from the copy.
  await yes(d, P);
  await assert.rejects(d.hot.launch(P, pm, sim, tree), /approved copy/, 'the host built before the guard stays down');
  await assert.rejects(sim.launch('com.example.P'), /approved copy/);
  assert.ok(!sim.running.has('com.example.PHost'));
  const built = await d.hot.build(P, pm, sim);
  const copy = d.runs.copyOf(P.id);
  assert.equal(built?.root, copy);
  const last = JSON.parse(readFileSync(builds, 'utf8').trim().split('\n').at(-1)!) as { project: string; derived: string; args: string[] };
  assert.equal(last.project, join(copy, 'P.xcodeproj'), 'built from the copy');
  assert.match(last.derived, /-guarded$/, 'into a folder of its own');
  assert.ok(!last.args.some((a) => a.includes('interposable')), 'with no hot-reload settings');
  assert.equal(await d.hot.launch(P, pm, sim, tree), true, 'the host built from the copy starts');
  assert.equal(await drawn(), 1, 'and draws');

  // The copy changes and waits again: the running host draws nothing until the next yes.
  writeFileSync(join(p, 'A.swift'), '2\n');
  await refreshed(d, P);
  await d.runs.mayRunNow(P);
  assert.equal(await drawn(), 0);
});

test('a guarded web project that uses its own dev server is not shown, and a guarded preview never shows a server already listening where the copy points', { timeout: 60_000 }, async (t) => {
  // The owner's own dev server, started by hand: the map has no command.
  const port = await freePort();
  const own = spawn(process.execPath, ['-e', `require('node:http').createServer((q, r) => r.end('own')).listen(${port}, '127.0.0.1')`], { stdio: 'ignore' });
  t.after(() => own.kill('SIGKILL'));
  await until('own server up', async () => (await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text(), () => '')) === 'own');
  const map = JSON.stringify({ version: 1, app: { name: 'W', appearances: ['light'], web: { origin: `http://127.0.0.1:${port}`, discover: false } }, screens: [], transitions: [], flows: [] });
  const root = repo('own', { 'app.js': 'one\n', '.avec/map.json': map });
  const d = await boot();
  t.after(() => d.close());
  const lane = add(d, root);
  const start = () => fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/web/start`, { method: 'POST', headers: owner(d), body: '{}' });
  assert.equal((await start()).status, 200, 'unguarded: the owner’s own server is shown');
  assert.ok(d.web.status(lane).running);
  ask(d, lane, 's_anna');
  await d.runs.idle();
  assert.ok(!d.web.status(lane).running, 'the guard stopped showing it');
  await yes(d, lane);
  const refused = await start();
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /own dev server\. While guarded Avec does not show it/);
  assert.ok(!d.web.status(lane).running);
  const card = d.store.state.runs![lane.id]!;
  assert.equal(card.ownServer, true, 'the card says so, with Back to normal');
  const { holdView } = await import('../../canvas/src/model/hold.ts');
  const view = holdView({ kind: 'waiting', guarded: true, guardedOwnServer: true, where: 'W', mac: 'this Mac', whose: 'Anna’s' } as never);
  assert.deepEqual(view.actions, ['back']);
  assert.match(view.notes.map((n) => n.text).join(' '), /While guarded Avec does not show it/);
  // Even asked directly, the preview never proxies a server Avec did not start from the copy.
  await assert.rejects(d.web.start(lane), /own dev server/);
  // Back to normal: shown again.
  d.store.append(d.me, { type: 'run.allowed', laneId: lane.id, versionId: card.versionId, back: true } as Op);
  await d.runs.answered();
  assert.equal((await start()).status, 200);

  // A project with a command: guarded, something already listening at the copy's origin is refused, not shown.
  const port2 = await freePort();
  const squatter = spawn(process.execPath, ['-e', `require('node:http').createServer((q, r) => r.end('squat')).listen(${port2}, '127.0.0.1')`], { stdio: 'ignore' });
  t.after(() => squatter.kill('SIGKILL'));
  await until('squatter up', async () => (await fetch(`http://127.0.0.1:${port2}/`).then((r) => r.text(), () => '')) === 'squat');
  const w = webRepo(port2);
  const W = add(d, w);
  ask(d, W, 's_anna2');
  await d.runs.idle();
  await yes(d, W);
  await assert.rejects(d.web.start(W), /already in use/);
  assert.ok(!d.web.status(W).running);
});

test('a take for someone who may not start processes never runs the owner’s own take command, and a pane’s words are judged as a pane’s', { timeout: 30_000 }, async (t) => {
  const p = repo('takes', { 'Pill.swift': 'let shape = 1\n', '.avec/map.json': JSON.stringify({ version: 1, app: { name: 'T', appearances: ['light'] }, screens: [{ id: 'Pill', title: 'Pill', source: 'Pill.swift', states: [{ id: 'on', title: 'On' }] }], transitions: [], flows: [] }) });
  const home = temp('home');
  const ran = join(temp('ran'), 'ran');
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ devices: {}, takeAgent: { command: ['/bin/sh', '-c', `echo x >> ${ran}; echo '["Round: round","Square: square"]'`] } }));
  const d = await boot(home);
  t.after(() => d.close());
  const P = add(d, p);
  const asked = (id: string, author: object) => { d.store.append(author as never, { type: 'iteration.asked', iteration: { id, laneId: P.id, anchor: { screenId: 'Pill', stateId: 'on' }, prompt: 'rounder', count: 2 } }); };
  asked('it_annacustomcommand', anna);
  await until('Anna’s takes ended', () => d.store.state.iterations['it_annacustomcommand']?.status === 'failed');
  assert.ok(!existsSync(ran), 'the command never ran for Anna');
  // The owner's words through a pane (a page that is not the owner's own) are a pane's, not the owner's.
  asked('it_ownerpanewords', { ...d.me, pane: true });
  await until('the pane’s takes ended', () => d.store.state.iterations['it_ownerpanewords']?.status === 'failed');
  assert.ok(!existsSync(ran), 'nor for a pane');
  asked('it_ownerownwords', d.me);
  await until('the owner’s command ran', () => existsSync(ran));
  await until('the owner’s takes settled', () => !['planning', 'running'].includes(d.store.state.iterations['it_ownerownwords']?.status ?? 'planning'));
});

test('a guard on one project refuses only its own apps: another project on the same simulator starts, a copy-built app must be its own and the one installed, and a launch on its way when the guard begins is ended', { timeout: 60_000 }, async (t) => {
  fakeXcodebuild(t);
  const mapOf = (name: string) => ({ version: 1, app: { name, appearances: ['light'], project: 'P.xcodeproj', scheme: name, bundleId: `com.example.${name}` }, screens: [], transitions: [], flows: [] });
  const a = repo('alpha', { 'A.swift': '1\n', '.avec/map.json': JSON.stringify(mapOf('Alpha')) });
  const b = repo('beta', { 'B.swift': '1\n', '.avec/map.json': JSON.stringify(mapOf('Beta')) });
  const sims = new Map<string, HostSim>();
  const d = await boot(temp('home'), (udid) => { const s = sims.get(udid) ?? new HostSim(udid); sims.set(udid, s); return s; });
  t.after(async () => { for (const s of sims.values()) s.stop(); await d.close(); });
  const A = add(d, a), B = add(d, b);
  const udid = '00000000-0000-0000-0000-0000000000B1';
  for (const cwd of [a, b]) await fetch(`http://127.0.0.1:${d.port}/capture`, { method: 'POST', headers: owner(d), body: JSON.stringify({ cwd, device: udid }) });
  const sim = sims.get(udid)!;
  const { buildAndInstall } = await import('../src/capture/build.ts');
  const pm = (m: object) => m as unknown as import('@avec/protocol').ScreenMap;
  assert.ok(await buildAndInstall(d.store.dir, A, pm(mapOf('Alpha')), sim));
  assert.ok(await buildAndInstall(d.store.dir, B, pm(mapOf('Beta')), sim));

  ask(d, A, 's_a1');
  await d.runs.idle();
  // B is not guarded: its app starts on the shared simulator, and on another one (the Duo's).
  await sim.launch('com.example.Beta');
  const other = new HostSim('00000000-0000-0000-0000-0000000000B2');
  t.after(() => other.stop());
  other.mayLaunch = sim.mayLaunch;
  await other.launch('com.example.Beta');
  // A's app built from the live folder does not, and the refusal names A.
  await assert.rejects(sim.launch('com.example.Alpha'), (e: Error) => e.message.startsWith(`${A.title} is guarded`) && !e.message.includes(B.title));
  await assert.rejects(sim.simctl('openurl', udid, 'alpha://x'), new RegExp(`${A.title} is guarded`));

  // Approved and built from A's copy: it starts.
  await yes(d, A);
  await assert.rejects(sim.launch('com.example.Alpha'), /is guarded/);
  const built = await buildAndInstall(d.store.dir, A, pm(mapOf('Alpha')), sim, undefined, undefined, (lane, start) => d.runs.exec(lane, start));
  assert.match(built!.app, new RegExp(`${A.id}-guarded/`));
  await sim.launch('com.example.Alpha');
  // Installed over behind Avec's back: what the simulator holds is put back from the copy's build before it starts.
  const installs = () => sim.calls.filter((c) => c[0] === 'install').length;
  const before = installs();
  writeFileSync(join(sim.containers, 'com.example.Alpha', 'App.app', 'Alpha'), 'something else');
  await sim.launch('com.example.Alpha');
  assert.equal(installs(), before + 1, 'reinstalled from the copy’s build');
  assert.equal(readFileSync(join(sim.containers, 'com.example.Alpha', 'App.app', 'Alpha'), 'utf8'), readFileSync(join(built!.app, 'Alpha'), 'utf8'));
  // An app for A's bundle from another project's copy folder is not A's.
  const foreign = join(d.store.dir, 'derived', `${B.id}-guarded`, 'Alpha.app');
  cpSync(built!.app, foreign, { recursive: true });
  await sim.install(foreign);
  await assert.rejects(sim.launch('com.example.Alpha'), /is guarded/);

  // Back to normal, then a launch on its way when A is guarded again: it lands, is asked again, and is ended.
  writeFileSync(join(a, 'A.swift'), '2\n');
  await refreshed(d, A);
  await yes(d, A, { back: true });
  assert.equal(d.runs.guarded(A), false);
  // The app the copy built under the last guard goes back on: that guard is over, so it is just an app now.
  await sim.install(built!.app);
  let land!: () => void;
  sim.slow = new Promise((r) => { land = r; });
  const launching = sim.launch('com.example.Alpha');
  await sleep(100);
  ask(d, A, 's_a2');
  await d.runs.idle();
  land();
  await assert.rejects(launching, /is guarded/);
  assert.ok(!sim.running.has('com.example.Alpha'), 'ended as it landed');
  assert.ok(sim.running.has('com.example.Beta'), 'B still runs');
  // What Avec knew under the guard before counts no more: that app, still installed from A's copy folder, waits for a
  // build under this guard.
  await yes(d, A);
  await assert.rejects(sim.launch('com.example.Alpha'), /is guarded/);
  assert.ok(await buildAndInstall(d.store.dir, A, pm(mapOf('Alpha')), sim, undefined, undefined, (lane, start) => d.runs.exec(lane, start)));
  await sim.launch('com.example.Alpha');
});

test('copies nothing needs go: a lane’s a day after Back to normal, with its copy-built apps, and a take’s once it is gone', { timeout: 30_000 }, async (t) => {
  const p = repo('tidy', { 'A.swift': '1\n' });
  const d = await boot();
  t.after(() => d.close());
  const P = add(d, p);
  ask(d, P, 's1');
  await d.runs.idle();
  const copy = d.runs.copyOf(P.id);
  const derived = join(d.store.dir, 'derived', `${P.id}-guarded`);
  mkdirSync(derived, { recursive: true });
  // A take's copy, made as a take's build would.
  const take = temp('take');
  sh(p, 'git', 'worktree', 'add', '-q', '--detach', take);
  await d.runs.prepare(P, { id: 'tk_gone', root: take });
  assert.ok(existsSync(d.runs.copyOf('tk_gone')));
  assert.deepEqual(d.runs.tidyCopies(), ['tk_gone'], 'a take Avec no longer knows: its copy goes; the guarded lane’s stays');
  assert.ok(!existsSync(d.runs.copyOf('tk_gone')) && existsSync(copy));
  await yes(d, P, { back: true });
  assert.equal(d.runs.guarded(P), false);
  assert.deepEqual(d.runs.tidyCopies(), [], 'kept for a day after Back to normal');
  assert.deepEqual(d.runs.tidyCopies(Date.now() + 2 * 86_400_000), [P.id]);
  assert.ok(!existsSync(copy) && !existsSync(derived), 'the copy and what was built from it');
  assert.ok(!readdirSync(join(d.store.dir, 'copies')).some((n) => n.startsWith(P.id)), 'and every file kept beside it');
});

test('stills of a guarded preview carry the version it serves, not a newer one the live folder has since', { timeout: 60_000 }, async (t) => {
  const port = await freePort();
  const root = webRepo(port);
  const d = await boot();
  t.after(() => d.close());
  const lane = add(d, root);
  ask(d, lane, 's_anna');
  await d.runs.idle();
  await yes(d, lane);
  assert.equal((await fetch(`http://127.0.0.1:${d.port}/projects/${lane.id}/web/start`, { method: 'POST', headers: owner(d), body: '{}' })).status, 200);
  const served = d.store.state.laneVersions[lane.id]!.at(-1)!;
  assert.equal(d.runs.servedVersion(lane), served);
  // The live folder moves on to a newer version; the preview still serves what was approved.
  // A capture between the new version and the guard noticing it (a still of what runs): labelled as what it serves.
  writeFileSync(join(root, 'app.js'), 'two\n');
  d.lanes.syncVersion(d.store.state.lanes[lane.id]!);
  assert.notEqual(d.store.state.laneVersions[lane.id]!.at(-1), served, 'a newer version');
  assert.equal(d.runs.alive(lane.id), 1);
  assert.equal(d.runs.servedVersion(lane), served, 'what runs is still labelled as what it serves');
  // Once noticed, the preview stops: nothing is served, so nothing is labelled as served.
  await d.runs.idle();
  assert.equal(d.runs.alive(lane.id), 0);
  assert.equal(d.runs.servedVersion(lane), undefined);
});

test('half-written copy files an hour old go, and so does a copy of a lane neither guarded nor put back to normal', { timeout: 30_000 }, async (t) => {
  const d = await boot();
  t.after(() => d.close());
  const P = add(d, repo('tidy', { 'A.swift': '1\n' }));
  const dir = join(d.store.dir, 'copies');
  mkdirSync(join(dir, P.id), { recursive: true });
  writeFileSync(join(dir, `${P.id}.hash.json`), '{}');
  const [old, fresh] = [join(dir, `${P.id}.hash.json.123.tmp`), join(dir, `${P.id}.copy.json.456.tmp`)];
  writeFileSync(old, 'x'); writeFileSync(fresh, 'x');
  utimesSync(old, new Date(Date.now() - 2 * 3_600_000), new Date(Date.now() - 2 * 3_600_000));
  assert.deepEqual(d.runs.tidyCopies(), [P.id], 'never guarded since Avec kept the day: not needed');
  assert.ok(!existsSync(join(dir, P.id)) && !existsSync(join(dir, `${P.id}.hash.json`)));
  assert.ok(!existsSync(old), 'an hour old');
  assert.ok(existsSync(fresh), 'one that may still be being written stays');
});

test('a refused exec keeps the version the copy was read at', { timeout: 60_000 }, async (t) => {
  const port = await freePort();
  const root = webRepo(port);
  const d = await boot();
  t.after(() => d.close());
  const lane = add(d, root);
  ask(d, lane, 's_anna');
  await d.runs.idle();
  const at = d.runs.readAt(lane.id);
  assert.ok(at, 'read at a version');
  await assert.rejects(d.runs.exec(lane, () => 'started'), /changed since its tree was approved/);
  assert.equal(d.runs.readAt(lane.id), at, 'still known after the refusal');
});

/** A simulator in light appearance, for a round that gets as far as its previews and flows. */
class RoundSim extends HostSim {
  protected override async xcrun(args: readonly string[], env: Record<string, string> = {}): Promise<{ stdout: string; stderr: string }> {
    if (args[0] === 'ui') return { stdout: 'light\n', stderr: '' };
    return super.xcrun(args, env);
  }
}

test('a guard that starts in the middle of a round ends it: nothing more is built from the round\'s copy, and nothing is filed under its version', { timeout: 60_000 }, async (t) => {
  const builds = fakeXcodebuild(t);
  // The app's build takes a moment, as a real one does: the guard begins while it runs.
  const bin = dirname(builds);
  const gate = join(bin, 'slow');
  writeFileSync(gate, '');
  const real = readFileSync(join(bin, 'xcodebuild'), 'utf8');
  writeFileSync(join(bin, 'xcodebuild'), real.replace("const { mkdirSync,", `const { existsSync: __e } = require('node:fs'); const __t = Date.now(); if (process.argv[2] === 'build') require('node:fs').appendFileSync(${JSON.stringify(join(dirname(builds), 'trace'))}, JSON.stringify({ at: __t, gate: __e(${JSON.stringify(gate)}), sb: typeof SharedArrayBuffer }) + '\\n'); while (process.argv[2] === 'build' && __e(${JSON.stringify(gate)}) && Date.now() - __t < 20000) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }\nconst { mkdirSync,`));
  const map = { version: 1, app: { name: 'P', appearances: ['light'], project: 'P.xcodeproj', scheme: 'P', bundleId: 'com.example.P' }, screens: [{ id: 'Home', title: 'Home', states: [{ id: 's', title: 'S' }] }], transitions: [], flows: [{ id: 'f', title: 'F', steps: [{ screen: 'Home' }] }] };
  const p = repo('mid', { 'A.swift': '1\n', '.avec/map.json': JSON.stringify(map) });
  const sims = new Map<string, HostSim>();
  const d = await boot(temp('home'), (udid) => { const s = sims.get(udid) ?? new RoundSim(udid); sims.set(udid, s); return s; });
  t.after(async () => { rmSync(gate, { force: true }); for (const s of sims.values()) s.stop(); await d.close(); });
  const P = add(d, p);
  const udid = '00000000-0000-0000-0000-0000000000B2';
  // The request answers once its round is done: not awaited, so the guard can come while the round builds.
  const asked = fetch(`http://127.0.0.1:${d.port}/capture`, { method: 'POST', headers: owner(d), body: JSON.stringify({ cwd: p, device: udid }) }).catch(() => undefined);
  const versionId = d.store.state.laneVersions[P.id]!.at(-1)!;
  const fromRounds = () => (existsSync(builds) ? readFileSync(builds, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { project: string }) : []).filter((b) => b.project.includes('/rounds/'));
  await until('the round builds its app from its copy', () => existsSync(join(bin, 'trace')), 20_000);
  // Anna's words reach a chat while the round builds.
  const guardedAt = Date.now() - 5;
  ask(d, P, 's_anna');
  await until('guarded', () => d.runs.guarded(d.store.state.lanes[P.id]!));
  rmSync(gate, { force: true });
  await until('the round ended', () => { const c = d.store.state.captures?.[P.id]; return !!c && c.phase !== 'updating' && c.at >= guardedAt; }, 30_000);
  await asked;
  assert.match(d.store.state.captures?.[P.id]?.note ?? '', /guarded/, 'it ended for the guard');
  const before = fromRounds().length;
  assert.notEqual(d.store.state.captures?.[P.id]?.phase, 'ready');
  assert.equal(Object.values(d.store.state.frames).filter((f) => f.versionId === versionId).length, 0, 'nothing filed under its version');
  await sleep(300);
  assert.equal(fromRounds().length, before, 'and nothing more built from the round\'s copy');
});

test('what the round\'s copy left out is said on the round, which is not a failure for it', { timeout: 30_000 }, async (t) => {
  const map = { version: 1, app: { name: 'P', appearances: ['light'], project: 'P.xcodeproj', scheme: 'P', bundleId: 'com.example.P' }, screens: [], transitions: [], flows: [] };
  const p = repo('note', { 'A.swift': '1\n', '.gitignore': 'Secrets.xcconfig\n', '.avec/map.json': JSON.stringify(map) });
  writeFileSync(join(p, 'Secrets.xcconfig'), 'KEY = 1\n');
  chmodSync(join(p, 'Secrets.xcconfig'), 0o000);
  t.after(() => chmodSync(join(p, 'Secrets.xcconfig'), 0o644));
  const sims = new Map<string, HostSim>();
  const d = await boot(temp('home'), (udid) => { const s = sims.get(udid) ?? new RoundSim(udid); sims.set(udid, s); return s; });
  t.after(async () => { for (const s of sims.values()) s.stop(); await d.close(); });
  const P = add(d, p);
  await fetch(`http://127.0.0.1:${d.port}/capture`, { method: 'POST', headers: owner(d), body: JSON.stringify({ cwd: p, device: '00000000-0000-0000-0000-0000000000C3' }) });
  await until('the round ended', () => { const c = d.store.state.captures?.[P.id]; return !!c && c.phase !== 'updating'; });
  const c = d.store.state.captures![P.id]!;
  assert.equal(c.phase, 'ready', c.note ?? '');
  assert.match(c.note ?? '', /could not read an ignored file, left out of the round's copy: Secrets\.xcconfig/);
});
