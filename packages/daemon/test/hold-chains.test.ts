// Every chain the reviews of the hold found, as one table: each a list of steps through the real daemon (its hooks,
// its HTTP gate, its log), and after every step the card the canvas shows, whether a build ran, and for the steps that
// try to run the project, whether the gate refused. Each chain runs twice: as it is, and with Avec restarted after every
// step, which must change nothing.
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
const FAKE_SIM = '00000000-0000-0000-0000-000000000001';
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
  /** Whether the last step that tried to run a project was refused by the hold. */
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
    // A build, as this test sees one: a capture of a project starting.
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
  for (const p of projects) {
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
    if (p.device !== false && !p.differs) await fetch(`${w.at}/capture`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd, device: FAKE_SIM }) });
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
};
const agentBuild = (project: string, sid: string): Step => async (w) => {
  const res = await fetch(`${w.at}/tools/build`, { method: 'POST', headers: agentHeaders(w), body: JSON.stringify({ cwd: w.lanes[project]!.repoRoot, session: sid }) });
  const r = (await res.json()) as { errors?: string; error?: string };
  // Refused by the hold, or (after a restart, before the chat's next hook) as a chat this Avec does not know there yet.
  w.refused = res.status === 403 || REFUSED.test(r.errors ?? r.error ?? '');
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
  if (runDeclined(run)) return `no: ${names}`;
  if (run.allowedAt !== undefined) {
    const turn = state.turns[run.queuedTurn ?? ''];
    return turn && turn.endedAt === undefined && state.running[turn.sessionId] === turn.id ? 'building when Claude finishes' : '-';
  }
  if (run.by.id === 'new-checkout') return 'first build';
  return `${names}${run.firstBuild ? ' + first build' : ''}`;
}

type Expect = { card?: Record<string, string>; built?: number; refused?: boolean };
type Row = { name: string; projects: Parameters<typeof world>[0]; steps: [string, Step, Expect][] };
const P = 'p', Q = 'q', W = 'w';

