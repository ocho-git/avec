// The plugin's tool server and Node hooks, started exactly as Claude Code starts them (through bin/node-hook.sh, with
// the variables Claude Code and Avec set), against a real daemon: the chat is still known for who it is.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { startDaemon } from '../src/server.ts';

const WRAPPER = new URL('../../plugin/bin/node-hook.sh', import.meta.url).pathname;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hook(args: string[], env: Record<string, string>, input: object, cwd: string): Promise<{ code: number | null; out: string; ms: number }> {
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn('/bin/sh', [WRAPPER, ...args], { cwd, env, stdio: 'pipe' });
    let out = '';
    child.stdout.on('data', (b) => (out += b));
    child.on('exit', (code) => done({ code, out, ms: Date.now() - started }));
    child.stdin.end(JSON.stringify(input));
  });
}

function tools(flags: string[], env: Record<string, string>, cwd: string) {
  const child = spawn('/bin/sh', [WRAPPER, 'tools.mjs', ...flags], { cwd, env, stdio: 'pipe' });
  const pending = new Map<number, (v: any) => void>();
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => { const m = JSON.parse(line); pending.get(m.id)?.(m.result ?? m.error); pending.delete(m.id); });
  let id = 0;
  const call = (method: string, params = {}) => new Promise<any>((resolve) => { pending.set(++id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { call, stop: () => { child.kill(); lines.close(); } };
}

test('through the wrapper, the tool server and hooks still name the chat: context, reply, build, capture, approve and wait', { timeout: 60_000 }, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'avec-wrap-home-')));
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avec-wrap-repo-')));
  const sh = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  sh('init', '-q', '-b', 'main');
  writeFileSync(join(root, 'A.swift'), 'let a = 1\n');
  sh('add', '-A'); sh('commit', '-qm', 'one');
  const own = await startDaemon({ port: 0, home, tidyStills: false });
  t.after(async () => { await own.close(); rmSync(home, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); });
  const daemon = `http://127.0.0.1:${own.port}`;
  const flags = [`--avec-home=${home}`, `--avec-daemon=${daemon}`];
  const lane = own.lanes.register(root, own.me.id);
  // What Claude Code's environment has, plus what a project could add, which must not get through.
  const base = { PATH: process.env.PATH ?? '/usr/bin:/bin', PWD: root, NODE_OPTIONS: '--no-such-flag', CLAUDE_CODE_SESSION_ID: 's-wrap' };

  // The chat's prompt, through the wrapper: the daemon now knows the chat works in this lane.
  const prompted = await hook(['hook.mjs', '4000', 'tools', ...flags], base, { hook_event_name: 'UserPromptSubmit', session_id: 's-wrap', cwd: root, prompt: 'hi' }, root);
  assert.equal(prompted.code, 0);
  assert.equal(own.store.state.turns[own.store.state.running['s-wrap'] ?? '']?.laneId, lane.id, 'the prompt hook reached the daemon');
  const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
  own.store.append(anna, { type: 'thread.opened', thread: { id: 'th_wrap01', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_wrap01', threadId: 'th_wrap01', author: anna, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });

  const chat = tools(flags, base, root);
  t.after(() => chat.stop());
  await chat.call('initialize');
  const context = await chat.call('tools/call', { name: 'read_comment_context', arguments: { thread: 'th_wrap01' } });
  assert.ok(!context.isError, `context: ${JSON.stringify(context)}`);
  const reply = await chat.call('tools/call', { name: 'reply_to_comment', arguments: { thread: 'th_wrap01', text: 'On it.', status: 'done' } });
  assert.ok(!reply.isError, `reply: ${JSON.stringify(reply)}`);
  assert.ok(Object.values(own.store.state.comments).some((c) => c.threadId === 'th_wrap01' && c.author.kind === 'agent' && c.author.sessionId === 's-wrap'), 'the reply is the chat’s own');
  const built = await chat.call('tools/call', { name: 'build_app', arguments: {} });
  assert.doesNotMatch(JSON.stringify(built), /acts only on the project of the chat|Not a lane/, 'the build is the chat’s own project');
  const captured = await chat.call('tools/call', { name: 'capture_screens', arguments: {} });
  assert.doesNotMatch(JSON.stringify(captured), /acts only on the project of the chat|Not a lane/, 'the capture is the chat’s own project');

  // A woken chat (Avec starts it with AVEC_SESSION) asking its owner: the request names it.
  const woken = tools(flags, { ...base, AVEC_SESSION: 's-wrap', AVEC_WOKEN: '1', CLAUDE_CODE_SESSION_ID: 'other' }, root);
  t.after(() => woken.stop());
  await woken.call('initialize');
  void woken.call('tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'make' } } });
  for (let i = 0; i < 100 && !Object.keys(own.store.state.approvals).length; i++) await sleep(50);
  assert.equal(Object.values(own.store.state.approvals)[0]?.sessionId, 's-wrap', 'the approval names the woken chat');

  // A one-shot run says so: the Stop hook's waiter does not hold it open.
  const waited = await hook(['wait.mjs', ...flags], { ...base, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, { hook_event_name: 'Stop', session_id: 's-wrap', cwd: root }, root);
  assert.equal(waited.code, 0);
  assert.ok(waited.ms < 5_000, 'it returned at once');
});
