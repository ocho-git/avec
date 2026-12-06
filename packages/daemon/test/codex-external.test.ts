// A Codex chat outside Avec's panel: Codex starts its tool server with no thread id (measured with 0.169.1), so Avec
// names it as the one Codex chat with a turn running, and still lets it act only on its own project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Lane } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `avec-cx-${n}-`))); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok(), what); };
const repo = (n: string) => {
  const r = temp(n);
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: r, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(r, 'A.swift'), 'let a = 1\n'); sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  return r;
};

test('the one running Codex chat is named for its tools; it cannot name another project, and two at once are told apart by nobody', async () => {
  const own = await startDaemon({ port: 0, home: temp('home'), tidyStills: false });
  const at = `http://127.0.0.1:${own.port}`;
  const owner = { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey };
  const agent = { 'content-type': 'application/json', 'x-avec-agent': own.agentKey };
  const a = repo('a'), b = repo('b');
  try {
    const add = async (cwd: string) => {
      const lane = (await (await fetch(`${at}/lanes`, { method: 'POST', headers: owner, body: JSON.stringify({ cwd, agent: 'codex' }) })).json()) as Lane;
      own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: own.store.state.runs![lane.id]!.versionId });
      await until(() => own.lanes.newCheckout(lane.id) === undefined, 'first build allowed');
      return lane;
    };
    await add(a); await add(b);
    const prompt = (session: string, cwd: string) => fetch(`${at}/hooks`, { method: 'POST', headers: agent, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', agent: 'codex', session_id: session, cwd }) });
    await prompt('codex:t_one', a);
    await until(() => own.store.state.running['codex:t_one'] !== undefined, 'the turn runs');
    const build = (cwd: string) => fetch(`${at}/tools/build`, { method: 'POST', headers: agent, body: JSON.stringify({ cwd, codex: true }) });
    assert.notEqual((await build(a)).status, 403, 'its own project');
    assert.equal((await build(b)).status, 403, 'not another project');
    const lane = (await (await fetch(`${at}/tools/lane?codex=1&fallback=/nowhere`, { headers: agent })).json()) as { cwd: string };
    assert.equal(lane.cwd, a, 'its project, found without being told');
    // A second Codex chat starts a turn: neither can be told apart, so neither is named.
    await prompt('codex:t_two', b);
    await until(() => own.store.state.running['codex:t_two'] !== undefined, 'the second turn runs');
    const refused = await build(a);
    assert.equal(refused.status, 403);
    assert.match(((await refused.json()) as { error: string }).error, /could not tell which Codex chat asks/);
  } finally { await own.close(); }
});
