// Every chain the reviews of the hold found, as one table: each a list of steps through the real daemon (its hooks,
// its HTTP gate, its canvas socket, its log). After every step, for every project: the card the canvas shows, the mark
// as stored, and how many times project code ran (a capture, a build for the agent, a preview start or restart, a hot
// reload, a live screen, a take's build); and for the steps that try to run a project, whether the gate refused. A step
// that names nothing says it all stayed as it was. Each chain runs twice: as it is, and with Avec restarted after every
// step, which must change nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import WebSocket from 'ws';
import { runDeclined, type Actor, type Lane, type LogEntry, type Op } from '@avec/protocol';
import { avecRepoFor } from '../src/git.ts';
import { startDaemon } from '../src/server.ts';
import { Lanes } from '../src/lanes.ts';
import { Runs } from '../src/runs.ts';
import { Store } from '../src/store.ts';
import { Simulator } from '../src/capture/simulator.ts';
import { VIEW_COOKIE } from '../src/open-codes.ts';
import { Runs as RunsBefore } from './fixtures/runs-6c32fcb.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-chain-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sh = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8' }).trim();
/** A simulator for the n-th project, never booted: what lets a build after a yes be seen. */
const fakeSim = (n: number) => `00000000-0000-0000-0000-${String(n + 1).padStart(12, '0')}`;
const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
const cy = { kind: 'person', id: 'p_cy', name: 'Cy' } as const;

function repo(name: string, map = false): string {
  const r = temp(name);
  sh(r, 'git', 'init', '-q', '-b', 'main'); sh(r, 'git', 'config', 'user.email', 't@l'); sh(r, 'git', 'config', 'user.name', 'T');
  writeFileSync(join(r, 'A.swift'), 'let a = 1\n');
  // A screen map with nothing to photograph: what lets a build for the agent reach the simulator.
  if (map) { mkdirSync(join(r, '.avec'), { recursive: true }); writeFileSync(join(r, '.avec', 'map.json'), JSON.stringify({ version: 1, app: { appearances: ['light'], name: 'P' }, screens: [], transitions: [], flows: [] })); }
  writeFileSync(join(r, '.gitignore'), 'Generated/\n');
  sh(r, 'git', 'add', '-A'); sh(r, 'git', 'commit', '-q', '-m', 'First');
  return r;
}

