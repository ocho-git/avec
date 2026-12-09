// A build that is stopped takes everything it started with it, also what leads a process group of its own (as
// xcodebuild's build service does), so nothing is left holding memory or the build database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { inGroup, killStarted } from '../src/capture/build.ts';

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

test('stopping a build also kills what it started that was handed to launchd, recorded while it ran', { skip: process.platform !== 'darwin', timeout: 30_000 }, async () => {
  const abort = new AbortController();
  const pidFile = `${execFileSync('/usr/bin/mktemp', ['-u']).toString().trim()}.pid`;
  // A grandchild in a session of its own whose parent goes after a while, so launchd adopts it: as a build service,
  // there for the whole build, can be left behind when xcodebuild goes.
  const running = inGroup('/usr/bin/perl', ['-e', `use POSIX; if (fork) { sleep 60; exit } POSIX::setsid(); if (fork) { sleep 2; exit } open(F, ">${pidFile}"); print F "$$"; close F; sleep 60`], { maxBuffer: 1_000_000, timeout: 20_000, signal: abort.signal }, () => undefined);
  running.catch(() => undefined);
  let orphan = 0;
  for (let i = 0; i < 100 && !orphan; i++) { await sleep(50); try { orphan = Number((await import('node:fs')).readFileSync(pidFile, 'utf8')); } catch { /* not yet */ } }
  assert.ok(orphan && alive(orphan));
  for (let i = 0; i < 100; i++) { await sleep(50); if (execFileSync('/bin/ps', ['-o', 'ppid=', '-p', String(orphan)]).toString().trim() === '1') break; }
  assert.equal(execFileSync('/bin/ps', ['-o', 'ppid=', '-p', String(orphan)]).toString().trim(), '1', 'handed to launchd');
  abort.abort();
  await assert.rejects(running);
  for (let i = 0; i < 40 && alive(orphan); i++) await sleep(50);
  assert.equal(alive(orphan), false, 'the orphan is gone too');
});

test('a process id recorded with another start time is never killed (the id was reused)', { skip: process.platform !== 'darwin' }, async () => {
  const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  try {
    await sleep(100);
    await killStarted(999_999_999, new Map([[other.pid!, 'Mon Jan  1 00:00:00 2001']]));
    await sleep(100);
    assert.ok(alive(other.pid!));
  } finally { other.kill('SIGKILL'); }
});
