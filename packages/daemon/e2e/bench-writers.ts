// The three-writer benchmark: what Avec costs while several chats rapid-fire small edits into one iOS project, and while
// the person builds the same app themselves.
//
//   node packages/daemon/e2e/bench-writers.ts [--source <checkout>] [--turns 8] [--writers 3] [--label before] [--keep]
//
// Everything here is made for the run and removed after it: a copy of the project (from `--source`, by default the
// zwaailicht checkout with Avec's map, read only), a second copy for the person's own build, a simulator made and named
// by this script, and a throwaway daemon in a child process with its own HOME, AVEC_HOME and port. Never the owner's
// Avec, never their simulators, never their testbeds.
//
// What it does:
//  1. Starts the daemon, registers the copy, says yes to its first build, takes the first capture (cold, not timed).
//  2. Builds the person's copy three times with Avec idle (a plain xcodebuild, normal priority, its own folder, after
//     touching every Swift file): the baseline.
//  3. Starts the person's build in a loop, then N writers (separate chat sessions on the same checkout). Each turn:
//     prompt, one small edit inside an existing view, Stop; then `build_app`, asked again when Avec says to; after
//     turns 4 and 8, `capture_screens` (as the skill told agents to). A few seconds of thinking between turns.
//  4. Waits for Avec to finish, stops the person's loop, and reports:
//     - how long each `build_app` / `capture_screens` call took (the time the agent waited on it),
//     - how often a writer was told to wait or retry, blocked at Stop, or woken with a note,
//     - the person's build with Avec active against Avec idle,
//     - CPU seconds Avec used (the daemon and everything it started, plus the preview host in the simulator), per
//       version, sampled from `ps` every 250 ms (a process that lives less than that is missed: an underestimate),
//     - seconds from the last edit to the newest version's previews.
// The result is printed and written as JSON beside the scratch folder's `out/`.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';

const exec = promisify(execFile);
const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const SOURCE = arg('source', join(process.env.HOME!, 'Developer', 'zwaailicht-avec'));
const TURNS = Number(arg('turns', '8'));
const WRITERS = Number(arg('writers', '3'));
const LABEL = arg('label', 'run');
/** `--person idle`: the person does not build during the busy phase (the common case: someone prompting agents). */
const PERSON_BUILDS = arg('person', 'builds') !== 'idle';
const KEEP = process.argv.includes('--keep');
const DEVICE_TYPE = arg('device-type', 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro');
const REPO = new URL('../../../', import.meta.url).pathname;
const CLI = join(REPO, 'packages/cli/src/main.ts');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const log = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);

/** One small edit inside an existing view per writer: a visible string, so each turn changes stills. */
const EDITS = [
  { file: 'ios/Zwaailicht/Views/IncidentDetail.swift', find: /Kazernenamen © OpenStreetMap-bijdragers[^"]*"/, make: (n: number) => `Kazernenamen © OpenStreetMap-bijdragers ${n}"` },
  { file: 'ios/Zwaailicht/Views/PlacesViews.swift', find: /\.sheetHeader\("Meldingen[^"]*"/, make: (n: number) => `.sheetHeader("Meldingen ${n}"` },
  { file: 'ios/Zwaailicht/Views/ExtraViews.swift', find: /\.sheetHeader\("Wat was die sirene\?[^"]*"/, make: (n: number) => `.sheetHeader("Wat was die sirene? ${n}"` },
];

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-bench-')));
const fakeHome = join(scratch, 'home');
const avecHome = join(scratch, 'avec');
const project = join(scratch, 'project');
const userCopy = join(scratch, 'user');
const out = join(scratch, 'out');
for (const dir of [fakeHome, avecHome, out]) mkdirSync(dir, { recursive: true });
const env: Record<string, string | undefined> = { ...process.env, HOME: fakeHome, AVEC_HOME: avecHome, AVEC_NO_UPDATE_CHECK: '1' };
// The daemon here behaves as it ships: it gives way (the test guard turns that off for unit tests).
delete env.AVEC_YIELD;
const children: ChildProcess[] = [];
let udid: string | undefined;

function copyProject(to: string): void {
  cpSync(SOURCE, to, { recursive: true, filter: (src) => !/\/(\.git|DerivedData|build|\.build|node_modules)(\/|$)|\.DS_Store$|\/\.avec\/(context|pictures)(\/|$)/.test(src.slice(SOURCE.length)) });
  const git = (...a: string[]) => execFileSync('git', a, { cwd: to, env: { ...env, GIT_AUTHOR_NAME: 'bench', GIT_AUTHOR_EMAIL: 'b@b', GIT_COMMITTER_NAME: 'bench', GIT_COMMITTER_EMAIL: 'b@b' }, stdio: 'ignore' });
  // The preview host file as this Avec ships it: an older one turns hot reload off, which is not today's case.
  cpSync(join(REPO, 'packages/daemon/assets/PreviewHostApp.swift'), join(to, '.avec', 'host', 'PreviewHostApp.swift'));
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'start');
}
/** A POST that may take many minutes: `fetch` gives up waiting for an answer after five. */
function longPost(url: string, headers: Record<string, string>, body: unknown): Promise<{ ok: boolean; status: number; body: any }> {
  const sent = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(sent)) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => { try { resolve({ ok: (res.statusCode ?? 500) < 400, status: res.statusCode ?? 500, body: JSON.parse(text) }); } catch (error) { reject(error); } });
    });
    req.on('error', reject);
    req.end(sent);
  });
}
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });

