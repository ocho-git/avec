// A stand-in launchctl for a test (see fake-launchctl.mjs): its path goes in AVEC_LAUNCHCTL, its state stays in the
// test's scratch folder, and `calls` lists what it was asked.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fake = fileURLToPath(new URL('./fake-launchctl.mjs', import.meta.url));

export function fakeLaunchctl(scratch: string): { bin: string; state: string; env: Record<string, string>; calls: () => string[] } {
  const dir = join(scratch, 'fake-launchctl');
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'launchctl');
  const state = join(dir, 'launchd');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(bin, 0o755);
  const calls = () => { try { return readFileSync(join(state, 'calls'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  return { bin, state, env: { AVEC_LAUNCHCTL: bin, FAKE_LAUNCHD: state, AVEC_TEST_GUARD: '1' }, calls };
}
