// What a real Claude Code (2.1.331) sent to the daemon, recorded headless by e2e/claude-live.ts, replayed here: the
// shape the daemon relies on (every tool call's id, before and after, a failed call ending in PostToolUseFailure), a
// guarded project asking once for its tree, a shell turn that writes nothing leaving the yes standing, and no tool
// left open. Hooks decide nothing about building: only the tree does.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startDaemon } from '../src/server.ts';

const fixture = (name: string): Record<string, any>[] => JSON.parse(readFileSync(new URL(`./fixtures/claude-hooks/${name}.json`, import.meta.url), 'utf8'));

test('Claude Code names every tool call before and after it runs, a failed one included', () => {
  for (const name of ['read-and-reply', 'bash']) {
    const hooks = fixture(name);
    const before = hooks.filter((h) => h.hook_event_name === 'PreToolUse');
    const after = hooks.filter((h) => h.hook_event_name === 'PostToolUse' || h.hook_event_name === 'PostToolUseFailure');
    assert.ok(before.length > 0, name);
    for (const h of [...before, ...after]) assert.match(h.tool_use_id, /^toolu_/, `${name}: ${h.hook_event_name} ${h.tool_name}`);
    assert.deepEqual(after.map((h) => h.tool_use_id).sort(), before.map((h) => h.tool_use_id).sort(), `${name}: each call ends, by id`);
    for (const h of hooks) assert.equal(typeof h.permission_mode, 'string');
  }
  assert.ok(fixture('bash').some((h) => h.hook_event_name === 'PostToolUseFailure' && h.error === 'Exit code 1'), 'a failed command ends in PostToolUseFailure');
});

test('replayed: a guarded project asks once for its tree; turns that write nothing keep the yes, a write asks again, and no tool is left open', async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-fixture-')));
  const root = join(scratch, 'project');
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  writeFileSync(join(root, 'Notes.md'), 'The button is blue.\n');
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one'], { cwd: root });
  const own = await startDaemon({ port: 0, home: join(scratch, 'home'), tidyStills: false });
  t.after(async () => { await own.close(); rmSync(scratch, { recursive: true, force: true }); });
  const lane = own.lanes.register(root, own.me.id);
  const first = own.store.state.runs?.[lane.id];
  if (first) own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: first.versionId, ...(first.by.id === 'new-checkout' ? {} : { firstBuild: true }) } as never);
  await own.runs.answered();
  const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
  own.store.append(anna, { type: 'thread.opened', thread: { id: 'th_live01', anchor: { laneId: lane.id }, status: 'open', createdAt: Date.now() }, comment: { id: 'c_live01', threadId: 'th_live01', author: anna, text: '@claude What colour is the button?', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } } as never);
  own.store.append(own.me, { type: 'comment.answered', commentId: 'c_live01', answer: 'approved' } as never);
  const send = async (h: Record<string, any>) => {
    const body = JSON.parse(JSON.stringify(h).replaceAll('/project', root));
    delete body.avec_tools;
    const res = await fetch(`http://127.0.0.1:${own.port}/hooks?tools=1&sent=${Date.now()}&wait=4000`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': own.agentKey }, body: JSON.stringify(body) });
    return res.status === 200 ? await res.text() : '';
  };
  const now = () => own.store.state.lanes[lane.id]!;

  const read = fixture('read-and-reply');
  assert.match(await send(read[0]!), /th_live01/, 'the comment is handed over with the prompt');
  for (const h of read.slice(1)) await send(h);
  await own.runs.answered();
  assert.equal(own.runs.mayRun(now())?.kind, 'held', 'guarded since Anna’s words: the tree as it is asks once');
  await own.runs.prepare(now());
  own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId } as never);
  await own.runs.answered();
  await own.runs.idle();
  assert.equal(own.runs.mayRun(now()), undefined, 'after the yes: buildable');

  const bash = fixture('bash');
  for (const h of bash.slice(0, -1)) await send(h);
  // Before the turn ends: no tool is open, the failed one included. (The card still says a chat is working: its turn runs.)
  assert.deepEqual(JSON.parse(own.store.meta('open-tools') ?? '{}'), {}, 'no tool left open');
  await send(bash.at(-1)!);
  await own.runs.answered();
  await own.runs.prepare(now());
  assert.equal(own.runs.mayRun(now()), undefined, 'a shell turn that wrote nothing keeps the yes');
  writeFileSync(join(root, 'Notes.md'), 'The button is red.\n');
  await own.runs.prepare(now());
  assert.equal(own.runs.mayRun(now())?.kind, 'held', 'a write asks again');
});
