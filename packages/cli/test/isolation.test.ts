// A canary for the tests themselves: the CLI's commands that reach launchd, Claude Code, Codex or the release key run
// with HOME pointed at a canary folder, and nothing of the owner's own changes: not the owner's LaunchAgents, not
// Avec's own label in launchd, not the owner's data folder, Claude or Codex settings, or release key folder.
// Only stat is used on the owner's own folders: nothing here writes there.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_LABEL, isRealAvecHome, launchLabel, realAvecHome } from '../../daemon/src/launch-label.ts';
import { fakeLaunchctl } from './fixtures/launchctl.ts';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const run = promisify(execFile);
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });

/** What the owner's own folders hold that a stray test would change: names and times, by stat alone. */
function ownerSnapshot(): Record<string, string> {
  const real = userInfo().homedir;
  const out: Record<string, string> = {};
  const note = (path: string) => { try { out[path] = String(statSync(path).mtimeMs); } catch { out[path] = 'none'; } };
  const agents = join(real, 'Library', 'LaunchAgents');
  try { for (const name of readdirSync(agents)) if (name.startsWith('dev.avec')) note(join(agents, name)); } catch { /* None. */ }
  for (const file of ['held', 'daemon.pid', 'launchd-starts.json', 'address', 'owner.key']) note(join(realAvecHome(), file));
  try { for (const name of readdirSync(join(real, '.avec-release'))) note(join(real, '.avec-release', name)); } catch { note(join(real, '.avec-release')); }
  for (const file of ['.claude/settings.json', '.claude/plugins/installed_plugins.json', '.claude/plugins/known_marketplaces.json', '.codex/config.toml']) note(join(real, file));
  return out;
}

test('the test run never names the owner\'s own data folder', () => {
  assert.ok(process.env.AVEC_HOME, 'scripts/test-guard.mjs gives every test a scratch AVEC_HOME');
  assert.equal(isRealAvecHome(process.env.AVEC_HOME!), false);
  assert.equal(process.env.AVEC_TEST_GUARD, '1', 'and turns the guard on');
});

test('with HOME at a canary, start, status, setup, update, rollback and stop touch nothing of the owner\'s', { timeout: 120_000 }, async () => {
  const before = ownerSnapshot();
  const canary = mkdtempSync(join(tmpdir(), 'avec-canary-'));
  const home = join(canary, 'home'), avec = join(home, 'Library', 'Application Support', 'Avec'), bin = join(canary, 'bin');
  mkdirSync(home, { recursive: true }); mkdirSync(bin);
  // Claude Code and Codex are stand-ins that note what they were asked.
  for (const name of ['claude', 'codex']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${join(canary, 'agents.log')}"\nexit 0\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const launchd = fakeLaunchctl(canary);
  const port = await freePort();
  // AVEC_HOME is the canary's default place, exactly as the owner's is in theirs: it still gets a label of its own.
  const env: NodeJS.ProcessEnv = { ...process.env, ...launchd.env, HOME: home, AVEC_HOME: avec, AVEC_PORT: String(port), AVEC_NO_UPDATE_CHECK: '1', PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex') };
  for (const k of ['AVEC_DAEMON', 'XPC_SERVICE_NAME', 'CLAUDECODE', 'CODEX_THREAD_ID', 'AVEC_RELEASES']) delete env[k];
  const avecRun = (...args: string[]) => run(process.execPath, [cli, ...args], { env, cwd: canary }).then((r) => r.stdout, (e) => String(e.stdout ?? '') + String(e.stderr ?? ''));
  const label = launchLabel(avec, port);
  try {
    assert.notEqual(label, DEFAULT_LABEL);
    await avecRun('start');
    await avecRun('status');
    await avecRun('setup', 'claude', '--no-project');
    await avecRun('update');
    await avecRun('rollback');
    await avecRun('stop');
    assert.ok(launchd.calls().length > 0, 'launchd was reached, through the stand-in');
    for (const call of launchd.calls()) {
      assert.ok(!call.split(' ').some((a) => a.endsWith(`/${DEFAULT_LABEL}`)), `never Avec's own label: ${call}`);
      assert.ok(!call.includes(join(userInfo().homedir, 'Library', 'LaunchAgents')), `never the owner's LaunchAgents: ${call}`);
    }
    assert.ok(launchd.calls().some((c) => c.includes(join(home, 'Library', 'LaunchAgents', `${label}.plist`))), 'the LaunchAgent was the canary\'s');
    assert.ok(existsSync(join(canary, 'agents.log')) && readFileSync(join(canary, 'agents.log'), 'utf8').includes('claude plugin'), 'Claude Code was the stand-in');
  } finally {
    for (const file of readdirSync(launchd.state).filter((f) => f.endsWith('.json'))) {
      try { process.kill(JSON.parse(readFileSync(join(launchd.state, file), 'utf8')).pid, 'SIGKILL'); } catch { /* None. */ }
    }
    try { process.kill(Number(readFileSync(join(avec, 'daemon.pid'), 'utf8')), 'SIGKILL'); } catch { /* None. */ }
    rmSync(canary, { recursive: true, force: true });
  }
  assert.deepEqual(ownerSnapshot(), before, 'nothing of the owner\'s changed');
});

test('a test that would start Avec under launchd without the stand-in fails loudly, before launchd is reached', { timeout: 60_000 }, async () => {
  const canary = mkdtempSync(join(tmpdir(), 'avec-canary-'));
  const home = join(canary, 'home'), avec = join(canary, 'avec');
  mkdirSync(home);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, AVEC_HOME: avec, AVEC_PORT: String(await freePort()), AVEC_NO_UPDATE_CHECK: '1', AVEC_TEST_GUARD: '1' };
  for (const k of ['AVEC_DAEMON', 'XPC_SERVICE_NAME', 'AVEC_LAUNCHCTL']) delete env[k];
  try {
    const failed = await run(process.execPath, [cli, 'start'], { env }).then(() => undefined, (e) => String(e.stderr));
    assert.match(failed ?? 'it started', /A test tried to run the real launchctl/);
    assert.equal(existsSync(join(home, 'Library', 'LaunchAgents')), false, 'and no LaunchAgent was written first');
  } finally {
    try { process.kill(Number(readFileSync(join(avec, 'daemon.pid'), 'utf8')), 'SIGKILL'); } catch { /* None. */ }
    rmSync(canary, { recursive: true, force: true });
  }
});
