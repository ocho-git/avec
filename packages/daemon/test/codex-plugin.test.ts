import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PLUGIN_DIR } from '../src/wake.ts';

test('installed Codex plugin starts with literal args, reads context and builds the explicit checkout', { timeout: 10_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec plugin '));
  // A data folder of its own, with a stand-in agent key: the real one is never read.
  const home = mkdtempSync(join(tmpdir(), 'avec-plugin-home-'));
  const key = 'a'.repeat(43);
  writeFileSync(join(home, 'agent-key'), key + '\n', { mode: 0o600 });
  const requests: { url: string; body: unknown }[] = [];
  const keys: unknown[] = [];
  let knownLane: string | undefined;
  const http = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    requests.push({ url: req.url!, body: body ? JSON.parse(body) : undefined });
    keys.push(req.headers['x-avec-agent']);
    if (req.url?.startsWith('/tools/lane')) return void res.writeHead(knownLane ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(knownLane ? { cwd: knownLane } : { error: 'Not a lane on this Mac.' }));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url?.startsWith('/tools/context') ? { thread: 'th_test', text: 'Use plain text colour' } : req.url === '/tools/capture' ? { frames: 3, problems: [], seconds: 2 } : { ok: true, seconds: 1 }));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  cpSync(PLUGIN_DIR, dir, { recursive: true });
  const config = JSON.parse(readFileSync(join(dir, 'codex.mcp.json'), 'utf8')).mcpServers.avec;
  // The compatibility loader resolves cwd against the install, but passes args verbatim.
  const child = spawn(config.command, [...config.args, `--avec-home=${home}`, `--avec-daemon=http://127.0.0.1:${(http.address() as { port: number }).port}`], { cwd: resolve(dir, config.cwd ?? '.'), env: { ...process.env, ...config.env, PWD: '/not/a/lane', AVEC_MANAGED: '0' }, stdio: 'pipe' });
  let errors = ''; child.stderr.on('data', (b) => errors += b);
  const pending = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => { const m = JSON.parse(line); pending.get(m.id)?.resolve(m.result); pending.delete(m.id); });
  child.on('error', (error) => { for (const p of pending.values()) p.reject(error); });
  child.on('exit', () => { for (const p of pending.values()) p.reject(new Error(errors || 'MCP exited')); });
  let id = 0;
  const call = (method: string, params = {}) => new Promise<any>((resolve, reject) => {
    pending.set(++id, { resolve, reject }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    assert.equal((await call('initialize')).serverInfo.name, 'avec');
    const list = (await call('tools/list')).tools;
    assert.deepEqual(list.map((t: any) => t.name), ['read_comment_context', 'reply_to_comment', 'build_app', 'capture_screens', 'show_on_canvas']);
    const context = await call('tools/call', { name: 'read_comment_context', arguments: { thread: 'th_test' } });
    assert.match(context.content[0].text, /Use plain text colour/);
    // No cwd, and neither the folder it runs in nor its session is a known lane: it asks for one.
    const missing = await call('tools/call', { name: 'build_app', arguments: {} });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /absolute app checkout/);
    const asked = new URLSearchParams(requests.at(-1)!.url.split('?')[1]);
    assert.equal(asked.get('cwd'), '/not/a/lane', 'the folder the chat runs in is asked about first');
    assert.equal(realpathSync(asked.get('fallback')!), realpathSync(resolve(dir, config.cwd ?? '.')), 'its own folder only as a last resort');
    // The daemon knows the session's lane: the build goes there.
    knownLane = '/apps/from session';
    const found = await call('tools/call', { name: 'build_app', arguments: {} });
    assert.equal(found.content[0].text, 'Built in 1 s.');
    assert.deepEqual(requests.at(-1), { url: '/tools/build', body: { cwd: '/apps/from session', codex: true } }, 'Codex starts it with no thread id, so it says it is a Codex chat and Avec names the one running');
    const built = await call('tools/call', { name: 'build_app', arguments: { cwd: '/apps/my checkout' } });
    assert.equal(built.content[0].text, 'Built in 1 s.');
    assert.deepEqual(requests.at(-1), { url: '/tools/build', body: { cwd: '/apps/my checkout', codex: true } });
    const captured = await call('tools/call', { name: 'capture_screens', arguments: { cwd: '/apps/my checkout' } });
    assert.equal(captured.content[0].text, '3 screens taken in 2 s.');
    assert.deepEqual(requests.at(-1), { url: '/tools/capture', body: { cwd: '/apps/my checkout', codex: true } });
    assert.equal(requests[0]!.url, `/tools/context?thread=th_test&agent=codex${process.env.CODEX_THREAD_ID ? `&session=${encodeURIComponent(`codex:${process.env.CODEX_THREAD_ID}`)}` : ''}`);
    assert.ok(keys.every((k) => k === key), 'every call carries the agent key');
  } finally {
    child.kill(); lines.close(); http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

/** Starts the plugin's MCP server as Claude Code would, and returns a caller. */
function tools(daemon: string) {
  // The address goes on the command line: the plugin's scripts read no environment for it.
  const child = spawn(process.execPath, [join(PLUGIN_DIR, 'bin/tools.mjs'), `--avec-daemon=${daemon}`], { env: { ...process.env, AVEC_AGENT: '' }, stdio: 'pipe' });
  const pending = new Map<number, (v: any) => void>();
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => { const m = JSON.parse(line); pending.get(m.id)?.(m.result); pending.delete(m.id); });
  let id = 0;
  const call = (method: string, params = {}) => new Promise<any>((resolve) => { pending.set(++id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { call, stop: () => { child.kill(); lines.close(); } };
}

test('the approval tool says no, rather than failing, when it cannot reach the daemon', { timeout: 10_000 }, async () => {
  // A port nothing listens on.
  const closed = createServer();
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
  const port = (closed.address() as { port: number }).port;
  await new Promise<void>((r) => closed.close(() => r()));
  const { call, stop } = tools(`http://127.0.0.1:${port}`);
  try {
    await call('initialize');
    const answer = await call('tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'make' } } });
    assert.equal(answer.isError, undefined);
    assert.deepEqual(JSON.parse(answer.content[0].text), { behavior: 'deny', message: 'Avec could not reach its owner; not allowed.' });
  } finally {
    stop();
  }
});

test('the approval tool says no when the daemon goes away while it waits', { timeout: 10_000 }, async () => {
  let polls = 0;
  const http = createServer((req, res) => {
    if (req.method === 'POST') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'ap_1' }));
    // The daemon is gone mid-wait: the connection drops without an answer.
    if (++polls >= 2) return void req.socket.destroy();
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const { call, stop } = tools(`http://127.0.0.1:${(http.address() as { port: number }).port}`);
  try {
    await call('initialize');
    const answer = await call('tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: {} } });
    assert.deepEqual(JSON.parse(answer.content[0].text), { behavior: 'deny', message: 'Avec could not reach its owner; not allowed.' });
  } finally {
    stop(); http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test('Claude Code hooks reach the daemon with the agent key, print its answer as it came, and never fail the session', { timeout: 10_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-hook-home-'));
  const key = 'h'.repeat(43);
  writeFileSync(join(home, 'agent-key'), key + '\n', { mode: 0o600 });
  const seen: { key: unknown; body: string }[] = [];
  const answer = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'A comment from the canvas' } };
  const http = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    seen.push({ key: req.headers['x-avec-agent'], body });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const run = (daemon: string) => new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, [join(PLUGIN_DIR, 'bin/hook.mjs'), '2000', `--avec-home=${home}`, `--avec-daemon=${daemon}`], { env: process.env, stdio: 'pipe' });
    let out = ''; child.stdout.on('data', (b) => out += b);
    child.on('exit', (code) => done({ code, out }));
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: '/apps/x' }));
  });
  try {
    const up = await run(`http://127.0.0.1:${(http.address() as { port: number }).port}`);
    assert.equal(up.code, 0);
    assert.deepEqual(JSON.parse(up.out), answer);
    assert.equal(seen[0]!.key, key);
    assert.equal(JSON.parse(seen[0]!.body).session_id, 's1');
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
    const down = await run(`http://127.0.0.1:${(http.address() as { port: number } | null)?.port ?? 1}`);
    assert.deepEqual(down, { code: 0, out: '' }, 'Avec down: nothing printed, nothing blocked');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
