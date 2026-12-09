// Where a project's stills are taken is the owner's choice: Avec's own simulator (copied from theirs on request) or
// their own, as before 0.6. Nobody else may change it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { startDaemon } from '../src/server.ts';
import { Store } from '../src/store.ts';

test('only the owner chooses where a project’s stills are taken, and the choice is kept', { timeout: 60_000 }, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'avec-own-home-')));
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'avec-own-repo-')));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const store = new Store(home);
  store.append({ kind: 'system' }, { type: 'lane.registered', lane: { id: 'l1', title: 'App', platform: 'ios', repoRoot: repo, branch: 'main', owner: 'p_local', agent: 'claude', createdAt: 1 } });
  store.close();
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ devices: { l1: '00000000-0000-0000-0000-0000000000AA' } }));
  const daemon = await startDaemon({ port: 0, home, tidyStills: false, ownSimulators: true });
  t.after(async () => { await daemon.close(); rmSync(home, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); });
  const ask = (headers: Record<string, string>, action: string) => fetch(`http://127.0.0.1:${daemon.port}/projects/l1/sim/own`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ action }) });
  assert.equal((await ask({ 'x-avec-agent': daemon.agentKey }, 'use-mine')).status, 403, 'not an agent');
  assert.equal((await ask({}, 'use-mine')).status, 403, 'not anyone');
  assert.equal((await ask({ 'x-avec-owner': daemon.ownerKey }, 'use-mine')).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).captureInMine, ['l1']);
  assert.equal((await ask({ 'x-avec-owner': daemon.ownerKey }, 'use-avec')).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).captureInMine, []);
});
