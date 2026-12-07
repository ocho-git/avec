// avec start hands the daemon to launchd and avec stop takes it back, with a scratch home and a stand-in launchctl:
// the owner's own LaunchAgents and launchd are never touched.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { agentSpecFor, launchAgentPlist, restartDelay, RESTART_WINDOW_MS } from '../src/launch-agent.ts';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const fake = fileURLToPath(new URL('./fixtures/fake-launchctl.mjs', import.meta.url));
const run = promisify(execFile);
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });

test('the LaunchAgent runs a release by its current link and source by the checkout, and keeps a crash running', () => {
  const rest = { home: '/Users/a/Library/Application Support/Avec', port: 4747, path: '/usr/bin:/bin' };
  const release = agentSpecFor({ kind: 'release', prefix: '/Users/a/.local/share/avec' }, { node: '/x/node', script: '/x/main.ts' }, rest);
  assert.equal(release.node, '/Users/a/.local/share/avec/current/bin/node', 'an update or rollback moves current, never this path');
  assert.equal(release.script, '/Users/a/.local/share/avec/current/packages/cli/src/main.ts');
  const source = agentSpecFor({ kind: 'source' }, { node: '/opt/homebrew/bin/node', script: '/Users/a/Developer/avec/packages/cli/src/main.ts' }, rest);
  assert.deepEqual([source.node, source.script], ['/opt/homebrew/bin/node', '/Users/a/Developer/avec/packages/cli/src/main.ts']);
  const plist = launchAgentPlist({ ...source, script: '/Users/a/Dev & Co/<avec>/main.ts' });
  assert.match(plist, /<string>\/Users\/a\/Dev &amp; Co\/&lt;avec&gt;\/main\.ts<\/string>\s*<string>daemon<\/string>/);
  assert.match(plist, /<key>KeepAlive<\/key><dict><key>SuccessfulExit<\/key><false\/><\/dict>/, 'a clean stop stays stopped; a crash is started again');
  assert.match(plist, /<key>ThrottleInterval<\/key><integer>10<\/integer>/);
  assert.match(plist, /<key>StandardErrorPath<\/key><string>\/Users\/a\/Library\/Application Support\/Avec\/daemon\.log<\/string>/);
  assert.match(plist, /<key>AVEC_PORT<\/key><string>4747<\/string>/);
  assert.doesNotMatch(plist, /AVEC_LAUNCH_LABEL/, 'the label is Avec\'s own unless a test names another');
});

test('a daemon launchd keeps starting waits longer each time, at most five minutes', () => {
  const now = 1_000_000_000;
  let starts: number[] = [];
  const delays: number[] = [];
  for (let i = 0; i < 9; i++) { const next = restartDelay(starts, now + i * 1000); starts = next.starts; delays.push(next.delayMs / 1000); }
  assert.deepEqual(delays, [0, 0, 0, 10, 20, 40, 80, 160, 300]);
  assert.equal(restartDelay(starts, now + RESTART_WINDOW_MS + 10_000).delayMs, 0, 'starts older than ten minutes are forgotten');
});

test('avec start installs the LaunchAgent and launchd runs Avec; status says so; avec stop removes it', { timeout: 60_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'avec-agent-'));
  const home = join(scratch, 'home'), avec = join(scratch, 'avec'), bin = join(scratch, 'bin'), launchd = join(scratch, 'launchd');
  mkdirSync(home); mkdirSync(bin);
  writeFileSync(join(bin, 'launchctl'), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(join(bin, 'launchctl'), 0o755);
  const port = await freePort();
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, AVEC_HOME: avec, AVEC_PORT: String(port), AVEC_NO_UPDATE_CHECK: '1', FAKE_LAUNCHD: launchd, PATH: `${bin}:${process.env.PATH}` };
  delete env.AVEC_DAEMON; delete env.AVEC_LAUNCH_LABEL; delete env.XPC_SERVICE_NAME;
  const avecRun = async (...args: string[]) => (await run(process.execPath, [cli, ...args], { env })).stdout;
  const health = () => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json() as Promise<{ keptAlive?: boolean; pid: number }>, () => undefined);
  const plist = join(home, 'Library', 'LaunchAgents', 'dev.avec.daemon.plist');
  const calls = () => { try { return readFileSync(join(launchd, 'calls'), 'utf8').trim().split('\n'); } catch { return []; } };
  try {
    // Started by hand first, as before: no LaunchAgent.
    assert.match(await avecRun('start', '--no-keep-alive'), /Avec is running/);
    assert.equal(existsSync(plist), false);
    assert.equal((await health())?.keptAlive, undefined);
    assert.match(await avecRun('status'), /Not kept running\. avec start hands it to launchd\./);
    // avec start: the one started by hand gives way to the one launchd runs.
    const started = await avecRun('start');
    assert.match(started, /launchd now keeps it running/);
    const text = readFileSync(plist, 'utf8');
    assert.ok(text.includes(`<string>${cli}</string>`), 'from source it runs this checkout\'s CLI');
    assert.ok(text.includes(`<key>AVEC_HOME</key><string>${avec}</string>`));
    assert.equal((await health())?.keptAlive, true);
    assert.match(await avecRun('status'), /Kept running: launchd starts it at login/);
    // Again: nothing to change, nothing restarted.
    const before = calls().length, pid = (await health())!.pid;
    assert.match(await avecRun('start'), /already running/);
    assert.equal(calls().length, before);
    assert.equal((await health())!.pid, pid);
    // avec stop: stopped, unloaded and removed, so nothing starts it at login.
    assert.match(await avecRun('stop'), /Stopped\. Avec stays off until avec start\./);
    assert.equal(existsSync(plist), false);
    assert.equal(await health(), undefined);
    assert.ok(calls().some((c) => c.startsWith('bootout')));
    assert.equal(existsSync(join(launchd, 'dev.avec.daemon.json')), false, 'nothing left loaded');
    assert.match(await avecRun('status'), /Not running\.\nNot kept running\. avec start runs it/);
  } finally {
    // Never leave a daemon behind.
    for (const file of ['dev.avec.daemon.json']) {
      try { process.kill(JSON.parse(readFileSync(join(launchd, file), 'utf8')).pid, 'SIGKILL'); } catch { /* None. */ }
    }
    try { process.kill(Number(readFileSync(join(avec, 'daemon.pid'), 'utf8')), 'SIGKILL'); } catch { /* None. */ }
    rmSync(scratch, { recursive: true, force: true });
  }
});
