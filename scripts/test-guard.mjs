// Loaded before every test run (npm test, test:quick, test:hold): tests never reach the owner's own Avec.
// - Refuses to run when AVEC_HOME is the owner's own data folder.
// - Gives every test, and everything a test starts, a scratch AVEC_HOME unless the test names one.
// - Turns the test guard on, so the real launchctl is refused (see launchctlBinary): a test that would load, start or
//   stop a LaunchAgent must use a stand-in through AVEC_LAUNCHCTL.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRealAvecHome } from '../packages/daemon/src/launch-label.ts';

if (process.env.AVEC_HOME && isRealAvecHome(process.env.AVEC_HOME)) {
  console.error(`Refusing to run the tests: AVEC_HOME is your own data folder (${process.env.AVEC_HOME}).`);
  process.exit(1);
}
process.env.AVEC_HOME ||= mkdtempSync(join(tmpdir(), 'avec-test-home-'));
process.env.AVEC_TEST_GUARD = '1';
// Rounds start at once in tests: a build the developer runs meanwhile must not hold them (yielding.ts). Tests of
// giving way, and the benchmark's own daemon, turn it back on.
process.env.AVEC_YIELD ??= 'off';
