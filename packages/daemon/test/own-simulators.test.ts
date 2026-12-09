import test from 'node:test';
import assert from 'node:assert/strict';
import { OwnSimulators, ownName } from '../src/own-simulators.ts';

const RUNTIME = 'com.apple.CoreSimulator.SimRuntime.iOS-27-0';
const TYPE = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro';

/** A stand-in for `xcrun simctl`: a list of devices, and every call it was given. */
function fakeSimctl(devices: { udid: string; name: string; state: string; deviceTypeIdentifier?: string }[]) {
  const calls: string[][] = [];
  let made = 0;
  const simctl = async (...args: string[]) => {
    calls.push(args);
    if (args[0] === 'list') return { stdout: JSON.stringify({ devices: { [RUNTIME]: devices.map((d) => ({ isAvailable: true, ...d })) } }) };
    if (args[0] === 'create') {
      const udid = `0000000${++made}-0000-0000-0000-000000000000`;
      devices.push({ udid, name: args[1]!, state: 'Shutdown', deviceTypeIdentifier: args[2] });
      return { stdout: `${udid}\n` };
    }
    if (args[0] === 'clone') {
      const udid = `C000000${++made}-0000-0000-0000-000000000000`;
      const from = devices.find((d) => d.udid === args[1])!;
      if (from.state !== 'Shutdown') throw new Error('Unable to clone device in current state: Booted');
      devices.push({ udid, name: args[2]!, state: 'Shutdown', deviceTypeIdentifier: from.deviceTypeIdentifier });
      return { stdout: `${udid}\n` };
    }
    if (args[0] === 'shutdown') { const d = devices.find((x) => x.udid === args[1]); if (d) d.state = 'Shutdown'; }
    if (args[0] === 'delete') devices.splice(devices.findIndex((x) => x.udid === args[1]), 1);
    return { stdout: '' };
  };
  return { simctl, calls, devices };
}

const MINE = 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA';

function setup(devices = [{ udid: MINE, name: 'iPhone 17 Pro', state: 'Booted', deviceTypeIdentifier: TYPE }]) {
  const fake = fakeSimctl(devices);
  const kept: Record<string, string> = {};
  const fresh = new Set<string>();
  let now = 0;
  const own = new OwnSimulators({ simctl: fake.simctl, kept: () => kept, keep: (lane, udid) => { if (udid) kept[lane] = udid; else delete kept[lane]; }, fresh: () => [...fresh], setFresh: (lane, f) => { if (f) fresh.add(lane); else fresh.delete(lane); }, now: () => now });
  return { ...fake, kept, fresh, own, at: (ms: number) => { now = ms; } };
}

const touches = (calls: string[][], udid: string) => calls.filter((c) => c[0] !== 'list' && c.includes(udid));

test('a project gets its own simulator, made like the person’s, and the person’s is never touched', async () => {
  const s = setup();
  const udid = await s.own.ensure({ id: 'l1', title: 'Zwaailicht' }, MINE);
  assert.notEqual(udid, MINE);
  assert.deepEqual(s.calls.find((c) => c[0] === 'create'), ['create', 'Avec · Zwaailicht', TYPE, RUNTIME]);
  assert.equal(s.kept.l1, udid);
  assert.ok(s.own.owns(udid));
  assert.ok(!s.own.owns(MINE));
  // Booting more of Avec's own never shuts down the person's booted simulator.
  await s.own.use(udid);
  await s.own.idle();
  assert.deepEqual(touches(s.calls, MINE), []);
});

test('the same simulator is used again, across restarts, and made again only when it was deleted', async () => {
  const s = setup();
  const first = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  const again = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  assert.equal(again, first);
  assert.equal(s.calls.filter((c) => c[0] === 'create').length, 1);
  // Two rounds asking at once make one.
  const [a, b] = await Promise.all([s.own.ensure({ id: 'l2', title: 'B' }, MINE), s.own.ensure({ id: 'l2', title: 'B' }, MINE)]);
  assert.equal(a, b);
  assert.equal(s.calls.filter((c) => c[0] === 'create').length, 2);
  // Someone deleted it: a new one, kept in its place.
  s.devices.splice(s.devices.findIndex((d) => d.udid === first), 1);
  const remade = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  assert.notEqual(remade, first);
  assert.equal(s.kept.l1, remade);
});

