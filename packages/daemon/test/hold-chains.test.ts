// Every chain the reviews of the hold found, as one table: each a list of steps through the real daemon (its hooks,
// its HTTP gate, its log). After every step, for every project: the card the canvas shows, the hold as stored, and how
// many times project code ran (a capture, a build for the agent, a preview start, a live screen); and for the steps that
// try to run a project, whether the gate refused. A step that names nothing says it all stayed as it was. Each chain
// runs twice: as it is, and with Avec restarted after every step, which must change nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runDeclined, type Actor, type Lane, type LogEntry, type Op } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';
import { Lanes } from '../src/lanes.ts';
import { Runs } from '../src/runs.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-chain-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sh = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8' }).trim();
/** A simulator for the n-th project, never booted: what lets a build after a yes be seen. */
const fakeSim = (n: number) => `00000000-0000-0000-0000-${String(n + 1).padStart(12, '0')}`;
const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
const cy = { kind: 'person', id: 'p_cy', name: 'Cy' } as const;

function repo(name: string): string {
  const r = temp(name);
  sh(r, 'git', 'init', '-q', '-b', 'main'); sh(r, 'git', 'config', 'user.email', 't@l'); sh(r, 'git', 'config', 'user.name', 'T');
  writeFileSync(join(r, 'A.swift'), 'let a = 1\n');
  writeFileSync(join(r, '.gitignore'), 'Generated/\n');
  sh(r, 'git', 'add', '-A'); sh(r, 'git', 'commit', '-q', '-m', 'First');
  return r;
}

type Daemon = Awaited<ReturnType<typeof startDaemon>>;
/** One chain's world: a home, projects by name, and the daemon running on them. */
interface World {
  home: string;
  own: Daemon;
  at: string;
  lanes: Record<string, Lane>;
  built: number;
  /** Whether the step tried to run a project, and if so whether the hold refused it. */
  refused?: boolean;
  restart(): Promise<void>;
}

const REFUSED = /asked for by|waits for your yes|said no|still working|first build waits|new to Avec/;

