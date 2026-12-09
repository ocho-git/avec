// Giving way: a burst of versions makes one round, rounds wait for the person's build and for what someone waits on,
// background builds pause and continue, and giving way has a limit.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePower, treeOf, Yielding, type Power, type ProcessRow, QUIET_MS, QUIET_ON_BATTERY_MS } from '../src/yielding.ts';
import { nearlyDone, overtakeBuilds, OVERTAKEN } from '../src/capture/build.ts';

function rig(rows: ProcessRow[] = [], power: Power = { battery: false, lowPower: false, thermal: 'nominal' }) {
  let now = 1_000_000;
  const signals: [number, string][] = [];
  const builds: number[] = [];
  const y = new Yielding({
    self: 100,
    processes: async () => rows,
    power: async () => power,
    backgroundBuilds: () => builds,
    signal: (pid, signal) => signals.push([pid, signal]),
    now: () => now,
    sleep: async (ms) => { now += ms; },
  });
  y.off = false;
  return { y, rows, signals, builds, advance: (ms: number) => { now += ms; }, get now() { return now; } };
}

test('a round waits until its project has been quiet for a moment, so a burst of versions makes one round', async () => {
  const r = rig();
  r.y.versionMade('lane');
  assert.equal(await r.y.reason('lane'), 'the project is still changing');
  r.advance(QUIET_MS - 1);
  r.y.versionMade('lane'); // Another chat saved: the wait starts again.
  const turn = await r.y.turn('lane');
  assert.ok(turn.waitedMs >= QUIET_MS, `waited ${turn.waitedMs}`);
  assert.equal(await r.y.reason('other-lane'), undefined, 'another project is not held');
});

test('on battery or in Low Power Mode the pause after the last version is longer', async () => {
  const r = rig([], { battery: true, lowPower: false, thermal: 'nominal' });
  r.y.versionMade('lane');
  r.advance(QUIET_MS + 10);
  assert.equal(await r.y.reason('lane'), 'the project is still changing');
  r.advance(QUIET_ON_BATTERY_MS);
  assert.equal(await r.y.reason('lane'), undefined);
});

test('the person’s own build holds rounds back; Avec’s own builds do not', async () => {
  const rows: ProcessRow[] = [
    { pid: 100, ppid: 1, comm: 'node' },
    { pid: 200, ppid: 100, comm: '/bin/sh' },
    { pid: 201, ppid: 200, comm: '/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild' },
    { pid: 202, ppid: 201, comm: '/Applications/Xcode.app/.../SWBBuildService' },
  ];
  const r = rig(rows);
  assert.equal(await r.y.userBuilding(), false, 'all below the daemon');
  rows.push({ pid: 300, ppid: 1, comm: '/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild' });
  r.advance(2000); // The listing is read again after a second.
  assert.equal(await r.y.userBuilding(), true);
  assert.equal(await r.y.reason('lane'), 'you are building');
});

test('someone waiting on Avec holds rounds back until their request ends', async () => {
  const r = rig();
  let inside: string | undefined;
  await r.y.foreground(async () => { inside = await r.y.reason('lane'); });
  assert.equal(inside, 'someone waits on Avec');
  assert.equal(await r.y.reason('lane'), undefined);
});

test('a hot Mac holds rounds back', async () => {
  const r = rig([], { battery: false, lowPower: false, thermal: 'serious' });
  assert.equal(await r.y.reason('lane'), 'the Mac is hot');
});

test('giving way has a limit: after it, rounds go ahead for a while', async () => {
  const rows: ProcessRow[] = [{ pid: 300, ppid: 1, comm: 'xcodebuild' }];
  const r = rig(rows);
  const turn = await r.y.turn('lane');
  assert.ok(turn.waitedMs >= r.y.maxYieldMs && turn.waitedMs < r.y.maxYieldMs + 1000, `waited ${turn.waitedMs}`);
  assert.match(turn.why!, /you are building; went ahead after 45 s/);
  assert.equal(await r.y.reason('lane'), undefined, 'going ahead for a while');
  r.advance(r.y.minRunMs + 1);
  assert.equal(await r.y.reason('lane'), 'you are building', 'then gives way again');
});

