// The hot-reload library of an older Xcode or older sources goes once a newer one is built; nothing else in its folder does.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pruneLibraries } from '../src/capture/hot-library.ts';

test('old libraries are removed; the newest two, one still building and anything else are kept', () => {
  const folder = mkdtempSync(join(tmpdir(), 'avec-hot-reload-'));
  try {
    const names = ['26.0-0123456789ab', '26.1-0123456789ab', '27.0-aaaaaaaaaaaa', '27.0-bbbbbbbbbbbb', '27.0-cccccccccccc.building', 'notes'];
    names.forEach((name, n) => { mkdirSync(join(folder, name)); utimesSync(join(folder, name), 1000 + n, 1000 + n); });
    writeFileSync(join(folder, 'README'), '');
    assert.deepEqual(pruneLibraries(folder, '27.0-bbbbbbbbbbbb').sort(), ['26.0-0123456789ab', '26.1-0123456789ab'], 'all but the newest two');
    for (const kept of ['27.0-aaaaaaaaaaaa', '27.0-bbbbbbbbbbbb', '27.0-cccccccccccc.building', 'notes', 'README']) assert.ok(existsSync(join(folder, kept)), kept);
    assert.deepEqual(pruneLibraries(join(folder, 'missing'), 'x'), []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
