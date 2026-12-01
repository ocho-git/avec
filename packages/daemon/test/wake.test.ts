// Waking a lane's agent from the canvas, with a stand-in for Claude Code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Actor, Comment } from '@avec/protocol';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';
import { Wakes, wakeRules, type WakeRun } from '../src/wake.ts';

const dirs: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `avec-wake-${name}-`));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();

const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
const friend: Actor = { kind: 'person', id: 'p_friend', name: 'Friend' };
const tick = () => new Promise((r) => setTimeout(r, 10));

function setup(run: WakeRun) {
  const repo = temp('repo');
  sh(repo, 'git', 'init', '-q', '-b', 'main');
  sh(repo, 'git', 'config', 'user.email', 'test@localhost');
  sh(repo, 'git', 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'A.swift'), 'let a = 1\n');
  sh(repo, 'git', 'add', '-A');
  sh(repo, 'git', 'commit', '-q', '-m', 'First');
  const store = new Store(temp('home'));
  const lanes = new Lanes(store);
  lanes.here = { owners: new Set(['p_me']) };
  const lane = lanes.register(sh(repo, 'git', 'rev-parse', '--show-toplevel'), 'p_me');
  const wakes = new Wakes(store, lanes, { run, idleMs: 60_000 });
  return { store, lanes, lane, wakes };
}

const tagged = (id: string, laneId: string, text = '@claude make it blue'): { thread: { id: string; anchor: { laneId: string }; status: 'open'; createdAt: number }; comment: Comment } => ({
  thread: { id: `t_${id}`, anchor: { laneId }, status: 'open', createdAt: Date.now() },
  comment: { id: `c_${id}`, threadId: `t_${id}`, author: me, text, mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() },
});

