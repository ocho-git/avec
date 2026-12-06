// avec capture uses the simulator this checkout last used, and avec open --no-start runs none of the project's commands.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const UDID = '11111111-2222-3333-4444-555555555555';

test('capture without an id uses the stored simulator; open --no-start starts no web preview', async (t) => {
  const seen: { url: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      seen.push({ url: req.url!, body });
      const answer = req.url === '/health' ? { ok: true } : req.url === '/lanes' ? { id: 'lane_one', title: 'One', branch: 'main', platform: 'ios', platforms: ['ios', 'web'] } : req.url === '/capture' ? { frames: 3, seconds: 9, problems: [] } : req.url === '/open/code' ? { code: 'c'.repeat(22) } : {};
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const home = mkdtempSync(join(tmpdir(), 'avec-capture-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'owner-key'), 'k'.repeat(43) + '\n', { mode: 0o600 });
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ devices: { lane_one: UDID } }));
  const env: NodeJS.ProcessEnv = { ...process.env, AVEC_HOME: home, AVEC_DAEMON: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  delete env.AVEC_PORT;
  const captured = await promisify(execFile)(process.execPath, [cli, 'capture'], { env });
  assert.equal(JSON.parse(seen.find((s) => s.url === '/capture')!.body).device, UDID);
  assert.match(captured.stdout, /3 screens taken in 9 s/);
  seen.length = 0;
  await promisify(execFile)(process.execPath, [cli, 'open', '--no-browser', '--no-start'], { env });
  assert.ok(seen.some((s) => s.url === '/lanes'));
  assert.ok(!seen.some((s) => s.url.includes('/web')), 'no web preview was started');
});

test('--help after a command prints its help and runs nothing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-help-'));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, AVEC_HOME: home, AVEC_PORT: '1' };
    delete env.AVEC_DAEMON;
    for (const command of ['stop', 'update', 'setup', 'capture']) {
      const { stdout } = await promisify(execFile)(process.execPath, [cli, command, '--help'], { env });
      assert.match(stdout, new RegExp(`^avec ${command}\\b`));
    }
    const { existsSync } = await import('node:fs');
    assert.equal(existsSync(join(home, 'held')), false, 'stop --help did not stop anything');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('avec open in a new project says its first build waits, and starts nothing', async (t) => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url!);
    const answer = req.url === '/health' ? { ok: true } : req.url === '/lanes' ? { id: 'lane_new', title: 'New', branch: 'main', platform: 'web', platforms: ['web'], firstBuildWaits: true } : req.url === '/open/code' ? { code: 'c'.repeat(22) } : {};
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const home = mkdtempSync(join(tmpdir(), 'avec-gate-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'owner-key'), 'k'.repeat(43) + '\n', { mode: 0o600 });
  const env: NodeJS.ProcessEnv = { ...process.env, AVEC_HOME: home, AVEC_DAEMON: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  delete env.AVEC_PORT;
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'open', '--no-browser'], { env });
  assert.match(stdout, /Its first build waits for your yes on the canvas, in your own browser\./);
  assert.ok(!seen.some((u) => u.includes('/web')), 'no web preview was started');
});
