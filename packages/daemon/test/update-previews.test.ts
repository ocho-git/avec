// An update takes nothing away: the previews that ran when Avec stopped for it are started again by the new version.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Lane } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';

const dirs: string[] = [];
const temp = (n: string) => { const d = mkdtempSync(join(tmpdir(), `avec-resume-${n}-`)); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

test('a preview that ran before an update runs again after it', { timeout: 60_000 }, async (t) => {
  const site = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><h1 id="title">Hi</h1>'));
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  t.after(() => { site.closeAllConnections(); site.close(); });
  const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  const repo = temp('repo'), home = temp('home');
  const sh = (...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd: repo, encoding: 'utf8' }).trim();
  sh('git', 'init', '-q', '-b', 'main'); sh('git', 'config', 'user.email', 't@l'); sh('git', 'config', 'user.name', 'T');
  mkdirSync(join(repo, '.avec'));
  writeFileSync(join(repo, 'index.html'), '<h1 id="title">Hi</h1>');
  writeFileSync(join(repo, '.avec/map.json'), JSON.stringify({ version: 1, app: { appearances: ['light'], name: 'Web', web: { origin } }, screens: [{ id: 'Home', title: 'Home', source: 'index.html', states: [{ id: 'desktop', title: 'Desktop', web: { path: '/', viewport: { width: 800, height: 600 }, ready: '#title' } }] }], transitions: [], flows: [] }));
  sh('git', 'add', '-A'); sh('git', 'commit', '-q', '-m', 'First');
  const root = sh('git', 'rev-parse', '--show-toplevel');
  const first = await startDaemon({ port: 0, home, tidyStills: false });
  t.after(() => first.close());
  const owner = (key: string) => ({ 'content-type': 'application/json', 'x-avec-owner': key });
  const lane = (await (await fetch(`http://127.0.0.1:${first.port}/lanes`, { method: 'POST', headers: owner(first.ownerKey), body: JSON.stringify({ cwd: root }) })).json()) as Lane;
  first.store.append(first.me, { type: 'run.allowed', laneId: lane.id, versionId: first.store.state.runs![lane.id]!.versionId });
  for (let i = 0; i < 50 && first.lanes.newCheckout(lane.id) !== undefined; i++) await new Promise((r) => setTimeout(r, 20));
  const started = await fetch(`http://127.0.0.1:${first.port}/projects/${lane.id}/web/start`, { method: 'POST', headers: owner(first.ownerKey), body: '{}' });
  assert.equal(started.status, 200, await started.clone().text());
  // The preview's first screens are a capture: the update waits for it to finish, as it would for a turn.
  let stopped = 0;
  for (let i = 0; i < 200 && stopped !== 200; i++) {
    stopped = (await fetch(`http://127.0.0.1:${first.port}/stop`, { method: 'POST', headers: owner(first.ownerKey), body: JSON.stringify({ reason: 'update' }) })).status;
    if (stopped === 409) await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(stopped, 200);
  await first.close();
  assert.ok(existsSync(join(home, 'resume-previews.json')), 'what ran is written down');
  const second = await startDaemon({ port: 0, home, tidyStills: false });
  t.after(() => second.close());
  try {
    let running = false;
    for (let i = 0; i < 100 && !running; i++) {
      running = ((await (await fetch(`http://127.0.0.1:${second.port}/projects/${lane.id}/web`, { headers: owner(second.ownerKey) })).json()) as { running?: boolean }).running === true;
      if (!running) await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(running, true, 'and runs again in the new version');
    assert.equal(existsSync(join(home, 'resume-previews.json')), false, 'once');
  } finally { await second.close(); }
});
