// Asking the Mac's owner to allow what a woken agent wants to do.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Actor } from '@avec/protocol';
import { Approvals, describe, mask } from '../src/approvals.ts';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';
import { Wakes } from '../src/wake.ts';

const dirs: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `avec-ap-${name}-`));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();
const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
const friend: Actor = { kind: 'person', id: 'p_friend', name: 'Friend' };

function setup(timeoutMs = 60_000) {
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
  return { store, lanes, lane, approvals: new Approvals(store, lanes, { timeoutMs }) };
}

test('only the owner’s answer lets it through', async () => {
  const { store, lane, approvals } = setup();
  const id = approvals.ask(lane.id, 's1', 'Bash', { command: 'xcodebuild test' });
  assert.equal(store.state.approvals[id]?.summary, 'xcodebuild test');
  assert.equal(await approvals.answer(id, 20), undefined, 'nobody has answered yet');
  // Someone else's answer, even if it got into the log, is not taken.
  store.append(friend, { type: 'approval.answered', requestId: id, answer: 'allow' });
  assert.equal(await approvals.answer(id, 20), undefined);
  const id2 = approvals.ask(lane.id, 's1', 'Bash', { command: 'make' });
  store.append(me, { type: 'approval.answered', requestId: id2, answer: 'allow' });
  assert.equal(await approvals.answer(id2, 20), 'allow');
});

test('no answer in time is a no, and the canvas is told', async () => {
  const { store, lane, approvals } = setup(30);
  const id = approvals.ask(lane.id, 's1', 'WebFetch', { url: 'https://example.com' });
  assert.equal(await approvals.answer(id, 500), 'expired');
  assert.equal(store.state.approvals[id]?.answer, 'expired');
});

test('what is shown hides keys and tokens', () => {
  assert.equal(mask('curl -H "Authorization: Bearer abcdefghijklmnop1234" https://x.dev'), 'curl -H "Authorization: Bearer •••" https://x.dev');
  assert.equal(mask('mysql --password=hunter2 db'), 'mysql --password=••• db');
  assert.equal(mask('API_KEY=sk_live_0123456789abcdef make'), 'API_KEY=••• make');
  assert.equal(mask('git push origin main'), 'git push origin main');
  assert.equal(mask(`echo ${'a'.repeat(40)}`), 'echo •••');
  assert.equal(describe('Edit', { file_path: '/repo/Views/A.swift' }, '/repo'), 'Edit Views/A.swift');
  assert.equal(describe('WebFetch', { url: 'https://apple.com' }, '/repo'), 'Open https://apple.com');
});

test('the Mac’s own notes reach a woken agent, as a failed build would', async () => {
  const { store, lanes, lane } = setup();
  const runs: string[] = [];
  new Wakes(store, lanes, { run: async (r) => void runs.push(r.prompt), idleMs: 60_000 });
  store.append(me, { type: 'agent.wakeAsked', laneId: lane.id });
  lanes.tell(lane.id, 'The build after your last turn failed.\nerror: missing }');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(runs.length, 1);
  assert.match(runs[0]!, /^Avec · The build after your last turn failed\. error: missing \}\n\nFrom Avec on this Mac\.[^\n]*\n- Note: The build after your last turn failed\. error: missing \}/);
  assert.doesNotMatch(runs[0]!, /For each thread/, 'no comments, so no instructions for threads');
});