// --- CPU: the daemon's process tree (by parent and by process group) and the preview host, from `ps`.
const cpu = new Map<number, { first: number; last: number; what: string }>();
let sampling = false;
const avecGroups = new Set<number>();
const parseTime = (t: string) => t.split(':').reverse().reduce((sum, part, i) => sum + Number(part) * 60 ** i, 0);
async function sample(daemonPid: number, hostName: string): Promise<void> {
  const { stdout } = await exec('ps', ['-A', '-o', 'pid=,ppid=,pgid=,time=,comm='], { maxBuffer: 10_000_000 });
  const rows = stdout.trim().split('\n').map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m![1]!, ppid: +m![2]!, pgid: +m![3]!, time: parseTime(m![4]!), comm: m![5]! }));
  const parent = new Map(rows.map((r) => [r.pid, r.ppid]));
  const ofDaemon = (pid: number) => { for (let p = pid, i = 0; p > 1 && i < 64; p = parent.get(p) ?? 0, i++) if (p === daemonPid) return true; return false; };
  for (const r of rows) if (ofDaemon(r.pid) && r.pid === r.pgid) avecGroups.add(r.pgid);
  for (const r of rows) {
    const avec = ofDaemon(r.pid) || avecGroups.has(r.pgid) || r.comm.endsWith(`/${hostName}`) || /serve-sim/.test(r.comm);
    if (!avec) continue;
    const seen = cpu.get(r.pid);
    if (!seen) cpu.set(r.pid, { first: sampling ? 0 : r.time, last: r.time, what: r.comm.split('/').at(-1)! });
    else seen.last = Math.max(seen.last, r.time);
  }
}
const cpuSeconds = () => [...cpu.values()].reduce((sum, p) => sum + p.last - p.first, 0);
const cpuBy = () => { const by: Record<string, number> = {}; for (const p of cpu.values()) by[p.what] = (by[p.what] ?? 0) + p.last - p.first; return Object.fromEntries(Object.entries(by).filter(([, s]) => s >= 0.5).sort((a, b) => b[1] - a[1]).map(([k, s]) => [k, +s.toFixed(1)])); };

