// A build that is stopped takes everything it started with it, also what leads a process group of its own (as
// xcodebuild's build service does), so nothing is left holding memory or the build database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { inGroup } from '../src/capture/build.ts';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('stopping a build kills a child that leads its own process group', { skip: process.platform !== 'darwin', timeout: 30_000 }, async () => {
  const abort = new AbortController();
  let leader = 0;
  // The child makes itself a group leader, as SWBBuildService does, and says its pid.
  const running = inGroup('/bin/sh', ['-c', 'perl -e \'setpgrp(0,0); print "$$\\n"; $| = 1; sleep 60\' & wait'], { maxBuffer: 1_000_000, timeout: 20_000, signal: abort.signal }, (child) => { leader = child.pid!; });
  running.catch(() => undefined);
  let service = 0;
  for (let i = 0; i < 100 && !service; i++) {
    await sleep(50);
    const rows = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    service = rows.find(([pid, ppid, pgid]) => ppid === leader && pgid === pid)?.[0] ?? 0;
  }
  assert.ok(service, 'the group-leading child started');
  abort.abort();
  await assert.rejects(running);
  for (let i = 0; i < 40 && alive(service); i++) await sleep(50);
  assert.equal(alive(service), false, 'the child in its own group is gone too');
});
