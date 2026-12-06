// Spike 24: the daemon's hot reload end to end on the throwaway zwaailicht clone, through a throwaway daemon
// (its own AVEC_HOME and port, never Jip's).
//   node drive.mjs setup                       register the clone, say yes to its first build, first capture
//   node drive.mjs turn <file> <regex> <repl>  one turn: prompt, save, stop; time from the stop to the last still
// {n} in the replacement becomes a new number each run.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from '../../node_modules/ws/index.js';

const here = new URL('.', import.meta.url).pathname;
const home = process.env.AVEC_HOME;
const port = Number(process.env.AVEC_PORT);
const testbed = join(here, '../18-hot-reload/testbed');
const udid = readFileSync(join(here, '../18-hot-reload/build/sim-fast.txt'), 'utf8').trim();
const ownerKey = readFileSync(join(home, 'owner-key'), 'utf8').trim();
const agentKey = readFileSync(join(home, 'agent-key'), 'utf8').trim();
const at = `http://127.0.0.1:${port}`;
const owner = { 'content-type': 'application/json', 'x-avec-owner': ownerKey };
const agent = { 'content-type': 'application/json', 'x-avec-agent': agentKey };
mkdirSync(join(here, 'out'), { recursive: true });

const entries = [];
const ws = new WebSocket(`ws://127.0.0.1:${port}/sync`, { headers: { 'x-avec-owner': ownerKey } });
const said = [];
ws.on('message', (raw) => { const m = JSON.parse(String(raw)); said.push(m); if (m.t === 'entries') entries.push(...m.entries.map((e) => ({ ...e, seen: Date.now() }))); });
await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: 0 }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(500);
const ops = (type) => entries.filter((e) => e.op.type === type);

const mode = process.argv[2];
if (mode === 'setup') {
  const lane = await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd: testbed }) })).json();
  await sleep(300);
  const waiting = ops('run.waiting').filter((e) => e.op.laneId === lane.id).at(-1);
  if (waiting) {
    ws.send(JSON.stringify({ t: 'propose', id: 'yes', op: { type: 'run.allowed', laneId: lane.id, versionId: waiting.op.versionId } }));
    await sleep(500);
  }
  const t0 = Date.now();
  const res = await fetch(`${at}/capture`, { signal: AbortSignal.timeout(1_800_000), method: 'POST', headers: owner, body: JSON.stringify({ cwd: testbed, device: udid }) });
  console.log(JSON.stringify({ lane: lane.id, status: res.status, seconds: (Date.now() - t0) / 1000, result: await res.json() }));
} else if (mode === 'wait') {
  // Until the newest capture ends: what it says, and how many stills it took.
  while (true) {
    const last = ops('capture.updated').at(-1);
    if (last && last.op.phase !== 'updating') { console.log(JSON.stringify({ phase: last.op.phase, note: last.op.note?.slice(0, 600), stills: ops('frame.captured').length })); break; }
    await sleep(1000);
  }
} else if (mode === 'inview') {
  // As the canvas says what is on screen: here, the Duo group chosen.
  const lane = Object.values(entries.filter((e) => e.op.type === 'lane.registered').map((e) => e.op.lane)).at(-1);
  ws.send(JSON.stringify({ t: 'inView', laneId: lane.id, keys: process.argv.slice(3) }));
  await sleep(500);
  console.log(JSON.stringify({ lane: lane.id, keys: process.argv.slice(3) }));
} else if (mode === 'turn') {
  const [file, pattern, repl] = process.argv.slice(3);
  const session = 'spike24-session';
  const hook = (event) => fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: event, session_id: session, cwd: testbed, permission_mode: 'default' }) });
  await hook('UserPromptSubmit');
  const path = join(testbed, file), src = readFileSync(path, 'utf8');
  const next = src.replace(new RegExp(pattern), repl.replaceAll('\\n', '\n').replaceAll('{n}', String(Date.now() % 100000)));
  if (next === src) throw new Error('pattern did not match');
  const before = entries.length;
  const saved = Date.now();
  writeFileSync(path, next);
  await hook('Stop');
  const stopped = Date.now();
  // Wait for the capture of the new version to end.
  let version, end;
  while (Date.now() - stopped < 120_000) {
    version ??= entries.slice(before).find((e) => e.op.type === 'version.created')?.op.version;
    end = version && entries.slice(before).find((e) => e.op.type === 'capture.updated' && e.op.versionId === version.id && e.op.phase !== 'updating');
    if (end) break;
    await sleep(20);
  }
  const frames = entries.slice(before).filter((e) => e.op.type === 'frame.captured' && e.op.frame.versionId === version?.id);
  const last = Math.max(...frames.map((f) => f.seen));
  const row = { file, pattern, saved, stopToLastStillS: frames.length ? +((last - stopped) / 1000).toFixed(2) : null, saveToLastStillS: frames.length ? +((last - saved) / 1000).toFixed(2) : null, stills: frames.length, phase: end?.op.phase, note: end?.op.note };
  appendFileSync(join(here, 'out/turns.jsonl'), JSON.stringify(row) + '\n');
  console.log(JSON.stringify(row));
}
ws.close();