// --- The person's own build: a plain xcodebuild of their copy, in its own folder, at normal priority.
async function userBuild(): Promise<number> {
  for (const name of readdirSync(join(userCopy, 'ios', 'Zwaailicht'), { recursive: true }) as string[]) if (name.endsWith('.swift')) { const p = join(userCopy, 'ios', 'Zwaailicht', name); const t = new Date(); try { (await import('node:fs')).utimesSync(p, t, t); } catch { /* gone */ } }
  const started = now();
  await new Promise<void>((resolve, reject) => {
    const child = spawn('xcodebuild', ['build', '-project', join(userCopy, 'ios', 'Zwaailicht.xcodeproj'), '-scheme', 'Zwaailicht', '-configuration', 'Debug', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', join(scratch, 'user-derived'), '-quiet', 'CODE_SIGNING_ALLOWED=NO'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr!.on('data', (b) => { err += b; });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`the person's build failed: ${err.slice(-800)}`))));
  });
  return (now() - started) / 1000;
}
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN; };

let daemon: ChildProcess | undefined;
/** The simulators to delete at the end: the one made here, and those the throwaway daemon made as its own. */
const made = (): string[] => {
  let own: string[] = [];
  try { own = Object.values((JSON.parse(readFileSync(join(avecHome, 'settings.json'), 'utf8')) as { ownDevices?: Record<string, string> }).ownDevices ?? {}); } catch { /* none */ }
  return [...(udid ? [udid] : []), ...own.filter((u) => /^[0-9A-F-]{36}$/i.test(u))];
};
// Stopped by hand: the simulator and the daemon go all the same.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  for (const u of made()) { try { execFileSync('xcrun', ['simctl', 'shutdown', u], { stdio: 'ignore' }); } catch { /* */ } try { execFileSync('xcrun', ['simctl', 'delete', u], { stdio: 'ignore' }); } catch { /* */ } }
  if (!KEEP) rmSync(scratch, { recursive: true, force: true });
  process.exit(130);
});
try {
  // --- Setup.
  log(`scratch ${scratch}`);
  copyProject(project);
  copyProject(userCopy);
  const { stdout: created } = await exec('xcrun', ['simctl', 'create', `avec-bench-${scratch.slice(-6)}`, DEVICE_TYPE]);
  udid = created.trim();
  log(`simulator ${udid}`);
  await exec('xcrun', ['simctl', 'boot', udid]).catch(() => undefined);
  await exec('xcrun', ['simctl', 'bootstatus', udid, '-b'], { timeout: 300_000 });
  const port = await freePort();
  daemon = spawn(process.execPath, [CLI, 'daemon'], { env: { ...env, AVEC_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(daemon);
  let daemonLog = '';
  daemon.stdout!.on('data', (b) => { daemonLog += b; });
  daemon.stderr!.on('data', (b) => { daemonLog += b; });
  const at = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !(await fetch(`${at}/health`).then((r) => r.ok, () => false)); i++) await sleep(200);
  const ownerKey = readFileSync(join(avecHome, 'owner-key'), 'utf8').trim();
  const agentKey = readFileSync(join(avecHome, 'agent-key'), 'utf8').trim();
  const owner = { 'content-type': 'application/json', 'x-avec-owner': ownerKey };
  const agent = { 'content-type': 'application/json', 'x-avec-agent': agentKey };

  // The log, as the canvas reads it.
  type Entry = { seq: number; op: any; seen: number };
  const entries: Entry[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/sync`, { headers: { 'x-avec-owner': ownerKey } });
  ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t === 'entries') entries.push(...m.entries.map((e: Entry) => ({ ...e, seen: now() }))); });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: 0 }));
  await sleep(500);
  const ops = (type: string) => entries.filter((e) => e.op.type === type);

  const lane = await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: project }) })).json() as { id: string };
  await sleep(500);
  const waiting = ops('run.waiting').filter((e) => e.op.laneId === lane.id).at(-1);
  if (waiting) { ws.send(JSON.stringify({ t: 'propose', id: 'yes', op: { type: 'run.allowed', laneId: lane.id, versionId: waiting.op.versionId } })); await sleep(800); }
  log('first capture (cold, not timed)');
  const first = await longPost(`${at}/capture`, owner, { cwd: project, device: udid });
  log(`first capture: ${first.status} ${JSON.stringify(first.body).slice(0, 300)}`);
  if (!first.ok) throw new Error('The first capture failed.');
  // Wait for the background exact stills of the first capture to settle.
  const quiet = async (ms: number, limit = 600_000) => { const end = now() + limit; let last = entries.length; let since = now(); while (now() < end) { await sleep(500); if (entries.length !== last) { last = entries.length; since = now(); } else if (now() - since > ms) return; } };
  await quiet(8000);

  // --- The person's build with Avec idle.
  log('the person’s build, Avec idle (one warm-up, then three)');
  await userBuild();
  const idle: number[] = [];
  for (let i = 0; i < 3; i++) idle.push(await userBuild());
  log(`idle: ${idle.map((s) => s.toFixed(1)).join(', ')} s`);

  // --- The busy phase.
  const daemonPid = daemon.pid!;
  const hostName = 'ZwaailichtPreviewHost';
  await sample(daemonPid, hostName);
  sampling = true;
  let measuring = true;
  const sampler = (async () => { while (measuring) { await sample(daemonPid, hostName).catch(() => undefined); await sleep(250); } })();
  const busy: number[] = [];
  let userLoop = PERSON_BUILDS;
  // A build of the person's that fails (killed under load, say) is counted, not fatal: an unhandled one used to end
  // the run before its clean-up.
  let userFailed = 0;
  const userRuns = (async () => { while (userLoop) { try { busy.push(await userBuild()); } catch (error) { userFailed++; log(`the person’s build failed (${userFailed}): ${String(error).slice(0, 200)}`); await sleep(1000); } } })();

  type Call = { writer: number; turn: number; tool: string; seconds: number; answer: string };
  const calls: Call[] = [];
  const told = { retry: 0, wait: 0, stopBlocked: 0, woken: 0 };
  let lastEdit = 0;
  const versionsBefore = ops('version.created').length;
  const hook = async (session: string, event: string, extra: Record<string, unknown> = {}) => {
    const res = await fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: event, session_id: session, cwd: project, permission_mode: 'default', ...extra }) });
    const text = await res.text();
    if (/"decision":"block"/.test(text)) told.stopBlocked++;
    if (/The build after your last turn failed/.test(text)) told.woken++;
    return text;
  };
  const tool = async (writer: number, turn: number, session: string, name: 'build_app' | 'capture_screens'): Promise<string> => {
    const started = now();
    const res = await longPost(`${at}/tools/${name === 'build_app' ? 'build' : 'capture'}`, agent, { cwd: project, session });
    const body = res.body as { ok?: boolean; errors?: string; waits?: boolean; error?: string; frames?: number };
    const answer = body.ok === false ? String(body.errors ?? body.error ?? 'failed') : res.ok ? 'ok' : String(body.error);
    calls.push({ writer, turn, tool: name, seconds: (now() - started) / 1000, answer: answer.split('\n')[0]!.slice(0, 120) });
    return answer;
  };
  const writer = async (w: number) => {
    const session = `bench-writer-${w}-${scratch.slice(-6)}`;
    const edit = EDITS[w % EDITS.length]!;
    await sleep(w * 1500);
    for (let turn = 1; turn <= TURNS; turn++) {
      await hook(session, 'UserPromptSubmit');
      const path = join(project, edit.file);
      const src = readFileSync(path, 'utf8');
      const next = src.replace(edit.find, edit.make(w * 100 + turn));
      if (next === src) throw new Error(`Writer ${w}: the edit did not match ${edit.file}`);
      writeFileSync(path, next);
      lastEdit = now();
      await hook(session, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: path } });
      await hook(session, 'Stop', { last_assistant_message: `Edit ${turn}` });
      // As an agent does: check its work, and ask again when told to (at most three times).
      for (let attempt = 0; attempt < 4; attempt++) {
        const answer = await tool(w, turn, session, 'build_app');
        if (/Build again|try again/i.test(answer)) { told.retry++; continue; }
        if (/waits|wait for/i.test(answer) && answer !== 'ok') told.wait++;
        break;
      }
      if (turn === 4 || turn === 8) {
        const answer = await tool(w, turn, session, 'capture_screens');
        if (/waits|wait for/i.test(answer) && answer !== 'ok') told.wait++;
      }
      log(`writer ${w} turn ${turn} done`);
      await sleep(2000 + Math.random() * 3000);
    }
  };
  const phase = now();
  log(`${WRITERS} writers, ${TURNS} turns each`);
  await Promise.all(Array.from({ length: WRITERS }, (_, w) => writer(w)));
  const writersDone = now();
  log(`writers done in ${((writersDone - phase) / 1000).toFixed(0)} s; waiting for Avec to finish`);
  // The newest version's previews: the first stills of it after the last edit.
  const versions = ops('version.created').slice(versionsBefore);
  const newest = versions.at(-1)?.op.version;
  let newestPreviews: number | undefined;
  const end = now() + 900_000;
  while (now() < end) {
    const frame = entries.find((e) => (e.op.type === 'frame.captured' && e.op.frame.versionId === newest?.id) || (e.op.type === 'frames.captured' && e.op.versionId === newest?.id));
    if (frame) { newestPreviews = (frame.seen - lastEdit) / 1000; break; }
    const failed = entries.find((e) => e.op.type === 'capture.updated' && e.op.versionId === newest?.id && e.op.phase === 'failed');
    if (failed) { log(`the newest round failed: ${failed.op.note}`); break; }
    await sleep(200);
  }
  await quiet(10_000, 900_000);
  const avecDone = now();
  measuring = false;
  await sampler;
  userLoop = false;
  await userRuns;
  const health = await (await fetch(`${at}/health`)).json() as { timings?: unknown };

  const byTool = (name: string) => { const s = calls.filter((c) => c.tool === name).map((c) => c.seconds); return { calls: s.length, medianS: +median(s).toFixed(1), maxS: s.length ? +Math.max(...s).toFixed(1) : null, totalS: +s.reduce((a, b) => a + b, 0).toFixed(0) }; };
  const result = {
    label: LABEL, at: new Date().toISOString(), writers: WRITERS, turns: TURNS, personBuilds: PERSON_BUILDS,
    versions: versions.length,
    rounds: ops('capture.updated').filter((e) => e.seen >= phase && e.op.phase !== 'updating').length,
    tools: { build_app: byTool('build_app'), capture_screens: byTool('capture_screens') },
    told,
    userBuild: { failed: userFailed, idleS: idle.map((s) => +s.toFixed(1)), idleMedianS: +median(idle).toFixed(1), busyS: busy.map((s) => +s.toFixed(1)), busyMedianS: +median(busy).toFixed(1), slowdown: +(median(busy) / median(idle)).toFixed(2) },
    avecCpu: { seconds: +cpuSeconds().toFixed(0), perVersionS: +(cpuSeconds() / Math.max(1, versions.length)).toFixed(1), by: cpuBy() },
    lastEditToNewestPreviewsS: newestPreviews === undefined ? null : +newestPreviews.toFixed(1),
    writersS: +((writersDone - phase) / 1000).toFixed(0), avecDoneAfterLastEditS: +((avecDone - lastEdit) / 1000).toFixed(0),
    daemonTimings: health.timings,
    calls,
  };
  writeFileSync(join(out, `bench-${LABEL}.json`), JSON.stringify(result, null, 2));
  writeFileSync(join(out, 'daemon.log'), daemonLog);
  const { calls: _calls, daemonTimings: _t, ...brief } = result;
  console.log(JSON.stringify(brief, null, 2));
  log(`written to ${join(out, `bench-${LABEL}.json`)}`);
  ws.close();
} finally {
  for (const child of children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  await sleep(2000);
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  for (const u of made()) {
    await exec('xcrun', ['simctl', 'shutdown', u]).catch(() => undefined);
    await exec('xcrun', ['simctl', 'delete', u]).catch(() => undefined);
  }
  if (!KEEP) {
    // The results are kept: copied out of the scratch folder before it goes.
    const keep = join(tmpdir(), 'avec-bench-results');
    mkdirSync(keep, { recursive: true });
    if (existsSync(out)) cpSync(out, join(keep, `${LABEL}-${scratch.slice(-6)}`), { recursive: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}
