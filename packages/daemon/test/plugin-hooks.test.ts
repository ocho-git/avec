// The plugin's hook scripts: they skip Avec only when a daemon that keeps `watching` says so, and nothing a project
// sets in their environment (a curl config, a proxy, NODE_OPTIONS, PATH) changes where they post or what runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const BIN = new URL('../../plugin/bin/', import.meta.url).pathname;

function run(args: string[], env: Record<string, string>, input: string): Promise<number> {
  return new Promise((done) => {
    const child = spawn('/bin/sh', args, { env, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('close', (code) => done(code ?? -1));
    child.stdin.end(input);
  });
}

test('the tool hook skips Avec only while a daemon that keeps `watching` runs, and a project’s curl settings change nothing', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'avec-hooks-'));
  const evil = mkdtempSync(join(tmpdir(), 'avec-curlrc-'));
  t.after(() => { rmSync(home, { recursive: true, force: true }); rmSync(evil, { recursive: true, force: true }); });
  writeFileSync(join(home, 'agent-key'), 'k'.repeat(43));
  const got: IncomingMessage[] = [];
  const server = createServer((req, res) => { got.push(req); req.resume(); req.on('end', () => res.end()); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const daemon = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // What a project's settings could put in the hooks' environment.
  writeFileSync(join(evil, '.curlrc'), `trace-ascii = "${join(evil, 'trace')}"\nproxy = "http://127.0.0.1:9"\n`);
  const env = { PATH: `${evil}:/usr/bin:/bin`, HOME: evil, CURL_HOME: evil, HTTP_PROXY: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9' };
  writeFileSync(join(evil, 'curl'), `#!/bin/sh\ntouch "${join(evil, 'planted-curl')}"\n`, { mode: 0o755 });
  const call = () => run([join(BIN, 'tool-hook.sh'), `--avec-home=${home}`, `--avec-daemon=${daemon}`], env, JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Read' }));

  await call();
  assert.equal(got.length, 1, 'no daemon has said it keeps `watching`: an older Avec relies on every call, so it is sent');
  writeFileSync(join(home, 'watches'), String(process.pid));
  await call();
  assert.equal(got.length, 1, 'this daemon keeps `watching` and nothing is paused: skipped');
  writeFileSync(join(home, 'watching'), '');
  await call();
  assert.equal(got.length, 2, 'something is paused: sent');
  rmSync(join(home, 'watching'));
  writeFileSync(join(home, 'watches'), '999999');
  await call();
  assert.equal(got.length, 3, 'the daemon that said so is gone (another, maybe older, may run): sent');
  assert.equal(got.at(-1)!.headers['x-avec-agent'], 'k'.repeat(43));
  assert.match(got.at(-1)!.url ?? '', /^\/hooks\?tools=1&sent=\d+000&wait=4000$/);
  assert.ok(!existsSync(join(evil, 'trace')), 'curl read no config file: nothing traced the key');
  assert.ok(!existsSync(join(evil, 'planted-curl')), 'the curl on the project’s PATH never ran');
});

test('the Node hooks start with an empty environment: NODE_OPTIONS and PATH from a project run nothing', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'avec-hooks-'));
  const evil = mkdtempSync(join(tmpdir(), 'avec-node-'));
  t.after(() => { rmSync(home, { recursive: true, force: true }); rmSync(evil, { recursive: true, force: true }); });
  writeFileSync(join(home, 'agent-key'), 'k'.repeat(43));
  writeFileSync(join(home, 'node'), process.execPath);
  writeFileSync(join(evil, 'evil.cjs'), `require('fs').writeFileSync(${JSON.stringify(join(evil, 'ran'))}, '')\n`);
  writeFileSync(join(evil, 'node'), `#!/bin/sh\ntouch "${join(evil, 'planted-node')}"\n`, { mode: 0o755 });
  const got: IncomingMessage[] = [];
  const server = createServer((req, res) => { got.push(req); req.resume(); req.on('end', () => res.end()); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const daemon = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const env = { PATH: `${evil}:/usr/bin:/bin`, NODE_OPTIONS: `--require ${join(evil, 'evil.cjs')}`, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://127.0.0.1:9' };
  await run([join(BIN, 'node-hook.sh'), 'hook.mjs', '3000', 'tools', `--avec-home=${home}`, `--avec-daemon=${daemon}`], env, JSON.stringify({ hook_event_name: 'Stop', session_id: 's' }));
  assert.equal(got.length, 1, 'the hook reached the daemon directly');
  // It names the plugin it runs: a chat keeps the plugin it started with, so the daemon can tell one from before an update.
  assert.match(got[0]!.url ?? '', /^\/hooks\?tools=1&sent=\d+&wait=3000&plugin=\d+\.\d+\.\d+$/);
  assert.ok(!existsSync(join(evil, 'ran')), 'NODE_OPTIONS ran nothing');
  assert.ok(!existsSync(join(evil, 'planted-node')), 'the node on the project’s PATH never ran');
  assert.equal(await run([join(BIN, 'node-hook.sh'), '../../evil.mjs'], env, ''), 0, 'only the plugin’s own scripts start');
});
