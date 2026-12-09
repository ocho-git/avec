// Background priority: work nobody waits on runs at PRIO_DARWIN_BG with what it starts, and can be lifted again.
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
  assert.equal(file, '/bin/sh');
  assert.deepEqual(args.slice(2), ['avec-background', 'xcodebuild', 'build', '-quiet']);
  assert.match(args[1]!, /^\/usr\/sbin\/taskpolicy -b -p \$\$ .*; exec "\$@"$/);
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

test('a build started in the background runs at priority 4 with what it starts, and lifting its group brings both to 31', { skip: !mac }, async () => {
  let leader = 0;
  const abort = new AbortController();
  // The shape of xcodebuild: a leader that starts workers of its own.
  const running = inGroup('/bin/sh', ['-c', 'yes >/dev/null & yes >/dev/null; wait'], { maxBuffer: 1000, timeout: 60_000, signal: abort.signal }, (child) => { leader = child.pid!; });
  running.catch(() => undefined);
  try {
    for (let i = 0; i < 200 && (!leader || childrenOf(leader).length < 2); i++) await sleep(50);
    const kids = childrenOf(leader);
    assert.equal(kids.length, 2, 'two workers started');
    await sleep(200);
    assert.equal(await priorityOf(leader), 4);
    for (const kid of kids) assert.equal(await priorityOf(kid), 4, 'a worker inherits the background');
    assert.ok((await liftGroup(leader)) >= 3);
    await sleep(300);
    // Out of the background (4). The priority ps shows is live: a busy Mac decays a spinning process below 31.
    for (const kid of kids) assert.ok((await priorityOf(kid) ?? 0) > 4, 'lifted');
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