test('a background build pauses, whole tree, while the person builds, and continues when they stop', async () => {
  const rows: ProcessRow[] = [
    { pid: 100, ppid: 1, comm: 'node' },
    { pid: 201, ppid: 100, comm: 'xcodebuild' },
    { pid: 202, ppid: 201, comm: 'SWBBuildService' },
    { pid: 203, ppid: 202, comm: 'swift-frontend' },
    { pid: 300, ppid: 1, comm: 'xcodebuild' },
  ];
  const r = rig(rows);
  r.builds.push(201);
  await r.y.tick();
  assert.deepEqual(r.signals, [[201, 'SIGSTOP'], [202, 'SIGSTOP'], [203, 'SIGSTOP']]);
  assert.ok(r.y.paused(201));
  await r.y.tick();
  assert.equal(r.signals.length, 3, 'paused once');
  rows.pop(); // The person's build ended.
  r.advance(2000);
  await r.y.tick();
  assert.deepEqual(r.signals.slice(3), [[201, 'SIGCONT'], [202, 'SIGCONT'], [203, 'SIGCONT']]);
  assert.ok(!r.y.paused(201));
});

test('a paused build someone now waits on continues at once', async () => {
  const r = rig([{ pid: 100, ppid: 1, comm: 'node' }, { pid: 201, ppid: 100, comm: 'xcodebuild' }]);
  r.builds.push(201);
  await r.y.foreground(async () => {
    await r.y.tick();
    assert.ok(r.y.paused(201));
    r.y.resume(201);
    assert.deepEqual(r.signals.at(-1), [201, 'SIGCONT']);
  });
});

test('stop continues everything paused', async () => {
  const r = rig([{ pid: 100, ppid: 1, comm: 'node' }, { pid: 201, ppid: 100, comm: 'xcodebuild' }, { pid: 300, ppid: 1, comm: 'xcodebuild' }]);
  r.builds.push(201);
  await r.y.tick();
  r.y.stop();
  assert.deepEqual(r.signals.at(-1), [201, 'SIGCONT']);
});

test('with AVEC_YIELD=off nothing waits and nothing is paused', async () => {
  const r = rig([{ pid: 300, ppid: 1, comm: 'xcodebuild' }]);
  r.y.off = true;
  r.y.versionMade('lane');
  assert.equal(await r.y.reason('lane'), undefined);
  r.builds.push(201);
  await r.y.tick();
  assert.equal(r.signals.length, 0);
});

test('pmset is read for battery, Low Power Mode and heat', () => {
  assert.deepEqual(parsePower("Now drawing from 'AC Power'\n", ' lowpowermode         0\n', 'Note: No thermal warning level has been recorded\n'), { battery: false, lowPower: false, thermal: 'nominal' });
  assert.deepEqual(parsePower("Now drawing from 'Battery Power'\n", ' lowpowermode         1\n', 'CPU_Speed_Limit \t= 60\n'), { battery: true, lowPower: true, thermal: 'serious' });
});

test('treeOf walks a process and everything below it', () => {
  assert.deepEqual(treeOf([{ pid: 2, ppid: 1, comm: '' }, { pid: 3, ppid: 2, comm: '' }, { pid: 4, ppid: 9, comm: '' }], 2), [2, 3]);
});

test('a build is let finish for a newer version only when it is past 70% of the time its lane’s builds take', () => {
  assert.equal(nearlyDone(5_000, []), false, 'no history: stopped');
  assert.equal(nearlyDone(5_000, [20_000, 30_000, 25_000]), false, '5 s of a 25 s build: stopped');
  assert.equal(nearlyDone(18_000, [20_000, 30_000, 25_000]), true, '18 s of 25: finishes');
});

test('without builds running for a lane, nothing is stopped for a newer version', () => {
  assert.equal(overtakeBuilds('no-such-lane'), 0);
  assert.match(OVERTAKEN, /newer version/);
});