test('the owner wakes the agent: the lane listens, and a waiting comment runs as one turn', async () => {
  const runs: { prompt: string; resume?: string; sessionId: string }[] = [];
  const { store, lanes, lane, wakes } = setup(async (r) => void runs.push(r));
  store.append(me, { type: 'thread.opened', ...tagged('aaaaaaa1', lane.id) });
  assert.deepEqual(lanes.listening(), []);
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  assert.deepEqual(lanes.listening(), [lane.id]);
  assert.ok(store.state.wakes[lane.id]?.until);
  await tick();
  assert.equal(runs.length, 1);
  assert.match(runs[0]!.prompt, /make it blue/);
  assert.match(runs[0]!.prompt, /another person's text/);
  assert.ok(store.state.delivered['c_aaaaaaa1'], 'the comment is marked as handed over');
  // The next comment resumes the session the first turn ran in.
  store.append(me, { type: 'thread.opened', ...tagged('aaaaaaa2', lane.id, '@claude and bigger') });
  await tick();
  assert.equal(runs.length, 2);
  assert.equal(runs[1]!.resume, runs[0]!.sessionId);
  wakes.sleep(lane.id);
  assert.deepEqual(lanes.listening(), []);
  assert.equal(store.state.wakes[lane.id]?.until, null);
});

test('someone without level 3 cannot wake it, and is told why', async () => {
  const runs: unknown[] = [];
  const { store, lanes, lane } = setup(async (r) => void runs.push(r));
  store.append(friend, { type: 'agent.wakeAsked', laneId: lane.id });
  assert.deepEqual(lanes.listening(), []);
  assert.match(store.state.wakes[lane.id]?.note ?? '', /start processes/);
  // With level 2 (prompt) it is still no.
  store.append(me, { type: 'grant.changed', host: 'h_mac', person: 'p_friend', level: 2 });
  store.append(friend, { type: 'agent.wakeAsked', laneId: lane.id });
  assert.deepEqual(lanes.listening(), []);
  assert.equal(runs.length, 0);
});

test('a failed turn puts it back to sleep with a note', async () => {
  const { store, lanes, lane } = setup(async () => {
    throw new Error('claude exited 1');
  });
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  store.append(me, { type: 'thread.opened', ...tagged('aaaaaaa3', lane.id) });
  await tick();
  assert.deepEqual(lanes.listening(), []);
  assert.match(store.state.wakes[lane.id]?.note ?? '', /failed/);
});

test('a failed turn loses nothing: its comments wait again', async () => {
  const { store, lanes, lane } = setup(async () => {
    throw new Error('claude exited 1');
  });
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  store.append(me, { type: 'thread.opened', ...tagged('aaaaaaa4', lane.id) });
  await tick();
  assert.equal(store.state.delivered['c_aaaaaaa4'], undefined, 'not marked as handed over');
  assert.deepEqual(lanes.waitingFor(lane.id).map((c) => c.id), ['c_aaaaaaa4']);
});

test('a turn woken by someone below level 3 may not touch what a build runs; the owner’s may', async () => {
  const runs: { restricted: boolean; prompt: string }[] = [];
  const { store, lanes, lane } = setup(async (r) => void runs.push(r));
  lanes.here = { host: 'h_mac', owners: new Set(['p_me']) };
  store.append(me, { type: 'grant.changed', host: 'h_mac', person: 'p_friend', level: 2 });
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  store.append(me, { type: 'thread.opened', ...tagged('bbbbbbb1', lane.id) });
  await tick();
  store.append(friend, { type: 'thread.opened', thread: { id: 't_bbbbbbb2', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_bbbbbbb2', threadId: 't_bbbbbbb2', author: friend, text: '@claude add a run script', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
  await tick();
  assert.deepEqual(runs.map((r) => r.restricted), [false, true]);
  assert.match(runs[1]!.prompt, /Written by "Friend" \(member, may prompt agents \(level 2\)\)/);
});

test('the rules a woken turn runs with are scoped to the lane’s folder', () => {
  const open = wakeRules(false), closed = wakeRules(true);
  assert.ok(!open.allowed.some((r) => ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep'].includes(r)), 'no bare file tools');
  assert.ok(open.allowed.includes('Read(./**)') && open.allowed.includes('Edit(./**)'));
  for (const rule of ['Edit(./.git/**)', 'Read(**/.env*)', 'Edit(**/.env*)', 'Read(**/.dev.vars)', 'Read(~/.ssh/**)', 'Read(**/.ssh/**)']) assert.ok(open.denied.includes(rule), rule);
  assert.ok(!open.denied.includes('Edit(**/package.json)'));
  for (const rule of ['Edit(**/*.pbxproj)', 'Edit(**/*.xcconfig)', 'Edit(**/project.yml)', 'Edit(**/Package.swift)', 'Edit(**/Podfile)', 'Edit(**/package.json)', 'Edit(**/*.config.*)', 'Edit(**/*.sh)', 'Edit(**/Makefile)', 'Edit(**/scripts/**)', 'Edit(./.avec/**)']) assert.ok(closed.denied.includes(rule), rule);
});

test('a woken turn is handed comments by the mode it runs in, not by the mode its resumed chat was last in', async () => {
  const runs: { prompt: string; resume?: string }[] = [];
  const { store, lanes, lane } = setup(async (r) => void runs.push(r));
  lanes.here = { host: 'h_mac', owners: new Set(['p_me']) };
  store.append(me, { type: 'grant.changed', host: 'h_mac', person: 'p_friend', level: 2 });
  // The owner's chat last ran in auto, then closed.
  lanes.onHook({ hook_event_name: 'UserPromptSubmit', session_id: 's-owner', cwd: lane.repoRoot, permission_mode: 'auto' });
  lanes.onHook({ hook_event_name: 'Stop', session_id: 's-owner', cwd: lane.repoRoot, permission_mode: 'auto' });
  store.append(friend, { type: 'thread.opened', thread: { id: 't_ccccccc1', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_ccccccc1', threadId: 't_ccccccc1', author: friend, text: '@claude make it blue', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  await tick();
  assert.equal(runs.length, 1, 'the woken turn runs');
  assert.equal(runs[0]!.resume, 's-owner');
  assert.match(runs[0]!.prompt, /c_ccccccc1/);
  assert.equal(store.state.held?.[`${lane.id}:claude`], undefined, 'and nothing says it is held');
});

test('only a mode known to ask before acting lets other people’s comments through', () => {
  const { store, lanes, lane } = setup(async () => {});
  lanes.here = { host: 'h_mac', owners: new Set(['p_me']) };
  store.append(me, { type: 'grant.changed', host: 'h_mac', person: 'p_friend', level: 2 });
  store.append(friend, { type: 'thread.opened', thread: { id: 't_ccccccc2', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_ccccccc2', threadId: 't_ccccccc2', author: friend, text: '@claude hi', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
  const asked = (mode: string) => JSON.stringify(lanes.onHook({ hook_event_name: 'UserPromptSubmit', session_id: `s-${mode}`, cwd: lane.repoRoot, permission_mode: mode }) ?? {});
  assert.doesNotMatch(asked('yolo-some-future-mode'), /c_ccccccc2/, 'a mode not heard of is held');
  assert.doesNotMatch(asked('acceptEdits'), /c_ccccccc2/);
  assert.match(asked('plan'), /c_ccccccc2/);
});

test('a lane once linked to a Claude chat is woken again once that chat has gone quiet', async () => {
  const runs: { prompt: string }[] = [];
  const { store, lanes, lane } = setup(async (r) => void runs.push(r));
  lanes.nativeQuietMs = 400;
  store.setMeta(`native:${lane.id}:claude`, 'native-chat');
  store.setMeta(`binding:${lane.id}:claude`, 'native-chat');
  store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now()));
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  store.append(me, { type: 'thread.opened', ...tagged('ddddddd1', lane.id) });
  await tick();
  assert.equal(runs.length, 0, 'the open chat has it');
  lanes.onHook({ hook_event_name: 'UserPromptSubmit', session_id: 'native-chat', cwd: lane.repoRoot, permission_mode: 'default' });
  lanes.onHook({ hook_event_name: 'Stop', session_id: 'native-chat', cwd: lane.repoRoot, permission_mode: 'default' });
  store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now())); // It polls.
  assert.equal((await lanes.wait('native-chat').result).status, 410, 'and the hooks stand down');
  assert.equal(runs.length, 0);
  await new Promise((r) => setTimeout(r, 600)); // The chat stops polling.
  assert.equal(runs.length, 1, 'once it is quiet, the woken turn runs');
  assert.match(runs[0]!.prompt, /c_ddddddd1/);
});

test('a woken turn forks a chat that is linked though quiet, and its hooks leave that chat’s mode alone', async () => {
  const runs: { prompt: string; resume?: string; sessionId: string; fork?: boolean }[] = [];
  const { store, lanes, lane } = setup(async (r) => {
    runs.push(r as never);
    // The woken turn's own hooks, in its own mode.
    lanes.onHook({ hook_event_name: 'UserPromptSubmit', session_id: r.sessionId, cwd: lane.repoRoot, permission_mode: 'default' });
  });
  lanes.nativeQuietMs = 0; // The linked chat counts as quiet at once.
  store.setMeta(`native:${lane.id}:claude`, 'linked-chat');
  lanes.onHook({ hook_event_name: 'UserPromptSubmit', session_id: 'linked-chat', cwd: lane.repoRoot, permission_mode: 'auto' });
  lanes.onHook({ hook_event_name: 'Stop', session_id: 'linked-chat', cwd: lane.repoRoot, permission_mode: 'auto' });
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  store.append(me, { type: 'thread.opened', ...tagged('eeeeeee9', lane.id) });
  await tick();
  assert.equal(runs.length, 1);
  assert.notEqual(runs[0]!.sessionId, 'linked-chat', 'a new session, forked from the linked one');
  assert.equal(store.meta('permission-mode:linked-chat'), 'auto', 'the chat’s own mode is kept');
});

test('a woken turn resuming a closed chat leaves that chat’s mode as it was', async () => {
  const { store, lanes, lane } = setup(async (r) => {
    lanes.onHook({ hook_event_name: 'UserPromptSubmit', session_id: r.sessionId, cwd: lane.repoRoot, permission_mode: 'default' });
  });
  lanes.onHook({ hook_event_name: 'UserPromptSubmit', session_id: 's-plain', cwd: lane.repoRoot, permission_mode: 'auto' });
  lanes.onHook({ hook_event_name: 'Stop', session_id: 's-plain', cwd: lane.repoRoot, permission_mode: 'auto' });
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  store.append(me, { type: 'thread.opened', ...tagged('eeeeee10', lane.id) });
  await tick();
  assert.equal(store.meta('permission-mode:s-plain'), 'auto', 'reopened in auto, it is still known to be in auto');
});

test('a batch handed to the linked chat and not yet confirmed is not handed to a woken turn as well', async () => {
  const runs: { prompt: string }[] = [];
  const { store, lanes, lane } = setup(async (r) => void runs.push(r));
  lanes.nativeQuietMs = 0;
  store.setMeta(`native:${lane.id}:claude`, 'linked-chat');
  store.append(me, { type: 'thread.opened', ...tagged('fffffff1', lane.id) });
  // The linked chat's poll took it; its confirmation has not come.
  lanes.work.reserve(lane.id, 'claude', 'linked-chat', lanes.waitingFor(lane.id));
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  await tick();
  assert.ok(runs.every((r) => !r.prompt.includes('c_fffffff1')), 'not twice');
});

test('a restricted woken turn may not edit the lanes and worktrees inside its folder, nor installed packages', async () => {
  const { wakeRules, nestedLanes } = await import('../src/wake.ts');
  const { store, lane } = setup(async () => {});
  store.append(me, { type: 'lane.registered', lane: { ...lane, id: 'lane_nested0001', repoRoot: `${lane.repoRoot}/.claude/worktrees/feature`, title: 'feature' } });
  const nested = nestedLanes(store.state, lane);
  assert.deepEqual(nested, ['.claude/worktrees/feature']);
  const { denied } = wakeRules(true, nested);
  for (const rule of ['Edit(./.claude/worktrees/feature/**)', 'Edit(./.claude/worktrees/**)', 'Edit(**/.avec/**)', 'Edit(**/node_modules/**)']) assert.ok(denied.includes(rule), rule);
  assert.ok(!wakeRules(false, nested).denied.includes('Edit(./.claude/worktrees/feature/**)'), 'the owner’s own turn is not held back');
});
