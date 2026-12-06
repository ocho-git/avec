// A `simctl` call that hangs is stopped instead of holding the simulator's queue for good.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inputCut, Simulator, simctlTimeout } from '../src/capture/simulator.ts';

test('a simctl call that hangs is stopped at its time limit', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'avec-xcrun-'));
  const path = process.env.PATH;
  try {
    writeFileSync(join(bin, 'xcrun'), '#!/bin/sh\nsleep 30\n');
    chmodSync(join(bin, 'xcrun'), 0o755);
    process.env.PATH = `${bin}:${path}`;
    const sim = new Simulator('fake-udid');
    sim.timeouts = { short: 200, long: 400 };
    const started = Date.now();
    await assert.rejects(sim.simctl('io', 'fake-udid', 'screenshot', 'x.png'));
    assert.ok(Date.now() - started < 5000, 'stopped, not waited out');
  } finally {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  }
  assert.equal(simctlTimeout(['bootstatus', 'x', '-b']), 5 * 60_000);
  assert.equal(simctlTimeout(['launch', 'x', 'y']), 60_000);
});

// Xcode 27's Device Hub cuts a simulator's own touch input on every boot. It is checked before anything runs, and
// repaired only when cut.
test('input cut by the Device Hub is repaired, and left alone when it is not cut', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'avec-xcrun-'));
  const path = process.env.PATH;
  const log = join(bin, 'calls');
  const flag = join(bin, 'flag');
  try {
    // A fake xcrun: logs every call, and answers the flag check with what `flag` holds.
    writeFileSync(join(bin, 'xcrun'), `#!/bin/sh\necho "$*" >> ${log}\ncase "$*" in *"notifyutil -g"*) echo "com.apple.coredevice.dtuhidd.active $(cat ${flag})";; esac\n`);
    chmodSync(join(bin, 'xcrun'), 0o755);
    process.env.PATH = `${bin}:${path}`;
    const calls = () => readFileSync(log, 'utf8').trim().split('\n');

    writeFileSync(flag, '0');
    const sim = new Simulator('fake-udid', 5555);
    assert.equal(await sim.repairInput(), false);
    assert.deepEqual(calls(), ['simctl spawn fake-udid notifyutil -g com.apple.coredevice.dtuhidd.active']);
    assert.equal(sim.port, 5555, 'serve-sim is left attached');

    writeFileSync(log, '');
    writeFileSync(flag, '1');
    assert.equal(await sim.repairInput(), true);
    // serve-sim -k looks the device up through the same xcrun; that is serve-sim's, not ours.
    assert.deepEqual(calls().filter((c) => c && !c.startsWith('simctl list')), [
      'simctl spawn fake-udid notifyutil -g com.apple.coredevice.dtuhidd.active',
      'simctl spawn fake-udid notifyutil -s com.apple.coredevice.dtuhidd.active 0',
      'simctl spawn fake-udid launchctl kickstart -k system/com.apple.backboardd',
      'simctl bootstatus fake-udid -b',
    ]);
    assert.equal(sim.port, 0, 'serve-sim is attached again');
    assert.equal(inputCut('com.apple.coredevice.dtuhidd.active 1\n'), true);
    assert.equal(inputCut('com.apple.coredevice.dtuhidd.active 0'), false);
  } finally {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  }
});