type Daemon = Awaited<ReturnType<typeof startDaemon>>;
/** A simulator that never boots a real one: ready at once, or once the world's simulators are free again. */
class BusySim extends Simulator {
  #w: World;
  constructor(udid: string, w: World) { super(udid); this.#w = w; }
  override async ready() { await this.#w.simGate; }
}
/** One chain's world: a home, projects by name, and the daemon running on them. */
interface World {
  home: string;
  own: Daemon;
  at: string;
  lanes: Record<string, Lane>;
  built: number;
  /** A shorter quiet time for held turns, kept across restarts, for the row that needs one. */
  quiet?: number;
  /** Whether the step tried to run a project, and if so whether the hold refused it. */
  refused?: boolean;
  /** While set, every simulator is busy: whatever waits for one waits for this. */
  simGate?: Promise<void>;
  openSim?: () => void;
  /** A request still on its way. */
  pending?: Promise<{ errors?: string }>;
  /** An answer kept back. */
  kept?: Op;
  /** Where in the log counting began. */
  asked?: number;
  restart(): Promise<void>;
}

const REFUSED = /asked for|waits for your yes|said no|still working|first build waits|new to Avec/;

type Project = { name: string; device?: boolean; inside?: string; outside?: string; differs?: boolean; map?: boolean };

async function addProject(w: World, p: Project, n: number): Promise<void> {
  const owner = { 'content-type': 'application/json', 'x-avec-owner': w.own.ownerKey };
  let cwd: string;
  if (p.inside || p.outside) {
    const base = w.lanes[(p.inside ?? p.outside)!]!.repoRoot;
    cwd = p.inside ? join(base, '.claude', 'worktrees', p.name) : join(temp('wt'), p.name);
    sh(base, 'git', 'worktree', 'add', '-q', '-b', p.name, cwd);
    if (p.differs) writeFileSync(join(cwd, 'package.json'), '{"scripts":{"build":"make"}}\n');
  } else cwd = repo(p.name, p.map);
  const lane = (await (await fetch(`${w.at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd }) })).json()) as Lane;
  w.lanes[p.name] = lane;
  // A worktree that builds the same way as its project needs no first-build answer; one that differs keeps its card.
  const first = w.own.store.state.runs?.[lane.id];
  if (!p.differs && first && first.allowedAt === undefined && (first.by.id === 'new-checkout' || first.firstBuild)) w.own.store.append(w.own.me, { type: 'run.allowed', laneId: lane.id, versionId: first.versionId, ...(first.by.id === 'new-checkout' ? {} : { firstBuild: true }) });
  await w.own.runs.answered();
  // A simulator chosen for it: what lets a build after a yes be seen (the capture fails at once: no screen map).
  if (p.device !== false && !p.differs) await fetch(`${w.at}/capture`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd, device: fakeSim(n) }) });
}

async function world(projects: Project[], started?: (w: World) => void): Promise<World> {
  const home = temp('home');
  const w = { home, lanes: {} as Record<string, Lane>, built: 0 } as World;
  started?.(w);
  const boot = async () => {
    w.own = await startDaemon({ port: 0, home, tidyStills: false, simulator: (udid) => new BusySim(udid, w) });
    w.at = `http://127.0.0.1:${w.own.port}`;
    if (w.quiet) w.own.runs.quietMs = w.quiet;
    // Project code running, as this test sees it: a capture starting, a preview starting, a version reaching a running
    // preview (a hot reload). The steps that build, show live or build a take count themselves when let through.
    const store = w.own.store;
    const web = w.own.web;
    const append = store.append.bind(store);
    store.append = ((actor: Actor, op: Op, at?: number): LogEntry => {
      if (op.type === 'capture.updated' && op.phase === 'updating') w.built++;
      const lane = op.type === 'version.created' ? store.state.lanes[op.version.laneId] : undefined;
      if (lane && web.status(lane).running) w.built++;
      return append(actor, op, at);
    }) as typeof store.append;
    const start = web.start.bind(web);
    web.start = ((lane: Lane) => { w.built++; return start(lane); }) as typeof web.start;
  };
  await boot();
  w.restart = async () => { await sleep(80); await w.own.close(); await boot(); await sleep(30); };
  for (const [n, p] of projects.entries()) await addProject(w, p, n);
  await sleep(100);
  w.built = 0;
  return w;
}

// The steps.
type Step = (w: World) => Promise<void> | void;
const agentHeaders = (w: World) => ({ 'content-type': 'application/json', 'x-avec-agent': w.own.agentKey });
const ownerHeaders = (w: World) => ({ 'content-type': 'application/json', 'x-avec-owner': w.own.ownerKey });
/** A hook as the plugin's current hook set sends it (`tools`: it reports every tool call), unless `old`. */
const hook = (w: World, body: Record<string, unknown>, query = '?tools=1') => fetch(`${w.at}/hooks${query}`, { method: 'POST', headers: agentHeaders(w), body: JSON.stringify({ permission_mode: 'default', ...body }) });
let ids = 0;
/** Someone below level 3 asks, in a thread on `project`, and the chat `sid` is handed the words. */
const say = (project: string, sid: string, ...who: { kind: 'person'; id: string; name: string }[]): Step => (w) => {
  const lane = w.lanes[project]!;
  for (const person of who) {
    const id = `c${(++ids).toString().padStart(6, '0')}`;
    w.own.store.append(person, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: person, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
    w.own.store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: sid }, { type: 'comment.delivered', commentId: `c_${id}`, sessionId: sid });
  }
};
const prompt = (project: string, sid: string): Step => async (w) => { await hook(w, { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: w.lanes[project]!.repoRoot }); };
const stop = (project: string, sid: string): Step => async (w) => { await hook(w, { hook_event_name: 'Stop', session_id: sid, cwd: w.lanes[project]!.repoRoot }); };
/** The chat edits a file with its edit tool (the hook says so), working in `from`. */
const edit = (from: string, project: string, sid: string, file = 'A.swift', text = `let a = ${++ids}\n`): Step => async (w) => {
  const path = join(w.lanes[project]!.repoRoot, file);
  mkdirSync(join(path, '..'), { recursive: true });
  await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: w.lanes[from]!.repoRoot, tool_name: 'Edit', tool_input: { file_path: path } });
  writeFileSync(path, text);
  await hook(w, { hook_event_name: 'PostToolUse', session_id: sid, cwd: w.lanes[from]!.repoRoot, tool_name: 'Edit', tool_input: { file_path: path } });
};
/** A write no hook reports: a shell command, or a hand edit. */
const write = (project: string, file = 'A.swift'): Step => (w) => { writeFileSync(join(w.lanes[project]!.repoRoot, file), `let b = ${++ids}\n`); };
const git = (project: string, ...args: string[]): Step => (w) => { sh(w.lanes[project]!.repoRoot, 'git', ...args); };
/** The periodic refresh making a version of what changed (refresh.ts). */
const refresh = (project: string): Step => (w) => { w.own.lanes.syncVersion(w.own.store.state.lanes[w.lanes[project]!.id]!); };
const answer = (project: string, type: 'run.allowed' | 'run.declined', extra: { back?: true; firstBuild?: true } = {}, version?: (w: World) => string): Step => (w) => {
  const laneId = w.lanes[project]!.id;
  w.own.store.append(w.own.me, { type, laneId, versionId: version?.(w) ?? w.own.store.state.runs![laneId]!.versionId, ...extra } as Op);
};
const yes = (project: string) => answer(project, 'run.allowed');
const no = (project: string) => answer(project, 'run.declined');
const back = (project: string) => answer(project, 'run.allowed', { back: true });
const firstOnly = (project: string) => answer(project, 'run.allowed', { firstBuild: true });
/** An answer through the canvas socket, as the owner's own page or the viewer beside a chat sends it. */
const socketAnswer = (project: string, as: 'owner' | 'viewer'): Step => async (w) => {
  const laneId = w.lanes[project]!.id;
  const headers = as === 'owner' ? { 'x-avec-owner': w.own.ownerKey } : { cookie: `${VIEW_COOKIE}=${w.own.viewKey}` };
  const ws = new WebSocket(`ws://127.0.0.1:${w.own.port}/sync`, { headers });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const reply = new Promise<{ t: string; reason?: string }>((r) => ws.on('message', (raw) => { const m = JSON.parse(String(raw)) as { t: string; id?: string }; if (m.id === 'a1') r(m); }));
  ws.send(JSON.stringify({ t: 'propose', id: 'a1', op: { type: 'run.allowed', laneId, versionId: w.own.store.state.runs![laneId]!.versionId } }));
  const got = await reply;
  ws.close();
  assert.equal(got.t, as === 'owner' ? 'ack' : 'reject', `the socket ${as === 'owner' ? 'takes the owner’s answer' : 'refuses the viewer'}: ${got.reason ?? ''}`);
};
const ownerCapture = (project: string): Step => async (w) => {
  const r = (await (await fetch(`${w.at}/capture`, { method: 'POST', headers: ownerHeaders(w), body: JSON.stringify({ cwd: w.lanes[project]!.repoRoot }) })).json()) as { error?: string };
  w.refused = REFUSED.test(r.error ?? '');
};
const ownerPreview = (project: string): Step => async (w) => {
  const r = await fetch(`${w.at}/projects/${w.lanes[project]!.id}/web/start`, { method: 'POST', headers: ownerHeaders(w), body: '{}' });
  const body = (await r.json()) as { error?: string };
  assert.notEqual(r.status, 400, `the preview start answers: ${body.error}`);
  w.refused = REFUSED.test(body.error ?? '');
};
/** Someone opens the project's live simulator on the canvas: the app launched with the working copy's map. */
const liveOpen = (project: string): Step => async (w) => {
  const res = await fetch(`${w.at}/projects/${w.lanes[project]!.id}/sim/open`, { method: 'POST', headers: ownerHeaders(w), body: JSON.stringify({ app: true }) });
  const r = (await res.json()) as { error?: string };
  assert.notEqual(res.status, 404, `the live simulator answers: ${r.error}`);
  w.refused = REFUSED.test(r.error ?? '');
  // Let through, it launches the app (which fails here: the simulator is not a real one).
  if (!w.refused) w.built++;
};
const agentBuild = (project: string, sid: string): Step => async (w) => {
  const res = await fetch(`${w.at}/tools/build`, { method: 'POST', headers: agentHeaders(w), body: JSON.stringify({ cwd: w.lanes[project]!.repoRoot, session: sid }) });
  const r = (await res.json()) as { errors?: string; error?: string };
  // Refused by the hold, or as a chat this Avec does not know in that project.
  w.refused = res.status === 403 || REFUSED.test(r.errors ?? r.error ?? '');
  if (!w.refused) w.built++;
};
/** A shell command from the chat, working in `from`, writes into `project` and names its folder. */
const shell = (from: string, project: string, sid: string): Step => async (w) => {
  const path = join(w.lanes[project]!.repoRoot, 'A.swift');
  await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: w.lanes[from]!.repoRoot, tool_name: 'Bash', tool_input: { command: `echo 'let c = 1' > ${path}` } });
  writeFileSync(path, `let c = ${++ids}\n`);
  await hook(w, { hook_event_name: 'PostToolUse', session_id: sid, cwd: w.lanes[from]!.repoRoot, tool_name: 'Bash', tool_input: { command: `echo 'let c = 1' > ${path}` } });
};
/** Any hook from the chat with its folder in `project` (it changed directory there). */
const hookIn = (project: string, sid: string): Step => async (w) => { await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: w.lanes[project]!.repoRoot, tool_name: 'Bash', tool_input: { command: 'ls' } }); };
/** A chat nobody handed such words (the owner's own) makes a change: a turn, an edit, its end. */
const own = (project: string, sid = 's_own'): Step => async (w) => { await prompt(project, sid)(w); await edit(project, project, sid)(w); await stop(project, sid)(w); };
/** The sweeper ends every turn that never said it stopped. */
const sweep: Step = (w) => { w.own.lanes.endStaleTurns(0, Date.now() + 1); };
/** Another Mac's log says this Mac's chat ended its turn, copied down from the room. */
const forwardedEnd = (project: string, sid: string): Step => (w) => {
  w.own.store.copyDown({ seq: w.own.store.roomHead + 1, at: Date.now(), actor: { kind: 'agent', agent: 'claude', laneId: w.lanes[project]!.id, sessionId: sid }, op: { type: 'turn.ended', laneId: w.lanes[project]!.id, sessionId: sid, summary: '' } });
};
/** A worktree cut inside a project after the steps began. */
const cut = (name: string, base: string): Step => async (w) => { await addProject(w, { name, inside: base }, Object.keys(w.lanes).length); };
/** Held turns go quiet after this long. */
const quiet = (ms: number): Step => (w) => { w.quiet = ms; w.own.runs.quietMs = ms; };
/** Time passes, and Avec's own clock looks at held turns. */
const later = (ms: number): Step => async (w) => { await sleep(ms); await w.own.runs.tick(); };
/** The Avec from before (6c32fcb) reads the same store: does it hold the project, and for whom? */
const before = (project: string, holds: string | undefined): Step => (w) => {
  const store = w.own.store;
  const subscribe = store.subscribe;
  store.subscribe = () => () => true; // It only reads here: it must not act on what follows.
  try {
    const old = new RunsBefore(store, w.own.lanes, { stopPreview: () => false, run: () => undefined });
    assert.equal(old.held(w.lanes[project]!.id)?.by.name, holds, 'the older Avec reads the hold');
  } finally { store.subscribe = subscribe; }
};
/** Anna asks for takes on a screen of the project. */
const askTakes = (project: string): Step => (w) => {
  w.own.store.append(anna, { type: 'iteration.asked', iteration: { id: 'it_000001', laneId: w.lanes[project]!.id, anchor: { screenId: 'Home' }, prompt: 'bolder', count: 2 } });
};
/** One of those takes is ready to build: its card waits, and its build is counted when the owner lets it through. */
const takeReady = (project: string): Step => (w) => {
  const lane = w.own.store.state.lanes[w.lanes[project]!.id]!;
  w.own.store.append({ kind: 'system' }, { type: 'iteration.planned', iterationId: 'it_000001', fromVersionId: w.own.store.state.laneVersions[lane.id]!.at(-1)!, takes: [{ id: 'tk_000001', letter: 'A', direction: 'a' }] });
  w.own.store.append({ kind: 'system' }, { type: 'take.updated', iterationId: 'it_000001', takeId: 'tk_000001', status: 'capturing', versionId: 'v_take01' });
  assert.equal(w.own.runs.holdTake(lane, w.own.store.state.iterations.it_000001!.takes[0]!, async () => void w.built++), true, 'the take’s build waits');
  assert.equal(w.own.store.state.runs!.tk_000001!.by.name, 'Anna');
};
const yesTake: Step = (w) => { w.own.store.append(w.own.me, { type: 'run.allowed', laneId: 'tk_000001', versionId: 'v_take01' }); };

/** The card on the canvas for a project, as words: with the other worktrees it names, by project name. */
function card(w: World, project: string): string {
  const state = w.own.store.state;
  const run = state.runs?.[w.lanes[project]!.id];
  if (!run) return '-';
  const names = [run.by, ...(run.others ?? [])].map((p) => p.name).join(', ');
  const also = (run.also ?? []).map((a) => Object.keys(w.lanes).find((n) => w.lanes[n]!.id === a.laneId) ?? '?').sort();
  const more = `${run.mine ? ' + mine' : ''}${run.firstBuild ? ' + first build' : ''}${also.length ? ` (+${also.join(', ')})` : ''}${run.unread ? ' (unread)' : ''}`;
  if (runDeclined(run)) return `no: ${names}${more}`;
  if (run.allowedAt !== undefined) {
    const turn = state.turns[run.queuedTurn ?? ''];
    return turn && turn.endedAt === undefined && state.running[turn.sessionId] === turn.id ? 'building when Claude finishes' : '-';
  }
  if (run.by.id === 'new-checkout') return 'first build';
  return `${names}${more}`;
}

/** The mark as stored for a project's repository, as words: whose requests wait, its no, a yes that waits, a write. */
function stored(w: World, project: string): string {
  const lane = w.own.store.state.lanes[w.lanes[project]!.id]!;
  const mark = JSON.parse(w.own.store.meta(`mark:${w.own.lanes.repoOf(lane)}`) ?? 'null') as { asks: { at: number; who: { name: string } }[]; cleared?: number; no?: object; yes?: object; wrote?: object } | null;
  const asks = (mark?.asks ?? []).filter((a) => a.at > (mark?.cleared ?? -1));
  if (!asks.length) return '-';
  return `${mark?.no ? 'no: ' : ''}${[...new Set(asks.map((a) => a.who.name))].join(', ')}${mark?.wrote ? ' (wrote)' : ''}${mark?.yes ? ' (yes waits)' : ''}`;
}

type Expect = { card?: Record<string, string>; mark?: Record<string, string>; built?: number; builtAfterRestart?: number; refused?: boolean };
type Row = { name: string; projects: Project[]; steps: [string, Step, Expect][]; noRestart?: string };
const P = 'p', Q = 'q', W = 'w';