const rows: Row[] = [
  {
    name: 'no preview and no simulator: a held change asks and waits all the same',
    projects: [{ name: P, device: false }],
    steps: [
      ['Anna’s words reach the chat', say(P, 's1', anna), { card: { p: '-' }, built: 0 }],
      ['its turn starts', prompt(P, 's1'), { card: { p: '-' } }],
      ['it edits', edit(P, P, 's1'), {}],
      ['it stops: a version for Anna', stop(P, 's1'), { card: { p: 'Anna' }, built: 0 }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes', yes(P), { card: { p: '-' } }],
      ['the owner’s capture runs', ownerCapture(P), { refused: false }],
    ],
  },
  {
    name: 'two people on one project: the card names both, one yes builds',
    projects: [{ name: P }],
    steps: [
      ['Anna and Cy ask', say(P, 's1', anna, cy), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['the version', stop(P, 's1'), { card: { p: 'Anna, Cy' }, built: 0 }],
      ['yes', yes(P), { card: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a worktree inside the project: a held chat there reaches it, and its next version is held',
    projects: [{ name: P }, { name: W, inside: P }],
    steps: [
      ['Anna asks in the project', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['a write in the worktree no hook reports', write(W), {}],
      ['the turn ends', stop(P, 's1'), {}],
      ['the refresh makes it a version', refresh(W), { card: { w: 'Anna' }, built: 0 }],
      ['the owner’s capture of the worktree waits', ownerCapture(W), { refused: true }],
      ['yes on the worktree', yes(W), { card: { w: '-' }, built: 1 }],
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
      ['its turn there ends, having changed nothing itself', stop(W, 's1'), { built: 0 }],
      ['the refresh versions the shell write: hers', refresh(W), { card: { w: 'Anna' }, built: 0 }],
    ],
  },
  {
    name: 'a carried source into a second project, with the periodic refresh in between',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), {}],
      ['the turn in P', prompt(P, 's1'), {}],
      ['it edits Q with its edit tool', edit(P, Q, 's1'), {}],
      ['the turn ends; P is unchanged', stop(P, 's1'), { card: { p: '-' } }],
      ['the refresh versions Q with no session', refresh(Q), { card: { q: 'Anna' }, built: 0 }],
      ['the owner’s capture of Q waits', ownerCapture(Q), { refused: true }],
      ['yes on Q', yes(Q), { card: { q: '-' }, built: 1 }],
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
      ['its build in Q waits', agentBuild(Q, 's1'), { refused: true, built: 0 }],
      ['the turn ends', stop(Q, 's1'), { card: { q: 'Anna' } }],
      ['yes on Q', yes(Q), { card: { q: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a carried source writes by shell; the refresh builds it before Avec can know, then it is held from where the chat works',
    projects: [{ name: P }, { name: Q }],
    steps: [
      ['Anna asks in P', say(P, 's1', anna), {}],
      ['the turn in P', prompt(P, 's1'), {}],
      ['a shell write in Q', write(Q), {}],
      ['the turn ends', stop(P, 's1'), {}],
      ['the refresh versions Q (accepted limit: built)', refresh(Q), { built: 1 }],
      ['the chat now works in Q', prompt(Q, 's1'), { card: { q: 'Anna' } }],
      ['its build in Q waits', agentBuild(Q, 's1'), { refused: true }],
    ],
  },
  {
    name: 'a first-build card that also covers a hold: a no answers the change, never the first build',
    projects: [{ name: P }, { name: W, outside: P, differs: true }],
    steps: [
      ['the worktree’s first build asks', ownerCapture(W), { card: { w: 'first build' }, refused: true }],
      ['Anna asks in it', say(W, 's1', anna), {}],
      ['the turn', prompt(W, 's1'), {}],
      ['an edit', edit(W, W, 's1'), {}],
      ['the version: one card for both', stop(W, 's1'), { card: { w: 'Anna + first build' } }],
      ['no', no(W), { card: { w: 'no: Anna' }, built: 0 }],
      ['the first build still waits', ownerCapture(W), { refused: true }],
      ['build it after all: the first build too', yes(W), { card: { w: '-' } }],
      ['the owner’s capture runs', ownerCapture(W), { refused: false }],
    ],
  },
  {
    name: 'a superseded card: a yes to the older version is refused and the newer card shows',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['turn one', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['version one', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['turn two', prompt(P, 's1'), {}],
      ['another edit', edit(P, P, 's1'), {}],
      ['version two', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['a yes naming version one', answer(P, 'run.allowed', (w) => w.own.store.state.laneVersions[w.lanes[P]!.id]!.at(-2)!), { card: { p: 'Anna' }, built: 0 }],
    ],
  },
  {
    name: 'yes, then a later change by the same chat asks again',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['the version', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['yes', yes(P), { card: { p: '-' }, built: 1 }],
      ['the same chat works again', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['its version asks again', stop(P, 's1'), { card: { p: 'Anna' }, built: 1 }],
    ],
  },
  {
    name: 'no, then yes: built after all',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['the version', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['no', no(P), { card: { p: 'no: Anna' }, built: 0 }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['build it after all', yes(P), { card: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'no, then a new change: its own card',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['the version', stop(P, 's1'), {}],
      ['no', no(P), { card: { p: 'no: Anna' } }],
      ['the chat works again', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['the new version asks', stop(P, 's1'), { card: { p: 'Anna' }, built: 0 }],
      ['yes', yes(P), { card: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'yes to change one, no to change two, then the owner’s own preview start, capture and build all wait',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['change one', stop(P, 's1'), {}],
      ['yes', yes(P), { built: 1 }],
      ['the chat works again', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['change two', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['no', no(P), { card: { p: 'no: Anna' } }],
      ['the owner’s preview start waits', ownerPreview(P), { refused: true }],
      ['and again', ownerPreview(P), { refused: true }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['the chat’s build waits', agentBuild(P, 's1'), { refused: true, built: 1, card: { p: 'no: Anna' } }],
    ],
  },
  {
    name: 'a yes mid-turn, before the turn’s first edit: nothing builds until it ends, and its change asks again',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['turn one', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['version one', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes to version one', yes(P), { card: { p: 'building when Claude finishes' }, built: 0 }],
      ['turn two edits', edit(P, P, 's1'), { built: 0 }],
      ['turn two ends: its version asks', stop(P, 's1'), { card: { p: 'Anna' }, built: 0 }],
    ],
  },
  {
    name: 'a yes mid-turn, after the turn’s first edit: the same',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['turn one', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['version one', stop(P, 's1'), {}],
      ['turn two starts', prompt(P, 's1'), {}],
      ['turn two edits', edit(P, P, 's1'), {}],
      ['yes to version one', yes(P), { card: { p: 'building when Claude finishes' }, built: 0 }],
      ['turn two ends: its version asks', stop(P, 's1'), { card: { p: 'Anna' }, built: 0 }],
    ],
  },
  {
    name: 'a yes mid-turn to a turn that changes nothing: built when it ends',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['turn one', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['version one', stop(P, 's1'), {}],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { card: { p: 'building when Claude finishes' }, built: 0 }],
      ['turn two ends with no change', stop(P, 's1'), { card: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'the sweeper ends a turn after a yes mid-turn: what it changed is a version of its own and asks',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['turn one', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['version one', stop(P, 's1'), {}],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { built: 0 }],
      ['turn two edits', edit(P, P, 's1'), {}],
      ['the sweeper ends it', sweep, { card: { p: 'Anna' }, built: 0 }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
    ],
  },
  {
    name: 'another Mac forwarding the end of this Mac’s turn ends nothing',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['turn one', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['version one', stop(P, 's1'), {}],
      ['turn two starts', prompt(P, 's1'), {}],
      ['yes', yes(P), { card: { p: 'building when Claude finishes' }, built: 0 }],
      ['another Mac says it ended', forwardedEnd(P, 's1'), { card: { p: 'building when Claude finishes' }, built: 0 }],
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
      ['it stops: no version, the newest is marked hers', stop(P, 's1'), { card: { p: 'Anna' }, built: 0 }],
      ['the owner’s capture waits', ownerCapture(P), { refused: true }],
      ['yes', yes(P), { card: { p: '-' }, built: 1 }],
    ],
  },
  {
    name: 'a stash: a held turn that hides its edit still asks',
    projects: [{ name: P }],
    steps: [
      ['Anna asks', say(P, 's1', anna), {}],
      ['the turn', prompt(P, 's1'), {}],
      ['an edit', edit(P, P, 's1'), {}],
      ['it stashes it', git(P, 'stash', '-q'), {}],
      ['it stops', stop(P, 's1'), { card: { p: 'Anna' }, built: 0 }],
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
      ['it stops', stop(P, 's1'), { card: { p: 'Anna' }, built: 0 }],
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
      ['the turn ends', stop(P, 's1'), { card: { p: 'Anna' } }],
      ['the worktree’s version', refresh(W), { card: { w: 'Anna', p: 'Anna' }, built: 0 }],
      ['yes on the worktree', yes(W), { card: { w: '-', p: 'Anna' }, built: 1 }],
      ['the project still waits', ownerCapture(P), { refused: true }],
    ],
  },
];

for (const row of rows) {
  for (const restarts of [false, true]) {
    test(`${row.name}${restarts ? ' (restarted after every step)' : ''}`, async () => {
      const w = await world(row.projects);
      try {
        for (const [what, step, expect] of row.steps) {
          w.refused = undefined;
          await step(w);
          await sleep(150);
          if (restarts) await w.restart();
          for (const [project, text] of Object.entries(expect.card ?? {})) assert.equal(card(w, project), text, `${what}: the card on ${project}`);
          if (expect.built !== undefined) assert.equal(w.built, expect.built, `${what}: builds so far`);
          if (expect.refused !== undefined) assert.equal(w.refused, expect.refused, `${what}: refused`);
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
