// avec start hands the daemon to launchd and avec stop takes it back, with a scratch home and a stand-in launchctl:
// the owner's own LaunchAgents and launchd are never touched.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { agentSpecFor, launchAgentPlist, restartDelay, RESTART_WINDOW_MS } from '../src/launch-agent.ts';
import { DEFAULT_LABEL, launchctlBinary, launchLabel, realAvecHome } from '../../daemon/src/launch-label.ts';
import { fakeLaunchctl } from './fixtures/launchctl.ts';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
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
  assert.doesNotMatch(plist, /AVEC_LAUNCH_LABEL/);
});

test('only the owner\'s own data folder on 4747 gets Avec\'s own label; any other folder or port gets one of its own', () => {
  const real = join(userInfo().homedir, 'Library', 'Application Support', 'Avec');
  assert.equal(realAvecHome(), real);
  assert.equal(launchLabel(real, 4747), DEFAULT_LABEL);
  assert.equal(launchLabel(real + '/', 4747), DEFAULT_LABEL);
  assert.equal(launchLabel(real.toUpperCase(), 4747), DEFAULT_LABEL, 'a case variant is the same folder');
  assert.equal(launchLabel(real.replace('Application Support', 'application support'), 4747), DEFAULT_LABEL);
  const other = launchLabel('/tmp/avec-x', 4747);
  assert.match(other, /^dev\.avec\.daemon\.[0-9a-f]{10}$/);
  assert.notEqual(launchLabel(real, 4748), DEFAULT_LABEL, 'another port is another daemon');
  assert.notEqual(launchLabel('/tmp/avec-y', 4747), other);
  assert.equal(launchLabel('/tmp/avec-x', 4747), other, 'the same folder and port, the same label');
  // A scratch HOME does not make a scratch folder look like the owner's: the real one comes from the account.
  const before = process.env.HOME;
  process.env.HOME = '/tmp/scratch-home';
  try { assert.notEqual(launchLabel('/tmp/scratch-home/Library/Application Support/Avec', 4747), DEFAULT_LABEL); } finally { process.env.HOME = before; }
});

