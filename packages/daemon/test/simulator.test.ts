// A `simctl` call that hangs is stopped instead of holding the simulator's queue for good.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Simulator, simctlTimeout } from '../src/capture/simulator.ts';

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