async function world(projects: { name: string; device?: boolean; inside?: string; outside?: string; differs?: boolean }[]): Promise<World> {
  const home = temp('home');
  const w = { home, lanes: {} as Record<string, Lane>, built: 0 } as World;
  const boot = async () => {
    w.own = await startDaemon({ port: 0, home, tidyStills: false });
    w.at = `http://127.0.0.1:${w.own.port}`;
    // Project code running, as this test sees it: a capture starting (the steps that build, start or show it count
    // themselves when the gate let them through).
    const store = w.own.store;
    const append = store.append.bind(store);
    store.append = ((actor: Actor, op: Op, at?: number): LogEntry => {
      if (op.type === 'capture.updated' && op.phase === 'updating') w.built++;
      return append(actor, op, at);
    }) as typeof store.append;
  };
  await boot();
  w.restart = async () => { await sleep(80); await w.own.close(); await boot(); await sleep(30); };
  const owner = { 'content-type': 'application/json', 'x-avec-owner': w.own.ownerKey };
  for (const [n, p] of projects.entries()) {
    let cwd: string;
    if (p.inside || p.outside) {
      const base = w.lanes[(p.inside ?? p.outside)!]!.repoRoot;
      cwd = p.inside ? join(base, '.claude', 'worktrees', p.name) : join(temp('wt'), p.name);
      sh(base, 'git', 'worktree', 'add', '-q', '-b', p.name, cwd);
      if (p.differs) writeFileSync(join(cwd, 'package.json'), '{"scripts":{"build":"make"}}\n');
    } else cwd = repo(p.name);
    const lane = (await (await fetch(`${w.at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd }) })).json()) as Lane;
    w.lanes[p.name] = lane;
    const card = w.own.store.state.runs?.[lane.id];
    if (!p.differs && card && card.allowedAt === undefined) w.own.store.append(w.own.me, { type: 'run.allowed', laneId: lane.id, versionId: card.versionId });
    // A simulator chosen for it: what lets a build after a yes be seen (the capture fails at once: no screen map).
    if (p.device !== false && !p.differs) await fetch(`${w.at}/capture`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd, device: fakeSim(n) }) });
  }
  await sleep(100);
  w.built = 0;
  return w;
}

// The steps.
type Step = (w: World) => Promise<void> | void;
const agentHeaders = (w: World) => ({ 'content-type': 'application/json', 'x-avec-agent': w.own.agentKey });
const ownerHeaders = (w: World) => ({ 'content-type': 'application/json', 'x-avec-owner': w.own.ownerKey });
const hook = (w: World, body: Record<string, unknown>) => fetch(`${w.at}/hooks`, { method: 'POST', headers: agentHeaders(w), body: JSON.stringify({ permission_mode: 'default', ...body }) });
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
  writeFileSync(path, text);
  await hook(w, { hook_event_name: 'PostToolUse', session_id: sid, cwd: w.lanes[from]!.repoRoot, tool_name: 'Edit', tool_input: { file_path: path } });
};
/** A write no hook reports: a shell command, or a hand edit. */
const write = (project: string, file = 'A.swift'): Step => (w) => { writeFileSync(join(w.lanes[project]!.repoRoot, file), `let b = ${++ids}\n`); };
const git = (project: string, ...args: string[]): Step => (w) => { sh(w.lanes[project]!.repoRoot, 'git', ...args); };
/** The periodic refresh making a version of what changed (refresh.ts). */
const refresh = (project: string): Step => (w) => { w.own.lanes.syncVersion(w.own.store.state.lanes[w.lanes[project]!.id]!); };
const answer = (project: string, type: 'run.allowed' | 'run.declined', version?: (w: World) => string): Step => (w) => {
  const laneId = w.lanes[project]!.id;
  w.own.store.append(w.own.me, { type, laneId, versionId: version?.(w) ?? w.own.store.state.runs![laneId]!.versionId });
};
const yes = (project: string) => answer(project, 'run.allowed');
const no = (project: string) => answer(project, 'run.declined');
const ownerCapture = (project: string): Step => async (w) => {
  const r = (await (await fetch(`${w.at}/capture`, { method: 'POST', headers: ownerHeaders(w), body: JSON.stringify({ cwd: w.lanes[project]!.repoRoot }) })).json()) as { error?: string };
  w.refused = REFUSED.test(r.error ?? '');
};
const ownerPreview = (project: string): Step => async (w) => {
  const r = await fetch(`${w.at}/projects/${w.lanes[project]!.id}/web/start`, { method: 'POST', headers: ownerHeaders(w), body: '{}' });
  const body = (await r.json()) as { error?: string };
  assert.notEqual(r.status, 400, `the preview start answers: ${body.error}`);
  w.refused = REFUSED.test(body.error ?? '');
  if (!w.refused) w.built++;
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
  // Refused by the hold, or (after a restart, before the chat's next hook) as a chat this Avec does not know there yet.
  w.refused = res.status === 403 || REFUSED.test(r.errors ?? r.error ?? '');
  if (!w.refused) w.built++;
};
/** A shell command from the chat, working in `from`, writes into `project` and names its folder. */
const shell = (from: string, project: string, sid: string): Step => async (w) => {
  const path = join(w.lanes[project]!.repoRoot, 'A.swift');
  writeFileSync(path, `let c = ${++ids}\n`);
  await hook(w, { hook_event_name: 'PostToolUse', session_id: sid, cwd: w.lanes[from]!.repoRoot, tool_name: 'Bash', tool_input: { command: `echo 'let c = 1' > ${path}` } });
};
/** Any hook from the chat with its folder in `project` (it changed directory there). */
const hookIn = (project: string, sid: string): Step => async (w) => { await hook(w, { hook_event_name: 'PreToolUse', session_id: sid, cwd: w.lanes[project]!.repoRoot, tool_name: 'Bash', tool_input: { command: 'ls' } }); };
/** The owner's own chat, never handed anyone's words, makes a change: a turn, an edit, its end. */
const own = (project: string, sid = 's_own'): Step => async (w) => { await prompt(project, sid)(w); await edit(project, project, sid)(w); await stop(project, sid)(w); };
/** The owner says yes to the first build alone. */
const firstOnly = (project: string): Step => (w) => {
  const laneId = w.lanes[project]!.id;
  w.own.store.append(w.own.me, { type: 'run.allowed', laneId, versionId: w.own.store.state.runs![laneId]!.versionId, firstBuild: true });
};

/** The sweeper ends every turn that never said it stopped. */
const sweep: Step = (w) => { w.own.lanes.endStaleTurns(0, Date.now() + 1); };
/** Another Mac's log says this Mac's chat ended its turn, copied down from the room. */
const forwardedEnd = (project: string, sid: string): Step => (w) => {
  w.own.store.copyDown({ seq: w.own.store.roomHead + 1, at: Date.now(), actor: { kind: 'agent', agent: 'claude', laneId: w.lanes[project]!.id, sessionId: sid }, op: { type: 'turn.ended', laneId: w.lanes[project]!.id, sessionId: sid, summary: '' } });
};

/** The card on the canvas for a project, as words. */
function card(w: World, project: string): string {
  const state = w.own.store.state;
  const run = state.runs?.[w.lanes[project]!.id];
  if (!run) return '-';
  const names = [run.by, ...(run.others ?? [])].map((p) => p.name).join(', ');
  const mine = `${run.mine ? ' + mine' : ''}${run.firstBuild ? ' + first build' : ''}`;
  if (runDeclined(run)) return `no: ${names}${mine}`;
  if (run.allowedAt !== undefined) {
    const turn = state.turns[run.queuedTurn ?? ''];
    return turn && turn.endedAt === undefined && state.running[turn.sessionId] === turn.id ? 'building when Claude finishes' : '-';
  }
  if (run.by.id === 'new-checkout') return 'first build';
  return `${names}${mine}`;
}

/** The hold as stored for a project, as words. */
function held(w: World, project: string): string {
  const kept = JSON.parse(w.own.store.meta(`hold:${w.lanes[project]!.id}`) ?? 'null') as { held?: { people: { name: string }[]; mine?: true; answer: string } } | null;
  const h = kept?.held;
  return h ? `${h.answer === 'no' ? 'no: ' : ''}${h.people.map((p) => p.name).join(', ')}${h.mine ? ' + mine' : ''}` : '-';
}

type Expect = { card?: Record<string, string>; held?: Record<string, string>; built?: number; refused?: boolean };
type Row = { name: string; projects: Parameters<typeof world>[0]; steps: [string, Step, Expect][] };
const P = 'p', Q = 'q', W = 'w';

/** Anna's words reach chat s1 in `project`, and its turn there edits and ends: a version for her. */
const annasChange = (project: string, sid = 's1', who: { kind: 'person'; id: string; name: string } = anna): [string, Step, Expect][] => [
  [`${who.name}’s words reach ${sid}`, say(project, sid, who), {}],
  [`${sid}’s turn`, prompt(project, sid), {}],
  [`${sid} edits`, edit(project, project, sid), {}],
];

const rows: Row[] = [
  {
    name: 'no preview and no simulator: a held change asks and waits all the same',
    projects: [{ name: P, device: false }],
    steps: [
      ...annasChange(P),
      ['it stops: a version for Anna', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes: nothing runs it here, no preview and no simulator', yes(P), { card: { p: '-' }, held: { p: '-' } }],
      ['the owner’s capture is let through (and finds nothing to run it in)', ownerCapture(P), { refused: false }],
    ],
  },
  {
    name: 'two people in one chat: the card names both, one yes builds',
    projects: [{ name: P }],
    steps: [
      ['Anna and Cy ask', say(P, 's1', anna, cy), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['the version', stop(P, 's1'), { card: { p: 'Anna, Cy' }, held: { p: 'Anna, Cy' } }],
      ['yes', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'two people in two chats: the second chat’s version holds both, and its card names both',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P, 's1'),
      ['Anna’s version', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ...annasChange(P, 's2', cy),
      ['Cy’s version: Anna’s change is in it too', stop(P, 's2'), { card: { p: 'Anna, Cy' }, held: { p: 'Anna, Cy' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['one yes builds both', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a held version waits and the owner’s other chat makes the next one: still held, with the owner’s edits named',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['Anna’s version', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['the owner’s own chat makes the next version', own(P), { card: { p: 'Anna + mine' }, held: { p: 'Anna + mine' } }],
      ['a yes naming Anna’s version is out of date', answer(P, 'run.allowed', (w) => w.own.store.state.laneVersions[w.lanes[P]!.id]!.at(-2)!), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['the chat’s build waits', agentBuild(P, 's_own'), { refused: true }],
      ['yes to the newest version builds it all', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
      ['and the owner’s next change builds as usual', own(P), { built: 2 }],
    ],
  },
  {
    name: 'a no stays a no when the owner’s other chat makes the next version',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['Anna’s version', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['no', no(P), { card: { p: 'no: Anna' }, held: { p: 'no: Anna' } }],
      ['the owner’s own chat makes the next version', own(P), { card: { p: 'no: Anna + mine' }, held: { p: 'no: Anna + mine' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['the owner’s preview start waits', ownerPreview(P), { refused: true }],
      ['build it after all', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a worktree inside the project: a held chat there reaches it, and its next version is held',
    projects: [{ name: P }, { name: W, inside: P }],
    steps: [
      ['Anna asks in the project', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['a write in the worktree no hook reports', write(W), {}],
      ['the turn ends: the project around it, whose folder holds the write, is versioned and held', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['the refresh makes it a version', refresh(W), { card: { w: 'Anna' }, held: { w: 'Anna' } }],
      ['the owner’s capture of the worktree waits', ownerCapture(W), { refused: true }],
      ['yes on the worktree', yes(W), { card: { w: '-' }, held: { w: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a worktree outside the project, written by shell: seen there once the chat works there',
    projects: [{ name: P }, { name: W, outside: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['a shell write in the outside worktree', write(W), {}],
      ['the turn ends', stop(P, 's1'), {}],
      ['the chat works in the worktree', prompt(W, 's1'), {}],
      ['its build there waits', agentBuild(W, 's1'), { refused: true }],
      ['the owner’s capture there waits', ownerCapture(W), { refused: true }],
      ['its turn there ends: the shell write is in its version', stop(W, 's1'), { card: { w: 'Anna' }, held: { w: 'Anna' } }],
    ],
  },
  {
    name: 'a carried source into a second project, with the periodic refresh in between',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), {}],
      ['the turn in P', prompt(P, 's1'), {}],
      ['it edits Q with its edit tool', edit(P, Q, 's1'), {}],
      ['the turn ends; P is unchanged', stop(P, 's1'), {}],
      ['the refresh versions Q with no session', refresh(Q), { card: { q: 'Anna' }, held: { q: 'Anna' } }],
      ['the owner’s capture of Q waits', ownerCapture(Q), { refused: true }],
      ['yes on Q', yes(Q), { card: { q: '-' }, held: { q: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a carried source into a second project with no refresh in between',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), {}],
      ['the turn in P', prompt(P, 's1'), {}],
      ['the chat is known in Q too', prompt(Q, 's1'), {}],
      ['a shell write in Q', write(Q), {}],
      ['its build in Q waits, and the write is a version for Anna', agentBuild(Q, 's1'), { refused: true, card: { q: 'Anna' }, held: { q: 'Anna' } }],
      ['the turn ends', stop(Q, 's1'), {}],
      ['yes on Q', yes(Q), { card: { q: '-' }, held: { q: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a shell write into a second project, the command naming its folder, then the periodic refresh: held',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), {}],
      ['the turn in P', prompt(P, 's1'), {}],
      ['a shell command writes into Q', shell(P, Q, 's1'), {}],
      ['the turn ends; P is unchanged', stop(P, 's1'), {}],
      ['the refresh versions Q', refresh(Q), { card: { q: 'Anna' }, held: { q: 'Anna' } }],
      ['the owner’s capture of Q waits', ownerCapture(Q), { refused: true }],
      ['yes on Q', yes(Q), { card: { q: '-' }, held: { q: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a chat whose hooks come from a second project’s folder is seen there: a write by hand-off, then the refresh, is held',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), {}],
      ['the turn in P', prompt(P, 's1'), {}],
      ['a hook from Q’s folder', hookIn(Q, 's1'), {}],
      ['a write in Q no hook reports', write(Q), {}],
      ['the refresh versions Q', refresh(Q), { card: { q: 'Anna' }, held: { q: 'Anna' } }],
      ['the owner’s live simulator of Q waits', liveOpen(Q), { refused: true }],
    ],
  },
  {
    name: 'a shell write lands in a second project before Avec can know: once the chat shows itself there, that version is held',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), {}],
      ['the turn in P', prompt(P, 's1'), {}],
      ['a write in Q no hook reports', write(Q), {}],
      ['the refresh versions Q: nobody is known there yet', refresh(Q), { built: 1 }],
      ['the chat shows itself in Q: the version is hers', hookIn(Q, 's1'), { card: { q: 'Anna' }, held: { q: 'Anna' } }],
      ['its build in Q waits', agentBuild(Q, 's1'), { refused: true }],
    ],
  },
  {
    name: 'a first-build card that also holds a change: two questions, the first build answered on its own while the no stands',
    projects: [{ name: P }, { name: W, outside: P, differs: true }],
    steps: [
      ['the worktree’s first build asks', ownerCapture(W), { card: { w: 'first build' }, refused: true }],
      ['Anna asks in it', say(W, 's1', anna), {}],
      ['the turn', prompt(W, 's1'), {}],
      ['an edit', edit(W, W, 's1'), {}],
      ['the version: one card, two questions', stop(W, 's1'), { card: { w: 'Anna + first build' }, held: { w: 'Anna' } }],
      ['no to the change', no(W), { card: { w: 'no: Anna + first build' }, held: { w: 'no: Anna' } }],
      ['the first build still waits', ownerCapture(W), { refused: true }],
      ['yes to the first build alone', firstOnly(W), { card: { w: 'no: Anna' } }],
      ['nothing builds: the change is still said no to', ownerCapture(W), { refused: true }],
      ['build it after all (nothing runs it by itself: no simulator, no preview)', yes(W), { card: { w: '-' }, held: { w: '-' } }],
      ['the owner’s capture is let through (and finds nothing to run it in)', ownerCapture(W), { refused: false }],
    ],
  },
  {
    name: 'a superseded card: a yes to the older version is refused and the newer card shows',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['version one', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['turn two', prompt(P, 's1'), {}],
      ['another edit', edit(P, P, 's1'), {}],
      ['version two', stop(P, 's1'), {}],
      ['a yes naming version one', answer(P, 'run.allowed', (w) => w.own.store.state.laneVersions[w.lanes[P]!.id]!.at(-2)!), {}],
    ],
  },
  {
    name: 'yes, then a later change by the same chat asks again',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['the version', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['yes', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
      ['the same chat works again', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['its version asks again', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
    ],
  },
  {
    name: 'no, then build it after all',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['the version', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['no', no(P), { card: { p: 'no: Anna' }, held: { p: 'no: Anna' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['build it after all', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'no, then a new change by the same chat: the no stands on it',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['the version', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['no', no(P), { card: { p: 'no: Anna' }, held: { p: 'no: Anna' } }],
      ['the chat works again', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['the new version: still no', stop(P, 's1'), {}],
      ['build it after all', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'yes to change one, no to change two, then the owner’s own preview start, capture, build and live simulator all wait',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['change one', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['yes', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
      ['the chat works again', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['change two', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['no', no(P), { card: { p: 'no: Anna' }, held: { p: 'no: Anna' } }],
      ['the owner’s preview start waits', ownerPreview(P), { refused: true }],
      ['and again', ownerPreview(P), { refused: true }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['the chat’s build waits', agentBuild(P, 's1'), { refused: true }],
      ['the live simulator waits', liveOpen(P), { refused: true }],
    ],
  },
  {
    name: 'a yes mid-turn, before the turn’s first edit: nothing builds until it ends, and its change asks again',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['version one', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes to version one', yes(P), { card: { p: 'building when Claude finishes' }, held: { p: '-' } }],
      ['turn two edits', edit(P, P, 's1'), {}],
      ['turn two ends: its version asks', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
    ],
  },
  {
    name: 'a yes mid-turn, after the turn’s first edit: the same',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['version one', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['turn two starts', prompt(P, 's1'), {}],
      ['turn two edits', edit(P, P, 's1'), {}],
      ['yes to version one', yes(P), { card: { p: 'building when Claude finishes' }, held: { p: '-' } }],
      ['turn two ends: its version asks', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
    ],
  },
  {
    name: 'a yes mid-turn to a turn that changes nothing: built when it ends',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['version one', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { card: { p: 'building when Claude finishes' }, held: { p: '-' } }],
      ['turn two ends with no change', stop(P, 's1'), { card: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'the sweeper ends a turn after a yes mid-turn: what it changed asks, and so does what the agent wrote after',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['version one', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { card: { p: 'building when Claude finishes' }, held: { p: '-' } }],
      ['turn two edits', edit(P, P, 's1'), {}],
      ['the sweeper ends it', sweep, { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['the agent keeps going: a write after the version', write(P), {}],
      ['yes to that card: the newer working copy asks first', yes(P), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes to the newest version', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a yes builds the version it named: a write after it is made a version first, held, with its own card',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['the version', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['a shell write after it, no hook', write(P), {}],
      ['yes to the version: nothing builds, the newer one asks', yes(P), {}],
      ['yes to the newer one', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'another Mac forwarding the end of this Mac’s turn ends nothing',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['version one', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { card: { p: 'building when Claude finishes' }, held: { p: '-' } }],
      ['another Mac says it ended', forwardedEnd(P, 's1'), {}],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'an ignored file: a held turn that edits only what git ignores still asks',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['it edits an ignored file', edit(P, P, 's1', 'Generated/x.js'), {}],
      ['it stops: no version, the newest is marked hers', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes', yes(P), { card: { p: '-' }, held: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a stash: a held turn that hides its edit still asks',
    projects: [{ name: P }],
    steps: [
      ...annasChange(P),
      ['it stashes it', git(P, 'stash', '-q'), {}],
      ['it stops', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'a branch switch: a held turn that commits elsewhere and switches back still asks',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['a branch', git(P, 'checkout', '-q', '-b', 'pink'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['committed', git(P, 'commit', '-q', '-am', 'Pink'), {}],
      ['back to main', git(P, 'checkout', '-q', 'main'), {}],
      ['it stops', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'a nested worktree’s card: answered on its own, the project around it keeps its own',
    projects: [{ name: P }, { name: W, inside: P }],
    steps: [
      ['Anna asks in the project', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit in the project', edit(P, P, 's1'), {}],
      ['a write in the worktree', write(W), {}],
      ['the turn ends', stop(P, 's1'), { card: { p: 'Anna' }, held: { p: 'Anna' } }],
      ['the worktree’s version', refresh(W), { card: { w: 'Anna' }, held: { w: 'Anna' } }],
      ['yes on the worktree', yes(W), { card: { w: '-' }, held: { w: '-' }, built: 1 }],
      ['the project still waits', ownerCapture(P), { refused: true }],
    ],
  },
];

for (const row of rows) {
  for (const restarts of [false, true]) {
    test(`${row.name}${restarts ? ' (restarted after every step)' : ''}`, async () => {
      const w = await world(row.projects);
      const now = { card: Object.fromEntries(row.projects.map((p) => [p.name, '-'])), held: Object.fromEntries(row.projects.map((p) => [p.name, '-'])), built: 0 };
      try {
        for (const [what, step, expect] of row.steps) {
          w.refused = undefined;
          await step(w);
          await sleep(150);
          if (restarts) await w.restart();
          Object.assign(now.card, expect.card);
          Object.assign(now.held, expect.held);
          if (expect.built !== undefined) now.built = expect.built;
          if (process.env.CHAIN_TRACE) console.log(`${what} | card ${row.projects.map((p) => card(w, p.name)).join(' / ')} | held ${row.projects.map((p) => held(w, p.name)).join(' / ')} | built ${w.built} | refused ${w.refused}`);
          for (const { name } of row.projects) {
            assert.equal(card(w, name), now.card[name], `${what}: the card on ${name}`);
            if (!process.env.CHAIN_NO_HELD) assert.equal(held(w, name), now.held[name], `${what}: the hold kept for ${name}`);
          }
          assert.equal(w.built, now.built, `${what}: project code ran so far`);
          if (w.refused !== undefined || expect.refused !== undefined) assert.equal(w.refused, expect.refused, `${what}: refused`);
        }
      } finally { await w.own.close(); }
    });
  }
}

// A take is built in a worktree of its own, never through the project's gate: its card names everyone, and is not said no to.
test('a take: its card names everyone whose words are in it, and waits for a yes', async () => {
  const home = temp('take');
  const root = repo('take');
  const store = new Store(home);
  const lanes = new Lanes(store);
  const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
  const lane = lanes.register(root, 'p_me');
  store.append(me, { type: 'run.allowed', laneId: lane.id, versionId: store.state.runs![lane.id]!.versionId });
  const runs = new Runs(store, lanes, { stopPreview: () => false, run: () => undefined });
  // Cy's words made the project's newest version, not yet answered; Anna asked for the takes.
  runs.hold(lane.id, { id: 'p_cy', name: 'Cy' }, 's_cy');
  writeFileSync(join(root, 'A.swift'), 'let a = 7\n');
  lanes.syncVersion(lane);
  store.append(anna, { type: 'iteration.asked', iteration: { id: 'it_000001', laneId: lane.id, anchor: { screenId: 'Home' }, prompt: 'bolder', count: 2 } });
  store.append({ kind: 'system' }, { type: 'iteration.planned', iterationId: 'it_000001', fromVersionId: 'v_0', takes: [{ id: 'tk_000001', letter: 'A', direction: 'a' }] });
  store.append({ kind: 'system' }, { type: 'take.updated', iterationId: 'it_000001', takeId: 'tk_000001', status: 'capturing', versionId: 'v_take01' });
  let built = 0;
  assert.equal(runs.holdTake(lane, store.state.iterations.it_000001!.takes[0]!, async () => void built++), true);
  const takeCard = store.state.runs!.tk_000001!;
  assert.deepEqual([takeCard.by.name, ...(takeCard.others ?? []).map((o) => o.name)], ['Anna', 'Cy']);
  store.append(me, { type: 'run.declined', laneId: 'tk_000001', versionId: 'v_take01' });
  assert.equal(store.state.runs!.tk_000001!.declinedAt, undefined, 'a take is left unpicked, never said no to');
  store.append(me, { type: 'run.allowed', laneId: 'tk_000001', versionId: 'v_take01' });
  await sleep(5);
  assert.equal(built, 1);
  store.close?.();
});