test('under the test guard the real launchctl is refused, and a stand-in is used', () => {
  assert.throws(() => launchctlBinary({ AVEC_TEST_GUARD: '1' }), /real launchctl/);
  assert.throws(() => launchctlBinary({ AVEC_TEST_GUARD: '1', AVEC_LAUNCHCTL: '/bin/launchctl' }), /real launchctl/);
  assert.throws(() => launchctlBinary({ NODE_TEST_CONTEXT: 'child' }), /real launchctl/);
  assert.equal(launchctlBinary({ AVEC_TEST_GUARD: '1', AVEC_LAUNCHCTL: '/tmp/fake/launchctl' }), '/tmp/fake/launchctl');
  assert.equal(launchctlBinary({}), '/bin/launchctl', 'outside tests, launchd\'s own');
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
  const home = join(scratch, 'home'), avec = join(scratch, 'avec');
  mkdirSync(home);
  const fake = fakeLaunchctl(scratch), launchd = fake.state, calls = fake.calls;
  const port = await freePort();
  const label = launchLabel(avec, port);
  assert.notEqual(label, DEFAULT_LABEL);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, AVEC_HOME: avec, AVEC_PORT: String(port), AVEC_NO_UPDATE_CHECK: '1', ...fake.env };
  delete env.AVEC_DAEMON; delete env.XPC_SERVICE_NAME;
  const avecRun = async (...args: string[]) => (await run(process.execPath, [cli, ...args], { env })).stdout;
  const health = () => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json() as Promise<{ keptAlive?: boolean; pid: number }>, () => undefined);
  const plist = join(home, 'Library', 'LaunchAgents', `${label}.plist`);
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
    assert.ok(text.includes(`<key>Label</key><string>${label}</string>`));
    assert.ok(calls().every((c) => !c.includes(`/${DEFAULT_LABEL} `) && !c.endsWith(`/${DEFAULT_LABEL}`)), 'never Avec\'s own label');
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
    assert.equal(existsSync(join(launchd, `${label}.json`)), false, 'nothing left loaded');
    assert.match(await avecRun('status'), /Not running\.\nNot kept running\. avec start runs it/);
  } finally {
    // Never leave a daemon behind.
    for (const file of [`${label}.json`]) {
      try { process.kill(JSON.parse(readFileSync(join(launchd, file), 'utf8')).pid, 'SIGKILL'); } catch { /* None. */ }
    }
    try { process.kill(Number(readFileSync(join(avec, 'daemon.pid'), 'utf8')), 'SIGKILL'); } catch { /* None. */ }
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('an install on another folder or port loses the old dev.avec.daemon job it had, and never one serving anything else', { timeout: 60_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'avec-agent-old-'));
  const home = join(scratch, 'home'), avec = join(scratch, 'avec'), agents = join(home, 'Library', 'LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const fake = fakeLaunchctl(scratch);
  const port = await freePort();
  const old = join(agents, `${DEFAULT_LABEL}.plist`);
  const oldFor = (folder: string) => launchAgentPlist({ node: '/x/node', script: '/x/main.ts', home: folder, port, path: '/usr/bin' }).replace(/<key>Label<\/key><string>[^<]*<\/string>/, `<key>Label</key><string>${DEFAULT_LABEL}</string>`);
  const env: NodeJS.ProcessEnv = { ...process.env, ...fake.env, HOME: home, AVEC_HOME: avec, AVEC_PORT: String(port), AVEC_NO_UPDATE_CHECK: '1' };
  delete env.AVEC_DAEMON; delete env.XPC_SERVICE_NAME;
  const avecRun = async (...args: string[]) => (await run(process.execPath, [cli, ...args], { env })).stdout;
  const { writeFileSync } = await import('node:fs');
  try {
    // One serving another folder stays.
    writeFileSync(old, oldFor(join(scratch, 'elsewhere')));
    await avecRun('start');
    assert.equal(existsSync(old), true, 'not this install\'s: left alone');
    assert.ok(!fake.calls().some((c) => c.endsWith(`/${DEFAULT_LABEL}`)));
    await avecRun('stop');
    assert.equal(existsSync(old), true);
    // One serving this folder and port is this install's old job: unloaded and removed.
    writeFileSync(old, oldFor(avec));
    await avecRun('start');
    assert.equal(existsSync(old), false);
    assert.ok(fake.calls().some((c) => c === `bootout gui/${process.getuid!()}/${DEFAULT_LABEL}`));
    assert.ok(existsSync(join(agents, `${launchLabel(avec, port)}.plist`)), 'and its own is in place');
    await avecRun('stop');
  } finally {
    for (const file of existsSync(fake.state) ? (await import('node:fs')).readdirSync(fake.state).filter((f) => f.endsWith('.json')) : []) {
      try { process.kill(JSON.parse(readFileSync(join(fake.state, file), 'utf8')).pid, 'SIGKILL'); } catch { /* None. */ }
    }
    try { process.kill(Number(readFileSync(join(avec, 'daemon.pid'), 'utf8')), 'SIGKILL'); } catch { /* None. */ }
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('the plugin starts only the owner\'s own job, under the label launchLabel gives the owner\'s own folder on 4747', async () => {
  const text = readFileSync(fileURLToPath(new URL('../../plugin/hooks/register.mjs', import.meta.url)), 'utf8');
  assert.equal(/export const LAUNCH_AGENT = '([^']+)'/.exec(text)?.[1], launchLabel(realAvecHome(), 4747));
  assert.match(text, /const BASE = 'http:\/\/127\.0\.0\.1:4747'/);
  assert.match(text, /AVEC_PORT: '4747'/);
  assert.match(text, /\/Library\/Application Support\/Avec`/);
});
