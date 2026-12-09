// capture_screens answers for the tree the chat has now: a version made before its mid-turn edits is never called
// current.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDaemon } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Simulator } from '../src/capture/simulator.ts';

class FakeSimulator extends Simulator {
  override async ready() {}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('capture_screens says the canvas is behind the chat’s own edits, never current', { timeout: 60_000 }, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'avec-cs-home-')));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'avec-cs-repo-')));
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' });
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'App.swift'), 'struct App {}\n');
  sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const store = new Store(home);
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'l1', title: 'App', platform: 'ios', repoRoot: repo, branch: 'main', owner: 'p_local', agent: 'claude', createdAt: 1 } });
  store.close();
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ devices: { l1: '00000000-0000-0000-0000-0000000000AA' } }));
  const daemon = await startDaemon({ port: 0, home, tidyStills: false, simulator: (id) => new FakeSimulator(id), ownSimulators: false, roundWaitMs: 5000 });
  t.after(async () => { await daemon.close(); rmSync(home, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${daemon.port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': daemon.agentKey }, body: JSON.stringify(body) });
  const hook = (name: string) => post('/hooks', { hook_event_name: name, session_id: 's1', cwd: repo });

  // A turn that ends makes a version; its round runs (and fails here: no map), which settles that version.
  await hook('UserPromptSubmit');
  writeFileSync(join(repo, 'App.swift'), 'struct App { let a = 1 }\n');
  await hook('Stop');
  const version = () => daemon.store.state.laneVersions.l1?.at(-1);
  for (let i = 0; i < 100 && !Object.values(daemon.store.state.versions).some((v) => v.laneId === 'l1' && v.files.length); i++) await sleep(50);
  // Its round ends (it fails here: there is no map, so the canvas says so): what the canvas shows is that version.
  const asked = async () => (await (await post('/tools/capture', { cwd: repo, session: 's1' })).json()) as { current?: boolean; behind?: boolean; pending?: boolean; versionId?: string };
  const first = (await asked()) as { current?: boolean; versionId?: string };
  assert.equal(first.current, true, 'nothing changed since: current');
  assert.equal(first.versionId, version());

  // Mid-turn: the chat edits again. No version is made until its turn ends.
  await hook('UserPromptSubmit');
  writeFileSync(join(repo, 'App.swift'), 'struct App { let a = 2 }\n');
  const answer = await asked();
  assert.notEqual(answer.current, true);
  assert.equal(answer.behind, true, JSON.stringify(answer));
});

test('a round of a hand edit (a version no chat made) that fails is shown on the canvas', { timeout: 60_000 }, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'avec-cs-home-')));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'avec-cs-repo-')));
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' });
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'App.swift'), 'struct App {}\n');
  sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const store = new Store(home);
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'l1', title: 'App', platform: 'ios', repoRoot: repo, branch: 'main', owner: 'p_local', agent: 'claude', createdAt: 1 } });
  store.close();
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ devices: { l1: '00000000-0000-0000-0000-0000000000AA' } }));
  const daemon = await startDaemon({ port: 0, home, tidyStills: false, simulator: (id) => new FakeSimulator(id), ownSimulators: false, roundWaitMs: 5000 });
  t.after(async () => { await daemon.close(); rmSync(home, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); });
  // A chat had a turn that changed nothing; then the person edits by hand, with no turn running. The chat asking for
  // the screens makes the hand edit a version of its own, which no chat made.
  const hook = (name: string) => fetch(`http://127.0.0.1:${daemon.port}/hooks`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': daemon.agentKey }, body: JSON.stringify({ hook_event_name: name, session_id: 's1', cwd: repo }) });
  await hook('UserPromptSubmit');
  writeFileSync(join(repo, 'App.swift'), 'struct App { let a = 1 }\n');
  await hook('Stop');
  for (let i = 0; i < 100 && !Object.values(daemon.store.state.versions).some((v) => v.laneId === 'l1' && v.files.length); i++) await sleep(50);
  writeFileSync(join(repo, 'App.swift'), 'struct App { let b = 1 }\n');
  const said = await (await fetch(`http://127.0.0.1:${daemon.port}/tools/capture`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-agent': daemon.agentKey }, body: JSON.stringify({ cwd: repo, session: 's1' }) })).text();
  const made = daemon.store.state.versions[daemon.store.state.laneVersions.l1!.at(-1)!];
  assert.ok(made, `a version was made: ${said}`);
  assert.equal(made.sessionId, undefined, 'no chat made it');
  let shown: { phase: string; note?: string } | undefined;
  for (let i = 0; i < 200 && !(shown?.phase === 'failed' && daemon.store.progress.captures.l1?.versionId === made.id); i++) { await sleep(50); shown = daemon.store.progress.captures.l1; }
  assert.equal(shown?.phase, 'failed');
  assert.ok(shown?.note, 'with what went wrong');
});
