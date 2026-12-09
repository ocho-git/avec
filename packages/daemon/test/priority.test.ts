// Priority: work nobody waits on runs at the utility level with what it starts; Chromium is lowered after the fact and lifted again.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { test } from 'node:test';
import { inGroup } from '../src/capture/build.ts';
import { background, currentPriority, foreground, jobsFor, liftGroup, lowered, lowerTree, priorityOf } from '../src/priority.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mac = process.platform === 'darwin';
const childrenOf = (pid: number) => execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter(([, pp]) => pp === pid).map(([p]) => p!);

test('work is in the background unless it runs inside foreground, and the command line says so', () => {
  if (!mac) return;
  assert.equal(currentPriority(), 'background');
  assert.equal(foreground(() => currentPriority()), 'foreground');
  assert.equal(foreground(() => background(() => currentPriority())), 'background');
  const [file, args] = lowered('xcodebuild', ['build', '-quiet']);
  assert.equal(file, '/usr/sbin/taskpolicy');
  assert.deepEqual(args, ['-c', 'utility', 'xcodebuild', 'build', '-quiet']);
  assert.deepEqual(foreground(() => lowered('xcodebuild', ['build'])), ['xcodebuild', ['build']]);
});

test('AVEC_PRIORITY=normal starts everything as before', () => {
  const was = process.env.AVEC_PRIORITY;
  process.env.AVEC_PRIORITY = 'normal';
  try {
    assert.equal(currentPriority(), 'foreground');
    assert.deepEqual(lowered('git', ['status']), ['git', ['status']]);
  } finally {
    if (was === undefined) delete process.env.AVEC_PRIORITY; else process.env.AVEC_PRIORITY = was;
  }
});

test('a build started in the background runs at the utility level with what it starts, under its own pid', { skip: !mac }, async () => {
  let leader = 0;
  const abort = new AbortController();
  // The shape of xcodebuild: a leader that starts workers of its own.
  const running = inGroup('/bin/sh', ['-c', 'yes >/dev/null & yes >/dev/null; wait'], { maxBuffer: 1000, timeout: 60_000, signal: abort.signal }, (child) => { leader = child.pid!; });
  running.catch(() => undefined);
  try {
    for (let i = 0; i < 200 && (!leader || childrenOf(leader).length < 2); i++) await sleep(50);
    const kids = childrenOf(leader);
    assert.equal(kids.length, 2, 'two workers started, below the pid the build was given (taskpolicy execs)');
    await sleep(200);
    // Utility shows as 20; a busy Mac may decay it lower, never to the background's 4 nor up to normal's 31.
    for (const pid of [leader, ...kids]) { const p = await priorityOf(pid) ?? 0; assert.ok(p > 4 && p <= 20, `utility, not ${p}`); }
    // Lowered on top and lifted again (Chromium's way), it is back at utility.
    await liftGroup(leader);
    await sleep(200);
    for (const kid of kids) { const p = await priorityOf(kid) ?? 0; assert.ok(p > 4 && p <= 20, `still utility, not ${p}`); }
  } finally {
    abort.abort();
    await running.catch(() => undefined);
  }
});

test('the same build asked for in the foreground runs at normal priority', { skip: !mac }, async () => {
  let leader = 0;
  const abort = new AbortController();
  const running = foreground(() => inGroup('/bin/sh', ['-c', 'yes >/dev/null'], { maxBuffer: 1000, timeout: 60_000, signal: abort.signal }, (child) => { leader = child.pid!; }));
  running.catch(() => undefined);
  try {
    for (let i = 0; i < 200 && (!leader || !childrenOf(leader).length); i++) await sleep(50);
    await sleep(200);
    assert.ok((await priorityOf(childrenOf(leader)[0]!) ?? 0) > 4, 'not in the background');
  } finally {
    abort.abort();
    await running.catch(() => undefined);
  }
});

test('a process started some other way (Chromium, an app in the simulator) is lowered with what runs below it', { skip: !mac }, async () => {
  const child = spawn('/bin/sh', ['-c', 'yes >/dev/null & wait'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 200 && !childrenOf(child.pid!).length; i++) await sleep(50);
    assert.ok((await lowerTree(child.pid!)) >= 2);
    await sleep(300);
    assert.equal(await priorityOf(childrenOf(child.pid!)[0]!), 4);
  } finally {
    for (const kid of childrenOf(child.pid!)) try { process.kill(kid, 'SIGKILL'); } catch { /* gone */ }
    child.kill('SIGKILL');
  }
});

test('only on an Intel Mac is a background build held to half the cores', () => {
  assert.deepEqual(jobsFor('background', 'arm64'), []);
  assert.deepEqual(jobsFor('foreground', 'x64'), []);
  assert.equal(jobsFor('background', 'x64')[0], '-jobs');
  assert.ok(Number(jobsFor('background', 'x64')[1]) >= 2);
});

test('a process ps does not list is not re-prioritised: nothing is asked of a pid not confirmed', { skip: !mac }, async () => {
  const { liftTree, lowerTree } = await import('../src/priority.ts');
  assert.equal(await liftTree(999_999), 0);
  assert.equal(await lowerTree(999_999), 0);
});

test('an app Avec did not start runs at normal priority, lowered only while the person builds, and lifted when they stop', { skip: !mac }, async () => {
  const { followThePerson, stopFollowing, watchPerson } = await import('../src/priority.ts');
  let building = false;
  watchPerson(async () => building);
  const child = spawn('/bin/sh', ['-c', 'yes >/dev/null & wait'], { stdio: 'ignore' });
  const until = async (ok: (p: number) => boolean) => { for (let i = 0; i < 60; i++) { const p = await priorityOf(childrenOf(child.pid!)[0]!) ?? 0; if (ok(p)) return p; await sleep(100); } return priorityOf(childrenOf(child.pid!)[0]!); };
  try {
    for (let i = 0; i < 200 && !childrenOf(child.pid!).length; i++) await sleep(50);
    followThePerson(child.pid!, 100);
    assert.ok((await until((p) => p > 4))! > 4, 'not lowered while nobody builds');
    building = true;
    assert.equal(await until((p) => p === 4), 4, 'lowered while the person builds');
    building = false;
    assert.ok((await until((p) => p > 4))! > 4, 'lifted when they stop');
    building = true;
    await until((p) => p === 4);
    await stopFollowing(child.pid!);
    await sleep(300);
    assert.ok((await priorityOf(childrenOf(child.pid!)[0]!) ?? 0) > 4, 'lifted when someone looks at it, whoever builds');
  } finally {
    watchPerson(undefined);
    for (const kid of childrenOf(child.pid!)) try { process.kill(kid, 'SIGKILL'); } catch { /* gone */ }
    child.kill('SIGKILL');
  }
});
