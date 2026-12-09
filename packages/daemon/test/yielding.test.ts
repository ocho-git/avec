// Giving way: a burst of versions makes one round, rounds wait for the person's build and for what someone waits on,
// and giving way has limits. Nothing is ever paused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePower, treeOf, Yielding, type Power, type ProcessRow, QUIET_MS, QUIET_ON_BATTERY_MS, SERVICE_MS } from '../src/yielding.ts';
import { nearlyDone, overtakeBuilds, OVERTAKEN } from '../src/capture/build.ts';

function rig(rows: ProcessRow[] = [], power: Power = { battery: false, lowPower: false, thermal: 'nominal' }) {
  let now = 1_000_000;
  const y = new Yielding({
    self: 100,
    processes: async () => rows,
    power: async () => power,
    now: () => now,
    sleep: async (ms) => { now += ms; },
  });
  y.off = false;
  return { y, rows, advance: (ms: number) => { now += ms; }, get now() { return now; } };
}

test('a round waits until its project has been quiet for a moment, so a burst of versions makes one round', async () => {
  const r = rig();
  r.y.versionMade('lane');
  assert.equal(await r.y.reason('lane'), 'waiting for edits to settle');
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
  assert.equal(await r.y.reason('lane'), 'waiting for edits to settle');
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
  assert.equal(await r.y.reason('lane'), 'waiting for your build to finish');
});

test('someone waiting on Avec holds rounds back until their request ends', async () => {
  const r = rig();
  let inside: string | undefined;
  await r.y.foreground(async () => { inside = await r.y.reason('lane'); });
  assert.equal(inside, 'waiting while someone waits on Avec');
  assert.equal(await r.y.reason('lane'), undefined);
});

test('a hot Mac holds rounds back', async () => {
  const r = rig([], { battery: false, lowPower: false, thermal: 'serious' });
  assert.equal(await r.y.reason('lane'), 'waiting for the Mac to cool down');
});

test('giving way has a limit: after it, rounds go ahead for a while', async () => {
  const rows: ProcessRow[] = [{ pid: 300, ppid: 1, comm: 'xcodebuild' }];
  const r = rig(rows);
  const turn = await r.y.turn('lane');
  assert.ok(turn.waitedMs >= r.y.maxYieldMs && turn.waitedMs < r.y.maxYieldMs + 1000, `waited ${turn.waitedMs}`);
  assert.match(turn.why!, /waiting for your build to finish; went ahead after 15 s/);
  assert.equal(await r.y.reason('lane'), undefined, 'going ahead for a while');
  r.advance(r.y.minRunMs + 1);
  assert.equal(await r.y.reason('lane'), 'waiting for your build to finish', 'then gives way again');
});

test('Xcode’s build service alone, an agent’s build, and indexing are not the person building', async () => {
  const rows: ProcessRow[] = [
    { pid: 100, ppid: 1, comm: 'node' },
    { pid: 400, ppid: 1, comm: '/Applications/Xcode.app/Contents/MacOS/Xcode' },
    { pid: 401, ppid: 400, comm: '/Applications/Xcode.app/.../SWBBuildService' },
    { pid: 402, ppid: 401, comm: '/Applications/Xcode.app/.../swift-frontend', args: '/Applications/Xcode.app/.../swift-frontend -frontend -c a.swift -index-file -index-file-path a.swift' },
    { pid: 500, ppid: 1, comm: '/usr/local/bin/claude' },
    { pid: 501, ppid: 500, comm: '/bin/zsh' },
    { pid: 502, ppid: 501, comm: '/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild' },
  ];
  const r = rig(rows);
  assert.equal(await r.y.userBuilding(), false);
  // Xcode compiling for real: a compiler below its build service. A moment of it is Xcode's own (after an edit, for
  // previews and diagnostics); kept up, it is someone building.
  rows.push({ pid: 403, ppid: 401, comm: '/Applications/Xcode.app/.../swift-frontend', args: '/Applications/Xcode.app/.../swift-frontend -frontend -c b.swift -primary-file b.swift' });
  r.advance(2000);
  assert.equal(await r.y.userBuilding(), false, 'a moment of Xcode compiling');
  r.advance(SERVICE_MS);
  assert.equal(await r.y.userBuilding(), true, 'kept up');
  // It stops: the next burst starts counting again.
  rows.pop();
  r.advance(2000);
  assert.equal(await r.y.userBuilding(), false);
  rows.push({ pid: 404, ppid: 401, comm: '/Applications/Xcode.app/.../swift-frontend', args: 'swift-frontend -c c.swift' });
  r.advance(2000);
  assert.equal(await r.y.userBuilding(), false);
});

test('an agent run by node, and Xcode at a path with spaces, are read right', async () => {
  const rows: ProcessRow[] = [
    { pid: 600, ppid: 1, comm: '/opt/homebrew/bin/node', args: 'node /Users/me/.npm-global/bin/claude --resume' },
    { pid: 601, ppid: 600, comm: '/Applications/Xcode 26.app/Contents/Developer/usr/bin/xcodebuild', args: '/Applications/Xcode 26.app/Contents/Developer/usr/bin/xcodebuild build' },
  ];
  const r = rig(rows);
  assert.equal(await r.y.userBuilding(), false, 'the chat’s own build');
  rows.push({ pid: 700, ppid: 1, comm: '/Applications/Xcode 26.app/Contents/Developer/usr/bin/xcodebuild', args: '/Applications/Xcode 26.app/Contents/Developer/usr/bin/xcodebuild build' });
  r.advance(2000);
  assert.equal(await r.y.userBuilding(), true, 'the person’s, from Xcode at a path with spaces');
});

test('no round waits more than the hard cap, even while chats keep editing', async () => {
  let now = 0;
  // Another version on every look, for ever.
  const y: Yielding = new Yielding({ self: 100, processes: async () => [], power: async () => ({ battery: false, lowPower: false, thermal: 'nominal' }), now: () => now, sleep: async (ms) => { now += ms; y.versionMade('lane'); } });
  y.off = false;
  const r = { y };
  const said: string[] = [];
  y.versionMade('lane');
  const done = await y.turn('lane', (why) => said.push(why));
  assert.ok(done.waitedMs >= r.y.maxWaitMs && done.waitedMs < r.y.maxWaitMs + 1000, `waited ${done.waitedMs}`);
  assert.match(done.why!, /went ahead after 120 s/);
  assert.deepEqual(said, ['waiting for edits to settle'], 'each reason said once, for the canvas');
});

test('with AVEC_YIELD=off nothing waits', async () => {
  const r = rig([{ pid: 300, ppid: 1, comm: 'xcodebuild' }]);
  r.y.off = true;
  r.y.versionMade('lane');
  assert.equal(await r.y.reason('lane'), undefined);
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
