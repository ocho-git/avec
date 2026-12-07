// Spike 21: one change, two paths, from save to pictures on disk.
//   node paths.mjs records                       today's capture of all 30 states, keeping coverage records
//   node paths.mjs today <file> <regex> <repl>   today's path for one change: build, install, relaunch per state
//   node paths.mjs fast <file> <regex> <repl>    reload in the running host, redraw only what coverage names, 5 sizes
// {n} in the replacement becomes a new number on every run. Paths are relative to the testbed's root.
import { execFileSync, execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { functionsOf, parseDiff, retakeReason, profile } from './coverage-copy.ts';
import { namedElements, regionsWithin, fingerprint } from '../../packages/daemon/src/capture/regions.ts';

const run = promisify(execFile);
const here = new URL('.', import.meta.url).pathname;
const s18 = join(here, '../18-hot-reload');
const testbed = join(s18, 'testbed');
const sim = readFileSync(join(s18, 'build/sim-main.txt'), 'utf8').trim();
const port = 4811;
const host = 'com.ocho.zwaailicht.previewhost';
const map = JSON.parse(readFileSync(join(testbed, '.avec/map.json'), 'utf8'));
const states = map.screens.flatMap((sc) => sc.states.filter((s) => s.preview).map((s) => ({ key: `${sc.id}/${s.id}`, ...s.preview })));
const recordsDir = join(here, 'out/records');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.timeOrigin + performance.now();

async function tree() {
  const res = await fetch(`http://127.0.0.1:${port}/helper/${sim}/ax`, { signal: AbortSignal.timeout(15000) });
  const { screen, elements } = namedElements(await res.json());
  return { elements, regions: regionsWithin(elements, screen) };
}

/** Today's still, as previews.ts and Simulator.capture do it (without tall stitching). */
async function captureToday(state, out, env = {}) {
  await run('xcrun', ['simctl', 'launch', '--terminate-running-process', sim, host, '-previewFile', state.file, '-previewName', state.name, '-avecNow', map.app.clock], { env: { ...process.env, ...env } });
  const drawn = Date.now() + 10000;
  while (!(await tree()).regions.length && Date.now() < drawn) await sleep(300);
  await sleep(600);
  let reading = await tree();
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    await sleep(350);
    const again = await tree();
    const same = fingerprint(again.elements) === fingerprint(reading.elements);
    reading = again;
    if (same) break;
  }
  await run('xcrun', ['simctl', 'io', sim, 'screenshot', out]);
}

