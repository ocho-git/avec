// A stop on purpose sticks, an update holds Avec for its run, and two daemons started at once open the store once.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hold, held, lockDaemon, release, UPDATE_HOLD_MS } from '../src/hold.ts';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const run = promisify(execFile);
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });

test('a hold says why, an update hold lapses, and a release clears it', () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-hold-'));
  try {
    assert.equal(held(home), undefined);
    hold(home, 'stopped');
    assert.equal(held(home), 'stopped');
    hold(home, 'updating');
    assert.equal(held(home), 'updating');
    assert.equal(held(home, Date.now() + UPDATE_HOLD_MS + 1), undefined, 'a crashed update does not keep Avec down');
    release(home);
    assert.equal(held(home), undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the daemon lock is taken once, and taken over from a process that is gone', () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-lock-'));
  try {
    const unlock = lockDaemon(home);
    assert.ok(unlock);
    assert.equal(lockDaemon(home, process.pid + 1), false, 'a live holder keeps it');
    unlock();
    assert.equal(existsSync(join(home, 'daemon.lock')), false);
    writeFileSync(join(home, 'daemon.lock'), '999999');
    const again = lockDaemon(home);
    assert.ok(again, 'a stale lock is taken over');
    again();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('avec stop leaves a hold that avec start lifts; two daemons started at once leave one running', { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-stop-'));
  const port = await freePort();
  // A scratch HOME too: nothing here may reach the owner's own LaunchAgents.
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, AVEC_HOME: home, AVEC_PORT: String(port), AVEC_NO_UPDATE_CHECK: '1' };
  delete env.AVEC_DAEMON;
  const daemons: ReturnType<typeof spawn>[] = [];
  try {
    const stopped = await run(process.execPath, [cli, 'stop'], { env });
    assert.match(stopped.stdout, /stays off until avec start/);
    assert.equal(JSON.parse(readFileSync(join(home, 'held'), 'utf8')).why, 'stopped');
    // Two daemons at once: one opens the store and serves, the other leaves before opening anything.
    daemons.push(...[0, 1].map(() => spawn(process.execPath, [cli, 'daemon'], { env, stdio: ['ignore', 'pipe', 'pipe'] })));
    const out = daemons.map((d) => { let text = ''; d.stdout!.on('data', (b) => { text += b; }); return () => text; });
    // `close`, not `exit`: a process can exit before what it wrote is read, and its line is what is checked.
    const exited = daemons.map((d) => new Promise<number | null>((r) => d.on('close', (code) => r(code))));
    const first = await Promise.race(exited.map((p, i) => p.then(() => i)));
    assert.match(out[first]!(), /another avec daemon is starting or running; this one leaves/);
    // The other one serves once it has started, however long a busy Mac takes; it is not given a fixed few seconds.
    const other = daemons[1 - first]!;
    let up = false;
    while (!up && other.exitCode === null) { up = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(up, `the other one serves: ${out[1 - first]!()}`);
    const started = await run(process.execPath, [cli, 'start', '--no-keep-alive'], { env });
    assert.match(started.stdout, /already running/);
    assert.equal(existsSync(join(home, 'held')), false, 'a start on purpose lifts the hold');
    await run(process.execPath, [cli, 'stop'], { env });
    await Promise.all(exited);
  } finally {
    for (const d of daemons) if (d.exitCode === null) d.kill(); // Never leave a daemon behind.
    rmSync(home, { recursive: true, force: true });
  }
});