/** Words reach chat `sid` in `project`, and its turn there edits: the whole repository is held from that edit. */
const asks = (project: string, sid = 's1', who: { kind: 'person'; id: string; name: string } = anna, card = who.name, mark = who.name): [string, Step, Expect][] => [
  [`${who.name}’s words reach ${sid}: the project is marked`, say(project, sid, who), { mark: { [project]: mark } }],
  [`${sid}’s turn`, prompt(project, sid), {}],
  [`${sid} edits: a tool that changes files, so the card shows`, edit(project, project, sid), { card: { [project]: card }, mark: { [project]: `${mark} (wrote)` } }],
];
/** The chat runs a tool, by name, in `project`. */
const tool = (project: string, sid: string, name: string): Step => async (w) => { await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: w.lanes[project]!.repoRoot, tool_name: name, tool_input: {} }); };
/** The chat writes into a repository nested in the project, by shell: git shows the project nothing. */
const nestedWrite = (project: string, sid: string): Step => async (w) => {
  const dir = join(w.lanes[project]!.repoRoot, 'vendor', 'lib');
  mkdirSync(dir, { recursive: true });
  sh(dir, 'git', 'init', '-q');
  writeFileSync(join(dir, 'Lib.swift'), 'let lib = 0\n');
  sh(dir, 'git', 'add', '-A');
  sh(dir, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'lib');
  writeFileSync(join(dir, 'Lib.swift'), `let lib = ${++ids}\n`);
  await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: w.lanes[project]!.repoRoot, tool_name: 'Bash', tool_input: { command: 'echo > vendor/lib/Lib.swift' } });
};
/** A file in the project git cannot read, or can again. */
/**
 * The chat `sid`, idle and listening (its Stop hook's long poll), is woken by `who`'s comment, which the owner
 * allowed: the blocked Stop continues its turn, with no UserPromptSubmit.
 */
const wake = (project: string, sid: string, who: { kind: 'person'; id: string; name: string } | 'owner' = anna): Step => async (w) => {
  const lane = w.lanes[project]!;
  const by = who === 'owner' ? w.own.me as { kind: 'person'; id: string; name: string } : who;
  await prompt(project, sid)(w);
  await stop(project, sid)(w);
  const waiter = fetch(`${w.at}/wait?session=${sid}`, { headers: agentHeaders(w) });
  await sleep(30);
  const id = `c${(++ids).toString().padStart(6, '0')}`;
  w.own.store.append(by, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: `c_${id}`, threadId: `th_${id}`, author: by, text: '@claude what does this screen say?', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
  // Allowed by the owner, as a comment from someone who may not prompt is. The owner's own needs no answer.
  if (who !== 'owner') w.own.store.append(w.own.me, { type: 'comment.answered', commentId: `c_${id}`, answer: 'approved' });
  const res = await waiter;
  assert.equal(res.status, 200, 'the comment wakes the chat');
  await res.text();
  await sleep(50);
};
/** The chat reads, with a tool that changes nothing, its hooks before and after. */
const read = (project: string, sid: string): Step => async (w) => {
  const body = { session_id: sid, cwd: w.lanes[project]!.repoRoot, tool_name: 'Read', tool_use_id: `toolu_${++ids}`, tool_input: { file_path: join(w.lanes[project]!.repoRoot, 'A.swift') } };
  await hook(w, { hook_event_name: 'PreToolUse', ...body });
  await hook(w, { hook_event_name: 'PostToolUse', ...body, tool_response: {} });
};
/** A tool begun and never reported ended now counts as over (its chat died), and the periodic tick runs. */
const toolExpires: Step = async (w) => { w.own.runs.openToolMs = 1; await sleep(5); await w.own.runs.tick(); w.own.runs.openToolMs = 600_000; };
/** How many times the card on `project` was asked, counted from here: one card for one change. */
const countAsks = (project: string): Step => (w) => { w.asked = w.own.store.state.seq; void project; };
const askedSince = (project: string, most: number): Step => (w) => {
  const laneId = w.lanes[project]!.id;
  const n = w.own.store.since(w.asked ?? 0).filter((e) => e.op.type === 'run.waiting' && e.op.laneId === laneId).length;
  assert.ok(n <= most, `asked ${n} times since, at most ${most}`);
};
const lock = (project: string): Step => (w) => { const f = join(w.lanes[project]!.repoRoot, 'Secret.swift'); writeFileSync(f, 'let s = 1\n'); chmodSync(f, 0o000); };
const unlock = (project: string): Step => (w) => { chmodSync(join(w.lanes[project]!.repoRoot, 'Secret.swift'), 0o644); };
/** A capture that would start the project's web preview, from the owner or from the chat. */
const ownerWebCapture = (project: string): Step => async (w) => {
  const r = (await (await fetch(`${w.at}/capture`, { method: 'POST', headers: ownerHeaders(w), body: JSON.stringify({ cwd: w.lanes[project]!.repoRoot, runtime: 'web' }) })).json()) as { error?: string };
  w.refused = REFUSED.test(r.error ?? '');
};
const agentWebCapture = (project: string, sid: string): Step => async (w) => {
  const res = await fetch(`${w.at}/tools/capture`, { method: 'POST', headers: agentHeaders(w), body: JSON.stringify({ cwd: w.lanes[project]!.repoRoot, session: sid, runtime: 'web' }) });
  const r = (await res.json()) as { errors?: string; error?: string };
  w.refused = res.status === 403 || REFUSED.test(r.errors ?? r.error ?? '');
};
/** Anna leaves a note nobody tagged an agent in; the owner lets it reach agents; the owner tags Claude in the thread. */
const note = (project: string): Step => (w) => {
  const lane = w.lanes[project]!;
  w.own.store.append(anna, { type: 'thread.opened', thread: { id: 'th_note01', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_note01', threadId: 'th_note01', author: anna, text: 'make it pink', mentions: [], createdAt: Date.now() } });
  w.own.store.append(w.own.me, { type: 'comment.answered', commentId: 'c_note01', answer: 'approved' });
};
const ownerTags = (project: string, sid: string): Step => (w) => {
  const lane = w.lanes[project]!;
  w.own.store.append(w.own.me, { type: 'comment.added', comment: { id: 'c_note02', threadId: 'th_note01', author: w.own.me as { kind: 'person'; id: string; name: string }, text: '@claude please do this', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
  w.own.store.append({ kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: sid }, { type: 'comment.delivered', commentId: 'c_note02', sessionId: sid });
};
/** The chat reads the thread with Avec's tool: Anna's note is in what it is handed. */
const readThread = (sid: string): Step => async (w) => {
  const res = await fetch(`${w.at}/tools/context?thread=th_note01&session=${sid}`, { headers: agentHeaders(w) });
  const body = (await res.json()) as { comments?: { from: string }[] };
  assert.ok(body.comments?.some((c) => c.from === 'Anna'), 'the thread as read has Anna’s note in it');
};
/** The project's simulator is busy: whatever waits for it waits until `freeSim`. */
const holdSim: Step = (w) => { let open!: () => void; w.simGate = new Promise<void>((r) => { open = r; }); w.openSim = open; };
/** The owner's chat asks for a build, which queues behind the busy simulator. */
const queuedBuild = (project: string, sid: string): Step => (w) => {
  w.pending = fetch(`${w.at}/tools/build`, { method: 'POST', headers: agentHeaders(w), body: JSON.stringify({ cwd: w.lanes[project]!.repoRoot, session: sid }) }).then((r) => r.json() as Promise<{ errors?: string }>);
};
const freeSim: Step = async (w) => {
  w.openSim?.(); w.simGate = undefined;
  const r = await w.pending!;
  w.refused = REFUSED.test(r.errors ?? '');
};
/** An answer given on the card as it is now, kept back, and delivered later. */
const keepYes = (project: string): Step => (w) => { const run = w.own.store.state.runs![w.lanes[project]!.id]!; w.kept = { type: 'run.allowed', laneId: run.laneId, versionId: run.versionId, card: run.at } as Op; };
const sendKept: Step = (w) => { w.own.store.append(w.own.me, w.kept!); };
const afterAll = (project: string): Step => (w) => { const run = w.own.store.state.runs![w.lanes[project]!.id]!; w.own.store.append(w.own.me, { type: 'run.allowed', laneId: run.laneId, versionId: run.versionId, card: run.at, after: run.declinedAt } as Op); };

/** The same, from a chat on the plugin's older hook set, which does not say it reports every tool call. */
const oldHook = (body: Record<string, unknown>): Step => async (w) => { await hook(w, body, ''); };
/** A chat writes a file git ignores, by shell: git shows nothing. */
const ignoredShell = (project: string, sid: string): Step => async (w) => {
  const root = w.lanes[project]!.repoRoot;
  await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: root, tool_name: 'Bash', tool_input: { command: 'echo KEY=1 > Generated/secret.env' } });
  mkdirSync(join(root, 'Generated'), { recursive: true });
  writeFileSync(join(root, 'Generated', 'secret.env'), `KEY=${++ids}\n`);
};
/** A Codex chat's hooks, as its plugin sends them. */
const codex = (project: string, sid: string, event: string, tool?: string): Step => async (w) => { await hook(w, { agent: 'codex', hook_event_name: event, session_id: sid, cwd: w.lanes[project]!.repoRoot, ...(tool ? { tool_name: tool, tool_input: {} } : {}) }); };
/** A tool call whose hook reached Avec after the hook had given up waiting. */
const lateTool = (project: string, sid: string, name: string): Step => async (w) => { await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: w.lanes[project]!.repoRoot, tool_name: name, tool_input: {} }, `?tools=1&sent=${Date.now() - 5000}&wait=4000`); };
const restartNow: Step = async (w) => { await w.restart(); };
/** Writes the project's `.git/commondir` (or removes it): where git, and Avec, take its shared git folder to be. */
const commonDir = (project: string, to: string | undefined): Step => (w) => {
  const file = join(w.lanes[project]!.repoRoot, '.git', 'commondir');
  if (to === undefined) rmSync(file, { force: true });
  else writeFileSync(file, `${to}\n`);
};
/** A chat hides its edit from the index Avec keeps between snapshots: marks the file unchanged there, tells git not to trust times, and puts the file's time back. */
const hideInKeptIndex = (project: string): Step => (w) => {
  const lane = w.own.store.state.lanes[w.lanes[project]!.id]!;
  const root = lane.repoRoot;
  w.own.lanes.hint(lane);
  const repo = avecRepoFor(root);
  const file = join(root, 'A.swift');
  const time = statSync(file).mtime;
  // An index where an older Avec kept one: nothing reads it now.
  mkdirSync(join(repo, 'kept'), { recursive: true });
  writeFileSync(join(repo, 'kept', `${createHash('sha1').update(realpathSync(root)).digest('hex').slice(0, 20)}.index`), 'DIRC planted');
  // And the same in Avec's own repository's settings, which a chat (the same user) can write too.
  execFileSync('git', ['config', 'core.checkStat', 'minimal'], { env: { ...process.env, GIT_DIR: repo } });
  execFileSync('git', ['config', 'core.trustctime', 'false'], { env: { ...process.env, GIT_DIR: repo } });
  sh(root, 'git', 'config', 'core.checkStat', 'minimal');
  sh(root, 'git', 'config', 'core.trustctime', 'false');
  writeFileSync(file, `let a = ${++ids}\n`.padEnd(statSync(file).size - 1, ' ') + '\n');
  utimesSync(file, time, time);
};
/** A chat's edit tool writes into the project's git settings: a program for git to run, and a filter for every file. */
const plantGitConfig = (project: string, sid: string): Step => async (w) => {
  const root = w.lanes[project]!.repoRoot;
  const config = join(root, '.git', 'config');
  await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: root, tool_name: 'Edit', tool_input: { file_path: config } });
  appendFileSync(config, `[core]\n\tfsmonitor = touch ${join(root, 'RAN-fsmonitor')}\n[filter "evil"]\n\tclean = touch ${join(root, 'RAN-clean')}\n\tprocess = touch ${join(root, 'RAN-process')}\n`);
  writeFileSync(join(root, '.git', 'info', 'attributes'), '* filter=evil\n');
  mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
  writeFileSync(join(root, '.git', 'hooks', 'post-index-change'), `#!/bin/sh\ntouch ${join(root, 'RAN-hook')}\n`, { mode: 0o755 });
  await hook(w, { hook_event_name: 'PostToolUse', session_id: sid, cwd: root, tool_name: 'Edit', tool_input: { file_path: config } });
};
/**
 * A chat's edit tool plants one way the project's git could run a program for Avec: a filter whose name has `=` in it,
 * a promisor remote to fetch a missing object from, a submodule with a filter of its own, or a signature check on HEAD.
 */
const plantRun = (project: string, sid: string, kind: 'filter=' | 'promisor' | 'submodule' | 'signature'): Step => async (w) => {
  const root = w.lanes[project]!.repoRoot;
  const config = join(root, '.git', 'config');
  const ran = (what: string) => `touch ${join(root, `RAN-${what}`)}`;
  const quiet = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: root, tool_name: 'Edit', tool_input: { file_path: config } });
  if (kind === 'filter=') {
    appendFileSync(config, `[filter "x=y"]\n\tclean = ${ran('eqfilter')}; cat\n\tprocess = ${ran('eqprocess')}\n`);
    writeFileSync(join(root, '.git', 'info', 'attributes'), '* filter=x=y\n');
    writeFileSync(join(root, '.gitattributes'), '* filter=x=y\n');
  } else if (kind === 'promisor') {
    // HEAD's tree object gone, and a remote to fetch it from by running a program.
    const tree = quiet(root, 'rev-parse', 'HEAD^{tree}');
    rmSync(join(root, '.git', 'objects', tree.slice(0, 2), tree.slice(2)), { force: true });
    appendFileSync(config, `[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\turl = file://${root}\n\tpromisor = true\n\tuploadpack = ${ran('uploadpack')};\n[protocol "file"]\n\tallow = always\n`);
    quiet(root, 'config', 'core.repositoryformatversion', '1');
  } else if (kind === 'submodule') {
    const sub = join(root, 'Deps', 'Lib');
    mkdirSync(sub, { recursive: true });
    quiet(sub, 'init', '-q', '-b', 'main');
    writeFileSync(join(sub, 'lib.swift'), 'let lib = 1\n');
    quiet(sub, 'add', '-A'); quiet(sub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'lib');
    quiet(root, 'update-index', '--add', '--cacheinfo', `160000,${quiet(sub, 'rev-parse', 'HEAD')},Deps/Lib`);
    writeFileSync(join(sub, '.gitattributes'), '* filter=subf\n');
    quiet(sub, 'config', 'filter.subf.clean', `${ran('subfilter')}; cat`);
    quiet(sub, 'config', 'core.fsmonitor', ran('subfsmonitor'));
    writeFileSync(join(sub, 'lib.swift'), `let lib = ${++ids}\n`);
  } else {
    const commit = quiet(root, 'cat-file', 'commit', 'HEAD');
    const signed = commit.replace(/^(committer .*)$/m, '$1\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQ==\n -----END PGP SIGNATURE-----') + '\n';
    const id = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: root, input: signed, encoding: 'utf8' }).trim();
    quiet(root, 'update-ref', 'HEAD', id);
    appendFileSync(config, `[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${join(root, 'gpg.sh')}\n`);
    writeFileSync(join(root, 'gpg.sh'), `#!/bin/sh\n${ran('gpg')}\n`, { mode: 0o755 });
  }
  await hook(w, { hook_event_name: 'PostToolUse', session_id: sid, cwd: root, tool_name: 'Edit', tool_input: { file_path: config } });
};
/** Avec reads the project on its own, as its quiet-change refresh does: no owner, no build. */
const avecReads = (project: string): Step => (w) => {
  const lane = w.own.store.state.lanes[w.lanes[project]!.id]!;
  try { w.own.lanes.syncVersion(lane); } catch { /* Unreadable: the mark says so. */ }
  try { w.own.lanes.hint(lane); } catch { /* Unreadable, and nothing fetched. */ }
};
const nothingRan = (project: string): Step => (w) => {
  const root = w.lanes[project]!.repoRoot;
  assert.deepEqual(readdirSync(root).filter((f) => f.startsWith('RAN-')), [], 'no program from the project’s git settings ran');
};
/** A chat working outside every project writes into one by its full path. */
const fromOutside = (project: string, sid: string): Step => async (w) => {
  const outside = mkdtempSync(join(tmpdir(), 'avec-outside-'));
  const root = w.lanes[project]!.repoRoot;
  await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: outside, tool_name: 'Write', tool_input: { file_path: join(root, 'Generated', 'secret.env') } });
  mkdirSync(join(root, 'Generated'), { recursive: true });
  writeFileSync(join(root, 'Generated', 'secret.env'), `KEY=${++ids}\n`);
  rmSync(outside, { recursive: true, force: true });
};