test('a model that is gone gives a clear answer, not a guess', async () => {
  const s = setup();
  await assert.rejects(s.own.ensure({ id: 'l1', title: 'App' }, 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB'), /not on this Mac any more/);
  assert.equal(s.calls.filter((c) => c[0] === 'create').length, 0);
});

test('no more than the cap of Avec’s own are booted: the one used longest ago and not busy goes first', async () => {
  const s = setup();
  s.own.maxBooted = 2;
  const ids: string[] = [];
  for (const [i, lane] of ['a', 'b', 'c'].entries()) {
    s.at(i * 1000);
    const udid = await s.own.ensure({ id: lane, title: lane }, MINE);
    await s.own.use(udid);
    s.devices.find((d) => d.udid === udid)!.state = 'Booted';
    ids.push(udid);
  }
  // a and b were booted when c asked: a (used longest ago) was shut down.
  assert.deepEqual(s.calls.filter((c) => c[0] === 'shutdown'), [['shutdown', ids[0]!]]);
  // a again, with b busy: c goes, not b.
  s.at(5000);
  await s.own.use(ids[0]!, (udid) => udid === ids[1]);
  assert.deepEqual(s.calls.filter((c) => c[0] === 'shutdown').at(-1), ['shutdown', ids[2]!]);
  assert.deepEqual(touches(s.calls, MINE), []);
});

test('one left unused is shut down; one whose project went is deleted', async () => {
  const s = setup();
  s.own.idleMs = 60_000;
  const udid = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  await s.own.use(udid);
  s.devices.find((d) => d.udid === udid)!.state = 'Booted';
  s.at(30_000);
  assert.equal(await s.own.idle(), 0);
  s.at(61_000);
  assert.equal(await s.own.idle((u) => u === udid), 0, 'not while busy');
  assert.equal(await s.own.idle(), 1);
  assert.equal(s.devices.find((d) => d.udid === udid)!.state, 'Shutdown');
  await s.own.forget('l1');
  assert.equal(s.kept.l1, undefined);
  assert.ok(!s.devices.some((d) => d.udid === udid));
  assert.deepEqual(touches(s.calls, MINE), []);
});

test('a model that is shut down is cloned, with its state; one in use gives an empty one, cloned once it is off', async () => {
  const s = setup([{ udid: MINE, name: 'iPhone 17 Pro', state: 'Shutdown', deviceTypeIdentifier: TYPE }]);
  const cloned = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  assert.deepEqual(s.calls.find((c) => c[0] === 'clone'), ['clone', MINE, 'Avec · App']);
  assert.ok(!s.own.isFresh('l1'));

  const t = setup();
  const empty = await t.own.ensure({ id: 'l1', title: 'App' }, MINE);
  assert.ok(t.own.isFresh('l1'), 'empty, to be cloned later');
  // Refused while the person's runs: Avec never shuts it down.
  await assert.rejects(t.own.refresh({ id: 'l1', title: 'App' }, MINE), /Shut down iPhone 17 Pro first/);
  assert.deepEqual(touches(t.calls, MINE), []);
  t.devices.find((d) => d.udid === MINE)!.state = 'Shutdown';
  const clone = await t.own.refresh({ id: 'l1', title: 'App' }, MINE);
  assert.notEqual(clone, empty);
  assert.equal(t.kept.l1, clone);
  assert.ok(!t.own.isFresh('l1'));
  assert.ok(!t.devices.some((d) => d.udid === empty), 'the empty one is deleted');
  assert.ok(cloned);
});

test('a refresh waits while Avec uses the project’s simulator', async () => {
  const s = setup([{ udid: MINE, name: 'iPhone 17 Pro', state: 'Shutdown', deviceTypeIdentifier: TYPE }]);
  const udid = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  await assert.rejects(s.own.refresh({ id: 'l1', title: 'App' }, MINE, (u) => u === udid), /using this project’s simulator/);
  assert.equal(s.kept.l1, udid);
});

test('an unavailable own simulator is deleted, not left taking disk', async () => {
  const s = setup();
  const udid = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  (s.devices.find((d) => d.udid === udid) as { isAvailable?: boolean }).isAvailable = false;
  const next = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  assert.notEqual(next, udid);
  assert.ok(s.calls.some((c) => c[0] === 'delete' && c[1] === udid));
});

test('the name says it is Avec’s, and stays plain', () => {
  assert.equal(ownName('Zwaailicht'), 'Avec · Zwaailicht');
  assert.equal(ownName('a/b"c'), 'Avec · abc');
  assert.equal(ownName(''), 'Avec · project');
});

test('an empty own simulator gets the app’s data copied from the person’s, which is only read', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const s = setup();
  const own = await s.own.ensure({ id: 'l1', title: 'App' }, MINE);
  const theirs = mkdtempSync(join(tmpdir(), 'avec-data-theirs-')), ours = mkdtempSync(join(tmpdir(), 'avec-data-ours-'));
  try {
    mkdirSync(join(theirs, 'Library', 'Preferences'), { recursive: true });
    writeFileSync(join(theirs, 'Library', 'Preferences', 'app.plist'), 'signed in');
    writeFileSync(join(theirs, 'db.sqlite'), 'rows');
    const before = statSync(join(theirs, 'db.sqlite')).mtimeMs;
    const simctl = s.simctl;
    const own2 = new OwnSimulators({
      simctl: async (...args: string[]) => (args[0] === 'get_app_container' ? { stdout: `${args[1] === MINE ? theirs : ours}\n` } : simctl(...args)),
      kept: () => s.kept, keep: () => undefined, fresh: () => ['l1'], setFresh: () => undefined,
    });
    assert.equal(await own2.copyAppData(MINE, own, 'com.example.app'), true);
    assert.equal(readFileSync(join(ours, 'Library', 'Preferences', 'app.plist'), 'utf8'), 'signed in');
    assert.equal(readFileSync(join(ours, 'db.sqlite'), 'utf8'), 'rows');
    // The person's side: the same files, unchanged, and its app never stopped.
    assert.deepEqual(readdirSync(theirs).sort(), ['Library', 'db.sqlite']);
    assert.equal(statSync(join(theirs, 'db.sqlite')).mtimeMs, before);
    assert.deepEqual(touches(s.calls, MINE).filter((c) => c[0] !== 'get_app_container'), []);
    // Never into a simulator that is not Avec's own.
    assert.equal(await own2.copyAppData(own, MINE, 'com.example.app'), false);
  } finally { rmSync(theirs, { recursive: true, force: true }); rmSync(ours, { recursive: true, force: true }); }
});
