// settings.json is edited by hand: what it leaves out gets its default.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSettings } from '../src/server.ts';

test('a settings file without devices, or with something odd there, gets the default', () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-settings-'));
  try {
    const file = join(dir, 'settings.json');
    assert.deepEqual(readSettings(file), { devices: {} }, 'no file at all');
    writeFileSync(file, JSON.stringify({ keepStillsDays: 30 }));
    assert.deepEqual(readSettings(file), { keepStillsDays: 30, devices: {} });
    writeFileSync(file, JSON.stringify({ devices: ['x'], takeModel: 'm' }));
    assert.deepEqual(readSettings(file), { devices: {}, takeModel: 'm' });
    writeFileSync(file, JSON.stringify({ devices: { lane_a: 'UDID', lane_b: 3 } }));
    assert.deepEqual(readSettings(file).devices, { lane_a: 'UDID' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty or malformed settings file gives the defaults, and a malformed one is kept beside', async () => {
  const { existsSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'avec-settings-'));
  try {
    const file = join(dir, 'settings.json');
    writeFileSync(file, '');
    assert.deepEqual(readSettings(file), { devices: {} });
    writeFileSync(file, '{ "devices": ');
    const errors: string[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => void errors.push(a.join(' '));
    try { assert.deepEqual(readSettings(file), { devices: {} }); } finally { console.error = original; }
    assert.ok(existsSync(`${file}.broken`), 'kept as settings.json.broken');
    assert.match(errors[0] ?? '', /not valid JSON/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