const app = (dd) => join(s18, dd, 'Build/Products/Debug-iphonesimulator/ZwaailichtPreviewHost.app');
const treeOfWorkingCopy = () => {
  const index = join(here, 'out/tmp-index');
  rmSync(index, { force: true });
  const env = { ...process.env, GIT_INDEX_FILE: index };
  execFileSync('git', ['add', '-A'], { cwd: testbed, env });
  return execFileSync('git', ['write-tree'], { cwd: testbed, env, encoding: 'utf8' }).trim();
};
const show = (tree, path) => { try { return execFileSync('git', ['show', `${tree}:${path}`], { cwd: testbed, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return undefined; } };
const edit = (file, pattern, repl) => {
  const path = join(testbed, file), src = readFileSync(path, 'utf8');
  const next = src.replace(new RegExp(pattern), repl.replaceAll('{n}', String(Date.now() % 100000)));
  if (next === src) throw new Error('pattern did not match');
  writeFileSync(path, next);
};

/** Which states a change needs redrawn, by the records kept at the last full capture. */
function decide() {
  const index = JSON.parse(readFileSync(join(recordsDir, 'index.json'), 'utf8'));
  const all = JSON.parse(readFileSync(join(recordsDir, 'all.json'), 'utf8'));
  const after = treeOfWorkingCopy();
  const changes = parseDiff(execFileSync('git', ['diff', '-U0', '--no-renames', '--no-color', index.tree, after], { cwd: testbed, encoding: 'utf8' }));
  const picked = [];
  for (const state of states) {
    const record = JSON.parse(readFileSync(join(recordsDir, `${state.key.replace('/', '__')}.json`), 'utf8'));
    const reason = retakeReason({ record, preview: { file: state.file, name: state.name } }, changes, { all, before: (p) => show(index.tree, p), after: (p) => show(after, p) });
    if (reason) picked.push({ ...state, reason });
  }
  return picked;
}

const mode = process.argv[2];
mkdirSync(join(here, 'out'), { recursive: true });

if (mode === 'records') {
  // Today's capture of every state, keeping what ran for each (as previews.ts does with coverage on).
  rmSync(recordsDir, { recursive: true, force: true });
  mkdirSync(recordsDir, { recursive: true });
  const treeId = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: testbed, encoding: 'utf8' }).trim();
  execFileSync('xcrun', ['simctl', 'install', sim, app('build/dd-hot')]);
  const times = [];
  let allRanges;
  for (const state of states) {
    const counters = profile();
    const t0 = now();
    await captureToday(state, join(recordsDir, `${state.key.replace('/', '__')}.png`), counters.env);
    const t1 = now();
    const read = await counters.read(app('build/dd-hot'), testbed);
    const t2 = now();
    counters.done();
    if (!read) throw new Error(`no counters for ${state.key}`);
    allRanges = read.all;
    writeFileSync(join(recordsDir, `${state.key.replace('/', '__')}.json`), JSON.stringify({ tree: treeId, ran: read.ran }));
    times.push({ key: state.key, stillMs: Math.round(t1 - t0), coverageMs: Math.round(t2 - t1) });
    console.log(JSON.stringify(times.at(-1)));
  }
  writeFileSync(join(recordsDir, 'all.json'), JSON.stringify(allRanges));
  writeFileSync(join(recordsDir, 'index.json'), JSON.stringify({ tree: treeId, times }));
} else if (mode === 'decide') {
  const t0 = now();
  const picked = decide();
  console.log(JSON.stringify({ ms: Math.round(now() - t0), picked: picked.map((p) => `${p.key}: ${p.reason}`) }, null, 1));
} else if (mode === 'today') {
  // Build (incremental), install, then one relaunch and still per state that coverage picks.
  const [file, pattern, repl] = process.argv.slice(3);
  const out = join(here, 'out/today'); rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  const t0 = now();
  edit(file, pattern, repl);
  const picked = decide();
  const t1 = now();
  execFileSync(join(s18, 'build.sh'), ['normal', join(s18, 'build/dd-normal')]);
  const t2 = now();
  execFileSync('xcrun', ['simctl', 'install', sim, app('build/dd-normal')]);
  const t3 = now();
  for (const state of picked) await captureToday(state, join(out, `${state.key.replace('/', '__')}.png`));
  const t4 = now();
  console.log(JSON.stringify({ path: 'today', states: picked.length, decideMs: Math.round(t1 - t0), buildMs: Math.round(t2 - t1), installMs: Math.round(t3 - t2), stillsMs: Math.round(t4 - t3), totalS: +((t4 - t0) / 1000).toFixed(2), perStillS: +((t4 - t3) / 1000 / picked.length).toFixed(2) }));
} else if (mode === 'fast') {
  // The host is already running with the hot-reload library and -renderRequest pointing at out/fast/request.json.
  const [file, pattern, repl] = process.argv.slice(3);
  const out = join(here, 'out/fast/pass');
  const before = new Set(existsSync(out) ? readdirSync(out) : []);
  const t0 = now();
  edit(file, pattern, repl);
  const picked = decide();
  writeFileSync(join(here, 'out/fast-request.json'), JSON.stringify(picked.map(({ file: f, name }) => ({ file: f, name }))));
  const t1 = now();
  let dir;
  while (now() - t0 < 30000) {
    dir = readdirSync(out).find((d) => d.startsWith('reload-') && !before.has(d) && existsSync(join(out, d, 'done')));
    if (dir) break;
    await sleep(20);
  }
  if (!dir) { console.log(JSON.stringify({ path: 'fast', error: 'no pictures within 30 s', states: picked.length })); process.exit(0); }
  const pngs = readdirSync(join(out, dir)).filter((f) => f.endsWith('.png'));
  const last = Math.max(...pngs.map((f) => statSync(join(out, dir, f)).mtimeMs));
  const events = readFileSync(join(s18, 'out/reload.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.t * 1000 >= t0);
  const reloaded = events.find((e) => e.event === 'reloaded');
  console.log(JSON.stringify({ path: 'fast', states: picked.length, pictures: pngs.length, decideMs: Math.round(t1 - t0), reloadedS: reloaded ? +((reloaded.t * 1000 - t0) / 1000).toFixed(2) : null, lastPictureS: +((last - t0) / 1000).toFixed(2) }));
}