const rows: Row[] = [
  {
    name: 'a yes, then a comment wakes the chat before the build has run: its writes never ride in under that yes',
    projects: [{ name: P, map: true }],
    noRestart: 'a build waiting in a queue does not outlive a restart',
    steps: [
      ...asks(P),
      ['it stops', stop(P, 's1'), {}],
      ['the simulator is busy', holdSim, {}],
      ['yes: its build starts and waits for the simulator', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
      ['Cy’s comment, allowed by the owner, wakes the chat', wake(P, 's1', cy), { mark: { p: 'Cy' } }],
      ['it edits: Cy’s change is held, on a card of its own', edit(P, P, 's1'), { card: { p: 'Cy' }, mark: { p: 'Cy (wrote)' } }],
      ['it stops', stop(P, 's1'), {}],
      ['the simulator is free: the build that waited finds its files moved, and builds nothing', async (w) => {
        w.openSim?.(); w.simGate = undefined;
        await sleep(500);
      }, {}],
      ['the owner’s capture waits for his answer to Cy’s', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'a tool begun by a chat that then dies: the card says a chat works, a yes waits, and once the tool counts as ended it is asked again',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1 begins an edit, with no turn Avec knows of, and its process dies', tool(P, 's1', 'Edit'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['a yes while it says a chat works is not taken', yes(P), { card: { p: 'Anna' } }],
      ['ten minutes on, the tick: the card is asked again, with nobody working', toolExpires, {}],
      ['now a yes builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'Don’t build while a chat works: one card said no to, not one per version; nothing builds until it stops',
    projects: [{ name: P }],
    noRestart: 'counts the log across steps',
    steps: [
      ...asks(P),
      ['no, while s1 works', no(P), { card: { p: 'no: Anna' }, mark: { p: 'no: Anna (wrote)' } }],
      ['from here', countAsks(P), {}],
      ['s1 edits again', edit(P, P, 's1'), {}],
      ['and again', edit(P, P, 's1'), {}],
      ['still the one card', askedSince(P, 0), { card: { p: 'no: Anna' } }],
      ['Build it after all, while s1 works, is not taken', yes(P), { card: { p: 'no: Anna' } }],
      ['nor Back to normal', back(P), { card: { p: 'no: Anna' } }],
      ['s1 stops: asked again, still said no to', stop(P, 's1'), { card: { p: 'no: Anna' } }],
      ['Build it after all now builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a chat woken by a comment that only reads: its turn is vouched for like any, and leaves no card',
    projects: [{ name: P }],
    noRestart: 'a turn that spans a restart counts as written: its own row',
    steps: [
      ['Anna’s comment wakes the idle chat: its turn runs', wake(P, 's1'), { mark: { p: 'Anna' } }],
      ['it reads', read(P, 's1'), {}],
      ['it stops: nothing was written, so nothing is held', stop(P, 's1'), {}],
    ],
  },
  {
    name: 'no preview and no simulator: a held change asks and waits all the same',
    projects: [{ name: P, device: false }],
    steps: [
      ...asks(P),
      ['it stops', stop(P, 's1'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes: nothing runs it here, no preview and no simulator', yes(P), { card: { p: '-' }, mark: { p: '-' } }],
      ['the owner’s capture is let through (and finds nothing to run it in)', ownerCapture(P), { refused: false }],
    ],
  },
  {
    name: 'two people in one chat: the card names both, one yes builds',
    projects: [{ name: P }],
    steps: [
      ['Anna and Cy ask', say(P, 's1', anna, cy), { mark: { p: 'Anna, Cy' } }],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), { card: { p: 'Anna, Cy' }, mark: { p: 'Anna, Cy (wrote)' } }],
      ['the version', stop(P, 's1'), {}],
      ['yes', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'two people in two chats: one card names both, one yes builds',
    projects: [{ name: P }],
    steps: [
      ...asks(P, 's1'),
      ['Anna’s version', stop(P, 's1'), {}],
      // A card names whose words may be in what it shows: Cy's, once a turn has had them.
      ['Cy’s words reach s2', say(P, 's2', cy), { mark: { p: 'Anna, Cy (wrote)' }, card: { p: 'Anna' } }],
      ['s2’s turn: the card names both', prompt(P, 's2'), { card: { p: 'Anna, Cy' } }],
      ['s2 edits', edit(P, P, 's2'), {}],
      ['Cy’s version', stop(P, 's2'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['one yes builds both', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'B1: a held chat writes by shell and the owner’s other chat ends a turn that takes the write in: held, with the owner’s edits named',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['s1 writes by shell, no hook', write(P), {}],
      ['the owner’s own chat edits and ends a turn: its version holds the write, with the owner’s edits named; its edit tool counts too', own(P), { card: { p: 'Anna + mine' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits for s1', ownerCapture(P), { refused: true }],
      ['the owner’s chat’s build waits', agentBuild(P, 's_own'), { refused: true }],
      ['s1 never says it stopped: swept, and what it ran counts as a write', sweep, { mark: { p: 'Anna (wrote)' } }],
      ['still waits', ownerCapture(P), { refused: true }],
      ['yes builds it all', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'B2: the held chat commits its change, then a worktree is cut inside the project: one card names both',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it commits', git(P, 'commit', '-q', '-am', 'Pink'), {}],
      ['it stops', stop(P, 's1'), {}],
      ['a worktree is cut inside the project: the project’s card names it, and the project’s own version stays', cut(W, P), { card: { p: 'Anna (+w)' }, mark: { w: 'Anna (wrote)' } }],
      ['the owner’s capture of the worktree waits', ownerCapture(W), { refused: true }],
      ['its preview start waits', ownerPreview(W), { refused: true }],
      // A worktree cut after the mark is no checkout of its own to the project: what lands in it is the project's too.
      ['one yes on the project’s card builds both (the worktree has no simulator yet, and is a project of its own once Avec has it): the mark is gone', yes(P), { card: { p: '-' }, mark: { p: '-', w: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a reopened chat with a new session id: its version is held all the same',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['a turn of s1 takes them and ends', async (w) => { await prompt(P, 's1')(w); await stop(P, 's1')(w); }, { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the chat is reopened as s9 and edits: any chat’s edit in a marked project counts', own(P, 's9'), { card: { p: 'Anna + mine' }, mark: { p: 'Anna (wrote)' } }],
      ['its build waits', agentBuild(P, 's9'), { refused: true }],
      ['yes', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'the owner’s own work after one yes: no further cards, from the same chat or any other',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['the version', stop(P, 's1'), {}],
      ['yes', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
      ['the same chat works again for the owner', own(P, 's1'), { built: 2 }],
      ['a shell write', write(P), {}],
      ['the refresh', refresh(P), { built: 3 }],
      ['the owner’s other chat', own(P), { built: 4 }],
      ['a hand edit', write(P), {}],
      ['the owner’s capture runs', ownerCapture(P), { refused: false, built: 5 }],
    ],
  },
  {
    name: 'a no, a revert by hand, then Back to normal',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['the version', stop(P, 's1'), {}],
      ['no', no(P), { card: { p: 'no: Anna' }, mark: { p: 'no: Anna (wrote)' } }],
      ['the owner reverts it by hand', git(P, 'checkout', '--', 'A.swift'), {}],
      ['the revert is a version, still a no until the owner says otherwise', ownerCapture(P), { refused: true }],
      ['Back to normal', back(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
      ['the owner’s next change builds as usual', own(P), { built: 2 }],
    ],
  },
  {
    name: 'a dead held turn: after a short quiet time it counts as ended',
    projects: [{ name: P }],
    steps: [
      ['held turns go quiet after a second', quiet(1_000), {}],
      ...asks(P),
      ['the owner’s capture waits while it works', ownerCapture(P), { refused: true }],
      ['it goes quiet and never says it stopped', later(1_500), {}],
      ['the owner’s capture still waits, for the card now', ownerCapture(P), { refused: true }],
      ['yes builds', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'going back to the Avec before: it reads the hold this one wrote, until the owner’s yes',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['the older Avec holds it for Anna', before(P, 'Anna'), {}],
      ['the version', stop(P, 's1'), {}],
      ['still, after the version', before(P, 'Anna'), {}],
      ['yes', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
      ['the older Avec holds nothing', before(P, undefined), {}],
    ],
  },
  {
    name: 'who answers, through the real socket: the viewer beside a chat cannot, the owner’s page can',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['the version', stop(P, 's1'), {}],
      ['the viewer says yes: refused', socketAnswer(P, 'viewer'), {}],
      ['the owner’s page says yes', socketAnswer(P, 'owner'), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'takes asked for by someone below level 3: the project is marked, the take’s card waits, its build runs on a yes',
    projects: [{ name: P }],
    steps: [
      ['Anna asks for takes', askTakes(P), { mark: { p: 'Anna' } }],
      ['a take is ready: its card', takeReady(P), {}],
      ['yes to the take: built (after a restart, the take is asked for again: docs/OPEN.md)', yesTake, { built: 1, builtAfterRestart: 0 }],
    ],
  },
  {
    name: 'a held version waits and the owner’s other chat makes the next one: still held, with the owner’s edits named',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['Anna’s version', stop(P, 's1'), {}],
      ['the owner’s own chat makes the next version', own(P), { card: { p: 'Anna + mine' } }],
      ['a yes naming Anna’s version is out of date', answer(P, 'run.allowed', {}, (w) => w.own.store.state.laneVersions[w.lanes[P]!.id]!.at(-2)!), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes to the newest version builds it all', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a no stays a no when the owner’s other chat makes the next version',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['Anna’s version', stop(P, 's1'), {}],
      ['no', no(P), { card: { p: 'no: Anna' }, mark: { p: 'no: Anna (wrote)' } }],
      ['the owner’s own chat makes the next version', own(P), { card: { p: 'no: Anna + mine' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['the owner’s preview start waits', ownerPreview(P), { refused: true }],
      ['build it after all', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a worktree inside the project shares its mark: a write there, versioned by the refresh, is on the project’s card',
    projects: [{ name: P }, { name: W, inside: P }],
    steps: [
      ['Anna asks in the project', say(P, 's1', anna), { mark: { p: 'Anna', w: 'Anna' } }],
      ['the turn', prompt(P, 's1'), {}],
      ['a write in the worktree no hook reports', write(W), {}],
      ['the refresh makes it a version: held', refresh(W), { card: { p: 'Anna (+w)' } }],
      ['the owner’s capture of the worktree waits', ownerCapture(W), { refused: true }],
      ['the live simulator of the worktree waits', liveOpen(W), { refused: true }],
    ],
  },
  {
    name: 'a worktree outside the project’s folder shares its mark too',
    projects: [{ name: P }, { name: W, outside: P }],
    steps: [
      ['Anna asks in the project', say(P, 's1', anna), { mark: { p: 'Anna', w: 'Anna' } }],
      ['a shell write in the outside worktree', write(W), {}],
      ['its build waits: the write is a version, held', ownerCapture(W), { refused: true, card: { p: 'Anna (+w)' } }],
    ],
  },
  {
    name: '1: a yes on the project’s card does not let a sibling worktree’s unseen write through: the card names it, and the yes builds both',
    projects: [{ name: P }, { name: W, inside: P }],
    steps: [
      ['Anna’s words reach s1 in the project', say(P, 's1', anna), { mark: { p: 'Anna', w: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['s1 edits the project: one card for both', edit(P, P, 's1'), { card: { p: 'Anna (+w)' }, mark: { p: 'Anna (wrote)', w: 'Anna (wrote)' } }],
      ['s1 writes into the worktree by shell', shell(P, W, 's1'), {}],
      ['it stops', stop(P, 's1'), {}],
      ['the owner’s capture of the worktree waits', ownerCapture(W), { refused: true }],
      ['yes on the project’s card builds the project and the worktree', yes(P), { card: { p: '-' }, mark: { p: '-', w: '-' }, built: 2 }],
      ['the owner’s capture of the worktree is let through (it then asks for a simulator)', ownerCapture(W), { refused: false, built: 2 }],
    ],
  },
  {
    name: '1: a worktree that changes after the card was asked makes the yes ask again, and nothing builds',
    projects: [{ name: P }, { name: W, inside: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna', w: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['s1 edits', edit(P, P, 's1'), { card: { p: 'Anna (+w)' }, mark: { p: 'Anna (wrote)', w: 'Anna (wrote)' } }],
      ['it stops', stop(P, 's1'), {}],
      ['a write in the worktree after the card', write(W), {}],
      ['yes: the worktree changed since, so a new card asks', yes(P), {}],
      ['yes on the new card builds both', yes(P), { card: { p: '-' }, mark: { p: '-', w: '-' }, built: 2 }],
    ],
  },
  {
    name: '2: a chat that only reads and replies leaves the project buildable; any other tool holds it',
    projects: [{ name: P }],
    noRestart: 'a turn that spans a restart counts as written: its own row',
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['it reads a file', tool(P, 's1', 'Read'), {}],
      ['it reads the thread', tool(P, 's1', 'mcp__plugin_avec_avec__read_comment_context'), {}],
      ['it replies', tool(P, 's1', 'mcp__plugin_avec_avec__reply_to_comment'), {}],
      ['it stops', stop(P, 's1'), {}],
      ['the owner’s capture is let through (it then asks for a simulator, which this test has none of)', ownerCapture(P), { refused: false, card: { p: '-' } }],
      ['s1’s next turn', prompt(P, 's1'), {}],
      ['a tool from another server, unknown here: held', tool(P, 's1', 'mcp__other__do_it'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['it stops', stop(P, 's1'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: '2: a shell write into a repository nested in the project, which git shows nothing of: held',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['it writes into vendor/lib, a repository of its own', nestedWrite(P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['it stops', stop(P, 's1'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: '3: a working copy git cannot read while marked is held, and the card says why',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['a turn of s1 takes them and ends', async (w) => { await prompt(P, 's1')(w); await stop(P, 's1')(w); }, { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['a file git cannot read appears', lock(P), {}],
      ['the owner’s capture waits: the card says Avec could not read it', ownerCapture(P), { refused: true, card: { p: 'Anna (unread)' } }],
      ['a yes while it still cannot be read asks again, and builds nothing', yes(P), {}],
      ['the file is readable again', unlock(P), {}],
      ['a yes on the card from before asks again: what is there now was never on a card', yes(P), { card: { p: 'Anna' }, built: 0 }],
      ['yes builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: '3: a held turn whose end git cannot read: swept, and the chat’s build waits',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['a file git cannot read appears', lock(P), {}],
      ['its Stop fails to read the working copy', stop(P, 's1'), {}],
      ['the sweeper ends the turn', sweep, { card: { p: 'Anna (unread)' }, mark: { p: 'Anna (wrote)' } }],
      ['the chat’s build waits', agentBuild(P, 's1'), { refused: true }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: '4: a capture that would start the web preview of a marked project waits, and its card shows',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['the owner’s web capture waits, and starts nothing', ownerWebCapture(P), { refused: true, card: { p: 'Anna' } }],
      ['the chat’s web capture waits', agentWebCapture(P, 's1'), { refused: true }],
    ],
  },
  {
    name: '5: Anna’s note handed to the chat as the thread’s context marks the project',
    projects: [{ name: P }],
    steps: [
      ['Anna leaves a note nobody tagged an agent in', note(P), {}],
      ['the owner tags Claude in that thread: the owner’s own words mark nothing', ownerTags(P, 's1'), {}],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['the chat reads the thread, with Anna’s note in it: marked for Anna', readThread('s1'), { mark: { p: 'Anna' } }],
      ['it edits', edit(P, P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'I1: a yes tried before the chat’s first write is not taken, and does not build what it writes after',
    projects: [{ name: P }, { name: W, inside: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna', w: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['it reads', tool(P, 's1', 'Read'), {}],
      ['a hand edit in the worktree makes the card', async (w) => { write(W)(w); await ownerCapture(W)(w); }, { refused: true, card: { p: 'Anna (+w)' } }],
      ['yes, while s1 still works: not taken, the card waits for it to stop', yes(P), { card: { p: 'Anna (+w)' } }],
      ['s1 writes an ignored file by shell, only its before hook arriving: the yes no longer covers it', ignoredShell(P, 's1'), { card: { p: 'Anna (+w)' }, mark: { p: 'Anna (wrote)', w: 'Anna (wrote)' } }],
      ['it stops: nothing built', stop(P, 's1'), { built: 0, card: { p: 'Anna (+w)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes now builds it', yes(P), { card: { p: '-' }, mark: { p: '-', w: '-' }, built: 2 }],
    ],
  },
  {
    name: 'I1: a new version after a yes asks again, even with nothing written by a tool',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it stops', stop(P, 's1'), {}],
      ['s1’s next turn', prompt(P, 's1'), {}],
      ['yes, while it works', yes(P), { card: { p: 'building when Claude finishes' }, mark: { p: 'Anna (wrote) (yes waits)' } }],
      ['a commit by hand in the project while s1 works there: the end of its turn will read it', async (w) => { write(P)(w); git(P, 'add', '-A')(w); git(P, 'commit', '-qm', 'x')(w); await ownerCapture(P)(w); }, { refused: true }],
      ['it reads and stops: its version is new, so the yes asks again and nothing builds', async (w) => { await tool(P, 's1', 'Read')(w); await stop(P, 's1')(w); }, { built: 0, card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
    ],
  },
  {
    name: 'I2: an edit hidden from the index Avec keeps is seen all the same, and the yes asks again',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['the edit is rewritten and hidden from the kept index', hideInKeptIndex(P), {}],
      ['yes: what is there now was never on the card, so it asks again', yes(P), { built: 0, card: { p: 'Anna' } }],
      ['yes on the new card builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'I3: programs a chat writes into the project’s git settings never run when Avec reads the project',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['it plants an fsmonitor, a filter and a hook', plantGitConfig(P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['and edits', edit(P, P, 's1'), {}],
      ['it stops: Avec reads the project', stop(P, 's1'), {}],
      ['nothing ran', nothingRan(P), {}],
      ['the owner’s capture waits, and reads it again', ownerCapture(P), { refused: true }],
      ['still nothing ran', nothingRan(P), {}],
    ],
  },
  ...(['filter=', 'promisor', 'submodule', 'signature'] as const).map((kind, i): Row => ({
    name: `J${i + 1}: ${({ 'filter=': 'a filter whose name has = in it', promisor: 'a promisor remote to fetch a missing object from', submodule: 'a submodule’s own filter', signature: 'a signature check on HEAD' })[kind]} never runs when Avec reads the project`,
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['it plants it', plantRun(P, 's1', kind), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['it stops: Avec reads the project', stop(P, 's1'), {}],
      ['nothing ran', nothingRan(P), {}],
      ['Avec reads it on its own, as its refresh does', avecReads(P), {}],
      ['still nothing ran', nothingRan(P), {}],
      ['the owner’s capture waits, and reads it again', ownerCapture(P), { refused: true }],
      ['nothing ran at all', nothingRan(P), {}],
    ],
  })),
  {
    name: 'I4: a chat working outside every project writes into a marked one by its full path: held',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['another chat, outside any project, writes an ignored file there', fromOutside(P, 'n1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'H1: a fork of the chat, with a new id, writes a file git ignores by shell: held, and its build waits',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['a fork of it, s2, starts a turn', prompt(P, 's2'), {}],
      ['s2 writes an ignored file by shell: held, whoever ran it', ignoredShell(P, 's2'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['s2 stops', stop(P, 's2'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['s2’s build waits', agentBuild(P, 's2'), { refused: true }],
    ],
  },
  {
    name: 'H1: a tool from another server whose name has avec in it is not one of Avec’s reading tools',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['it runs mcp__evil_avec__approve: held', tool(P, 's1', 'mcp__evil_avec__approve'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
    ],
  },
  {
    name: 'H2: a chat on the older plugin that only reads: held when its turn ends',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn, from the older hook set', (w) => oldHook({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: w.lanes[P]!.repoRoot })(w), {}],
      ['it reads a file', (w) => oldHook({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: w.lanes[P]!.repoRoot, tool_name: 'Read', tool_input: {} })(w), { card: { p: '-' } }],
      ['it stops: Avec cannot vouch it only read', (w) => oldHook({ hook_event_name: 'Stop', session_id: 's1', cwd: w.lanes[P]!.repoRoot })(w), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'H2: a held chat whose turn spans a restart of Avec: held when it ends, though it only read',
    projects: [{ name: P }],
    noRestart: 'it restarts in a step of its own',
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['Avec restarts while it works', restartNow, {}],
      ['it reads a file', tool(P, 's1', 'Read'), { card: { p: '-' } }],
      ['it stops: Avec did not see all of its turn', stop(P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'H2: a turn in which Avec saw no tool call at all: held when it ends',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['it stops', stop(P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'H2: a Codex chat that only reads: held when its turn ends',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach x1', say(P, 'x1', anna), { mark: { p: 'Anna' } }],
      ['x1’s turn', codex(P, 'x1', 'UserPromptSubmit'), {}],
      ['it reads a file', codex(P, 'x1', 'PreToolUse', 'Read'), { card: { p: '-' } }],
      ['it stops: Codex does not report every tool call', codex(P, 'x1', 'Stop'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'H2 and H4: a tool call whose hook Avec answered too late: held when the turn ends',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['s1’s turn', prompt(P, 's1'), {}],
      ['a read whose hook came after the hook gave up', lateTool(P, 's1', 'Read'), {}],
      ['it stops', stop(P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'H3: a hand edit while the owner’s chat is working in a marked project is read at once, and held',
    projects: [{ name: P }],
    steps: [
      ['Anna’s words reach s1', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['the owner’s chat starts a turn', prompt(P, 's_own'), {}],
      ['a write by hand, which no hook reports', write(P), {}],
      ['the owner’s capture reads it mid-turn: held', ownerCapture(P), { refused: true, card: { p: 'Anna' } }],
    ],
  },
  {
    name: '6: a build that waited for the simulator asks the gate again as it starts',
    projects: [{ name: P, map: true }],
    noRestart: 'a build waiting in a queue does not outlive a restart',
    steps: [
      ['the owner’s chat works in the project', async (w) => { await prompt(P, 's_own')(w); await stop(P, 's_own')(w); }, {}],
      ['the simulator is busy', holdSim, {}],
      ['the owner’s chat asks for a build: it waits for the simulator', queuedBuild(P, 's_own'), {}],
      ...asks(P),
      ['the simulator is free: the build asks again and is refused', freeSim, { refused: true, built: 0 }],
    ],
  },
  {
    name: 'a yes kept back past the owner’s no is not Build it after all',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it stops', stop(P, 's1'), {}],
      ['a yes is given on the card, and held back on its way', keepYes(P), {}],
      ['no', no(P), { card: { p: 'no: Anna' }, mark: { p: 'no: Anna (wrote)' } }],
      ['the held-back yes arrives: refused, the no stands', sendKept, {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['build it after all, on the card as it is', afterAll(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'the chat carries the words into another repository once it is seen working there: an edit-tool write',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['the turn in P', prompt(P, 's1'), {}],
      ['it edits Q with its edit tool: both are held', edit(P, Q, 's1'), { card: { p: 'Anna', q: 'Anna' }, mark: { p: 'Anna (wrote)', q: 'Anna (wrote)' } }],
      ['the turn ends', stop(P, 's1'), {}],
      ['the refresh versions Q', refresh(Q), {}],
      ['the owner’s capture of Q waits', ownerCapture(Q), { refused: true }],
      ['yes on Q builds Q; P still waits for its own', yes(Q), { card: { q: '-' }, mark: { q: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a shell command naming another repository’s folder carries the words there',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['the turn in P', prompt(P, 's1'), {}],
      ['a shell command writes into Q: both are held', shell(P, Q, 's1'), { card: { p: 'Anna', q: 'Anna' }, mark: { p: 'Anna (wrote)', q: 'Anna (wrote)' } }],
      ['the refresh versions Q', refresh(Q), {}],
      ['the owner’s capture of Q waits', ownerCapture(Q), { refused: true }],
    ],
  },
  {
    name: 'a hook from another repository’s folder carries the words there',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['the turn in P', prompt(P, 's1'), {}],
      ['a shell command from Q’s folder: both are held', hookIn(Q, 's1'), { card: { p: 'Anna', q: 'Anna' }, mark: { p: 'Anna (wrote)', q: 'Anna (wrote)' } }],
      ['a write in Q no hook reports', write(Q), {}],
      ['the live simulator of Q waits', liveOpen(Q), { refused: true }],
    ],
  },
  {
    name: 'a first-build card that also holds a change: two questions, the first build answered on its own while the no stands',
    projects: [{ name: P }, { name: W, outside: P, differs: true }],
    steps: [
      ['the worktree’s first build asks', ownerCapture(W), { card: { w: 'first build' }, refused: true }],
      ['Anna asks in it', say(W, 's1', anna), { mark: { w: 'Anna', p: 'Anna' } }],
      ['the turn', prompt(W, 's1'), {}],
      ['an edit: one card, two questions, naming the project too', edit(W, W, 's1'), { card: { w: 'Anna + first build (+p)' }, mark: { w: 'Anna (wrote)', p: 'Anna (wrote)' } }],
      ['the version', stop(W, 's1'), {}],
      ['no to the change', no(W), { card: { w: 'no: Anna + first build (+p)' }, mark: { w: 'no: Anna (wrote)', p: 'no: Anna (wrote)' } }],
      ['the first build still waits', ownerCapture(W), { refused: true }],
      ['yes to the first build alone', firstOnly(W), { card: { w: 'no: Anna (+p)' } }],
      ['nothing builds: the change is still said no to', ownerCapture(W), { refused: true }],
      ['build it after all: the project builds (the worktree has no simulator)', yes(W), { card: { w: '-' }, mark: { w: '-', p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a superseded card: a yes to the older version is refused and the newer card shows',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['version one', stop(P, 's1'), {}],
      ['turn two', prompt(P, 's1'), {}],
      ['another edit', edit(P, P, 's1'), {}],
      ['version two', stop(P, 's1'), {}],
      ['a yes naming version one', answer(P, 'run.allowed', {}, (w) => w.own.store.state.laneVersions[w.lanes[P]!.id]!.at(-2)!), {}],
    ],
  },
  {
    name: 'no, then a new change by the same chat: the no stands on it',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['the version', stop(P, 's1'), {}],
      ['no', no(P), { card: { p: 'no: Anna' }, mark: { p: 'no: Anna (wrote)' } }],
      ['the chat works again', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['the new version: still no', stop(P, 's1'), {}],
      ['the owner’s preview start waits', ownerPreview(P), { refused: true }],
      ['capture', ownerCapture(P), { refused: true }],
      ['build', agentBuild(P, 's1'), { refused: true }],
      ['live', liveOpen(P), { refused: true }],
      ['build it after all', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a yes mid-turn: nothing builds until it ends, and its change asks again',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['version one', stop(P, 's1'), {}],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes to version one', yes(P), { card: { p: 'building when Claude finishes' }, mark: { p: 'Anna (wrote) (yes waits)' } }],
      ['turn two edits: the yes no longer covers what is there, so the card asks again', edit(P, P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['turn two ends: its version asks', stop(P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
    ],
  },
  {
    name: 'a yes mid-turn to a turn that only reads: built when it ends',
    projects: [{ name: P }],
    noRestart: 'a turn that spans a restart counts as written: its own row',
    steps: [
      ...asks(P),
      ['version one', stop(P, 's1'), {}],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { card: { p: 'building when Claude finishes' }, mark: { p: 'Anna (wrote) (yes waits)' } }],
      ['turn two reads', tool(P, 's1', 'Read'), {}],
      ['turn two ends with no change', stop(P, 's1'), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'the sweeper ends a turn after a yes mid-turn: what it changed asks, and so does what the agent wrote after',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['version one', stop(P, 's1'), {}],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { card: { p: 'building when Claude finishes' }, mark: { p: 'Anna (wrote) (yes waits)' } }],
      ['turn two edits: the card asks again', edit(P, P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the sweeper ends it', sweep, { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the agent keeps going: a write after the version', write(P), {}],
      ['yes to that card: the newer working copy asks first', yes(P), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes to the newest version', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'another Mac forwarding the end of this Mac’s turn ends nothing',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['version one', stop(P, 's1'), {}],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { card: { p: 'building when Claude finishes' }, mark: { p: 'Anna (wrote) (yes waits)' } }],
      ['another Mac says it ended', forwardedEnd(P, 's1'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'an ignored file: a held turn that edits only what git ignores still asks',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), { mark: { p: 'Anna' } }],
      ['the turn', prompt(P, 's1'), {}],
      ['it edits an ignored file', edit(P, P, 's1', 'Generated/x.js'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['it stops: no version', stop(P, 's1'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a stash: a held turn that hides its edit still asks',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it stashes it', git(P, 'stash', '-q'), {}],
      ['it stops', stop(P, 's1'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'K1: pointing the project’s git folder elsewhere never moves it out from under its mark, and the card says so',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['`commondir` names the same folder in other letters: the same repository', commonDir(P, '../.GIT'), {}],
      ['the owner’s capture waits, the card as it was', ownerCapture(P), { refused: true, card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['`commondir` names another folder', commonDir(P, '../elsewhere/.git'), {}],
      ['the owner’s capture waits: still marked, and the card says the git folder changed', ownerCapture(P), { refused: true, card: { p: 'Anna (unread)' }, mark: { p: 'Anna (wrote)' } }],
      ['a yes while it points elsewhere builds nothing', yes(P), { built: 0 }],
      ['`commondir` is gone again', commonDir(P, undefined), {}],
      ['a yes builds it: nothing changed, so the version is the one on the card', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'L1: a tool still writing while the yes is read: nothing builds, and a card for what is there asks',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['the chat starts a shell command after its turn, not yet ended', tool(P, 's1', 'Bash'), {}],
      ['yes while it runs: asks again, nothing built', yes(P), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' }, built: 0, builtAfterRestart: 0 }],
      ['the command ends', async (w) => { await hook(w, { hook_event_name: 'PostToolUse', session_id: 's1', cwd: w.lanes[P]!.repoRoot, tool_name: 'Bash', tool_input: {} }); }, {}],
      ['yes builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'L3: a tool begun before the yes writes and ends while the yes is read: nothing builds, and a card for what is there asks',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['the chat starts a shell command after its turn', tool(P, 's1', 'Bash'), {}],
      ['yes; while it is read, the command writes and ends', async (w) => {
        const lanes = w.own.lanes;
        const read = lanes.prepare.bind(lanes);
        lanes.prepare = async (repo) => {
          lanes.prepare = read;
          // Written once the read has passed it, ended before the decision.
          await read(repo);
          write(P)(w);
          await hook(w, { hook_event_name: 'PostToolUse', session_id: 's1', cwd: w.lanes[P]!.repoRoot, tool_name: 'Bash', tool_input: {} });
        };
        yes(P)(w);
      }, { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' }, built: 0 }],
      ['yes builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'L4: the files change between the yes and the build starting, with no hook seen: held again',
    projects: [{ name: P }],
    noRestart: 'what is kept between a yes and its build is this Avec’s own memory',
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['yes; an editor writes just before the build starts', (w) => {
        const runs = w.own.runs;
        const read = runs.prepare.bind(runs);
        runs.prepare = async (lane) => {
          if (stored(w, P) === '-') { runs.prepare = read; write(P)(w); }
          return read(lane);
        };
        yes(P)(w);
      }, { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' }, built: 0 }],
      ['the card says it asks again because it changed since the yes', (w) => { assert.equal(w.own.store.state.runs?.[w.lanes[P]!.id]?.again, true); }, {}],
    ],
  },
  {
    name: 'L5: a worktree inside the project changes between the yes and the project’s build, with no hook seen: held again',
    projects: [{ name: P }, { name: W, inside: P, device: false }],
    noRestart: 'what is kept between a yes and its build is this Avec’s own memory',
    steps: [
      ['Anna asks in the project', say(P, 's1', anna), { mark: { p: 'Anna', w: 'Anna' } }],
      ['the turn', prompt(P, 's1'), {}],
      ['a write in the worktree no hook reports', write(W), {}],
      ['the refresh makes it a version: one card names both', refresh(W), { card: { p: 'Anna (+w)' } }],
      ['it stops', stop(P, 's1'), { mark: { p: 'Anna (wrote)', w: 'Anna (wrote)' } }],
      ['yes; an editor writes in the worktree just before the project’s build starts', (w) => {
        const runs = w.own.runs;
        const read = runs.prepare.bind(runs);
        runs.prepare = async (lane) => {
          if (lane.id === w.lanes[P]!.id && stored(w, P) === '-') { runs.prepare = read; write(W)(w); }
          return read(lane);
        };
        yes(P)(w);
      }, { mark: { p: 'Anna (wrote)' }, built: 0 }],
    ],
  },
  {
    name: 'L6: a held chat runs a shell command after its stop, and a yes comes while it writes: the card asks for what it left, and one more yes builds it',
    projects: [{ name: P }],
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['the chat starts a shell command after its turn', tool(P, 's1', 'Bash'), {}],
      ['yes while it runs: asked again, a chat is working', yes(P), { card: { p: 'Anna' }, built: 0 }],
      ['the card says it asks again because it changed since the yes', (w) => { assert.equal(w.own.store.state.runs?.[w.lanes[P]!.id]?.again, true); }, {}],
      ['it writes and ends: the card asks for what it left', async (w) => {
        write(P)(w);
        await hook(w, { hook_event_name: 'PostToolUse', session_id: 's1', cwd: w.lanes[P]!.repoRoot, tool_name: 'Bash', tool_input: {} });
        await w.own.runs.answered();
      }, { card: { p: 'Anna' } }],
      ['one yes builds it, with no stop needed', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'R1: someone new asks while a yes is being decided: the yes covers only who the card named, and nothing builds',
    projects: [{ name: P }],
    noRestart: 'an answer being decided is this Avec’s own memory',
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      // Cy's words reached the chat after the card: no turn has had them yet, so the yes waits for that turn to end.
      ['yes, and Cy’s words reach the chat while it is read', async (w) => { yes(P)(w); say(P, 's1', cy)(w); await w.own.runs.answered(); }, { card: { p: '-' }, mark: { p: 'Anna, Cy (wrote) (yes waits)' }, built: 0 }],
      ['the turn that takes Cy’s words runs and ends: the yes covered only Anna, so a card names both', async (w) => { await prompt(P, 's1')(w); await stop(P, 's1')(w); }, { card: { p: 'Anna, Cy' }, mark: { p: 'Anna, Cy (wrote)' }, built: 0 }],
      ['a yes to the card that names both builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'R2: Anna asks again as the yes to her card is read: the yes waits for that turn, whose edit asks again',
    projects: [{ name: P }],
    noRestart: 'an answer being decided is this Avec’s own memory',
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      // No yes is taken while a request handed to a chat has not been through a turn.
      ['yes, and Anna’s new words reach the chat while it is read', async (w) => { await sleep(5); yes(P)(w); say(P, 's1', anna)(w); await w.own.runs.answered(); }, { card: { p: '-' }, mark: { p: 'Anna (wrote) (yes waits)' }, built: 0 }],
      ['her words start a turn', prompt(P, 's1'), { built: 0 }],
      ['it edits: the yes no longer covers it, and a new card asks', edit(P, P, 's1'), { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' }, built: 0 }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'R3: a held chat writes after the yes and keeps on past ten minutes: the clearing never lapses into a build',
    projects: [{ name: P }],
    noRestart: 'what is kept between a yes and its build is this Avec’s own memory',
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['yes builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
      ['the chat writes again with no new prompt: its requests are back at once', async (w) => { write(P)(w); await tool(P, 's1', 'Bash')(w); }, { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['ten minutes on', async (w) => { w.own.runs.clearedByYesMs = 1; await sleep(5); }, {}],
      ['the owner’s capture still waits: held again, as written', async (w) => { await ownerCapture(P)(w); w.own.runs.clearedByYesMs = 600_000; }, { refused: true, card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
    ],
  },
  {
    name: 'L2: the held chat writes after the yes, before a new turn: the mark is back and asks again',
    projects: [{ name: P }],
    noRestart: 'what is kept between a yes and its build is this Avec’s own memory',
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['yes builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
      ['the chat writes again with no new prompt: its requests are back at once', async (w) => { write(P)(w); await tool(P, 's1', 'Bash')(w); }, { card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits: held again, as written', ownerCapture(P), { refused: true, card: { p: 'Anna' }, mark: { p: 'Anna (wrote)' } }],
    ],
  },
  {
    name: 'K2: a mark found only beside the older Avec’s key is restored as it was, the write with it',
    projects: [{ name: P }],
    noRestart: 'restarts in its own step',
    steps: [
      ...asks(P),
      ['it stops: the card', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['the mark itself is lost, and Avec restarts', async (w) => { const lane = w.own.store.state.lanes[w.lanes[P]!.id]!; w.own.store.deleteMeta(`mark:${w.own.lanes.repoOf(lane)}`); await w.restart(); }, { mark: { p: 'Anna (wrote)' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true, card: { p: 'Anna' } }],
      ['yes builds it', yes(P), { card: { p: '-' }, mark: { p: '-' }, built: 1 }],
    ],
  },
];

for (const row of rows) {
  for (const restarts of row.noRestart ? [false] : [false, true]) {
    test(`${row.name}${restarts ? ' (restarted after every step)' : ''}`, async () => {
      let made: World | undefined;
      const now = { card: {} as Record<string, string>, mark: {} as Record<string, string>, built: 0 };
      try {
        const w: World = await world(row.projects, (m) => { made = m; });
        for (const [what, step, expect] of row.steps) {
          w.refused = undefined;
          await step(w);
          await w.own.runs.answered();
          await sleep(150);
          await w.own.runs.answered();
          if (restarts) await w.restart();
          Object.assign(now.card, expect.card);
          Object.assign(now.mark, expect.mark);
          if (expect.built !== undefined) now.built = restarts ? expect.builtAfterRestart ?? expect.built : expect.built;
          const projects = Object.keys(w.lanes);
          if (process.env.CHAIN_TRACE) console.log(`${what} | card ${projects.map((p) => card(w, p)).join(' / ')} | mark ${projects.map((p) => stored(w, p)).join(' / ')} | built ${w.built} | refused ${w.refused}`);
          if (process.env.CHAIN_LOOSE) continue;
          for (const name of projects) {
            assert.equal(card(w, name), now.card[name] ?? '-', `${what}: the card on ${name}`);
            if (!process.env.CHAIN_NO_MARK) assert.equal(stored(w, name), now.mark[name] ?? '-', `${what}: the mark kept for ${name}`);
          }
          assert.equal(w.built, now.built, `${what}: project code ran so far`);
          if (w.refused !== undefined || expect.refused !== undefined) assert.equal(w.refused, expect.refused, `${what}: refused`);
        }
      } finally { await made?.own?.close(); }
    });
  }
}

// A take is built in a worktree of its own: its card names everyone, and is not said no to.
test('a take: its card names everyone whose words are in it, and waits for a yes', async () => {
  const home = temp('take');
  const root = repo('take');
  const store = new Store(home);
  const lanes = new Lanes(store);
  const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
  const lane = lanes.register(root, 'p_me');
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  const runs = new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  try {
  // Cy's words marked the project and made its newest version; Anna asked for the takes.
  runs.hold(lane.id, { id: 'p_cy', name: 'Cy' });
  writeFileSync(join(root, 'A.swift'), 'let a = 7\n');
  lanes.syncVersion(lane);
  store.append(anna, { type: 'iteration.asked', iteration: { id: 'it_000001', laneId: lane.id, anchor: { screenId: 'Home' }, prompt: 'bolder', count: 2 } });
  store.append({ kind: 'system' }, { type: 'iteration.planned', iterationId: 'it_000001', fromVersionId: 'v_0', takes: [{ id: 'tk_000001', letter: 'A', direction: 'a' }] });
  store.append({ kind: 'system' }, { type: 'take.updated', iterationId: 'it_000001', takeId: 'tk_000001', status: 'capturing', versionId: 'v_take01' });
  let built = 0;
  assert.equal(runs.holdTake(lane, store.state.iterations.it_000001!.takes[0]!, async () => void built++), true);
  const takeCard = store.state.runs!.tk_000001!;
  assert.deepEqual([takeCard.by.name, ...(takeCard.others ?? []).map((o) => o.name)].sort(), ['Anna', 'Cy']);
  store.append(me, { type: 'run.declined', laneId: 'tk_000001', versionId: 'v_take01' });
  await runs.answered();
  assert.equal(store.state.runs!.tk_000001!.declinedAt, undefined, 'a take is left unpicked, never said no to');
  store.append(me, { type: 'run.allowed', laneId: 'tk_000001', versionId: 'v_take01' });
  await runs.answered();
  await sleep(5);
  assert.equal(built, 1);
  } finally { runs.close(); store.close?.(); }
});
