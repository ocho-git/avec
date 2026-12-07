// The real launchd round trip, by hand only (never part of npm test): `node scripts/launchd-round-trip.mjs`.
// A scratch home, data folder and port, so the job gets a label of its own (see launchLabel) and the owner's own
// dev.avec.daemon is never loaded, started or stopped. It checks that launchd runs Avec, starts it again after a
// crash, and that avec stop unloads and removes the job.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LABEL, launchLabel } from '../packages/daemon/src/launch-label.ts';

if (process.env.AVEC_TEST_GUARD || process.env.NODE_TEST_CONTEXT) { console.error('This script uses the real launchd: run it by hand, not from the tests.'); process.exit(1); }
const cli = fileURLToPath(new URL('../packages/cli/src/main.ts', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'avec-round-trip-'));
const home = join(scratch, 'home'), avec = join(scratch, 'avec');
const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const label = launchLabel(avec, port);
if (label === DEFAULT_LABEL) throw new Error('Refusing: that would be the owner\'s own label.');
const env = { ...process.env, HOME: home, AVEC_HOME: avec, AVEC_PORT: String(port), AVEC_NO_UPDATE_CHECK: '1', AVEC_LAUNCHCTL: '/bin/launchctl' };
for (const k of ['AVEC_DAEMON', 'XPC_SERVICE_NAME']) delete env[k];
const avecRun = (...args) => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
const health = () => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json(), () => undefined);
const until = async (ok, seconds) => { for (let i = 0; i < seconds * 4; i++) { if (await ok()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };
const step = (ok, line) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`); if (!ok) process.exitCode = 1; };
try {
  console.log(`Label ${label}, port ${port}, scratch ${scratch}`);
  avecRun('start');
  step((await health())?.keptAlive === true, 'avec start: launchd runs Avec');
  const pid = (await health()).pid;
  process.kill(pid, 'SIGKILL');
  step(await until(async () => { const h = await health(); return h && h.pid !== pid; }, 30), 'after a crash launchd starts it again');
  avecRun('stop');
  step(await until(async () => !(await health()), 15), 'avec stop: stopped');
  step(spawnSync('/bin/launchctl', ['print', `gui/${process.getuid()}/${label}`], { stdio: 'ignore' }).status !== 0, 'and the job is unloaded');
} finally {
  spawnSync('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { stdio: 'ignore' });
  try { process.kill(Number(readFileSync(join(avec, 'daemon.pid'), 'utf8')), 'SIGKILL'); } catch { /* None. */ }
  rmSync(scratch, { recursive: true, force: true });
}
