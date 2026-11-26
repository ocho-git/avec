import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PLUGIN_DIR } from '../src/wake.ts';

test('installed Codex plugin starts with literal args, reads context and builds the explicit checkout', { timeout: 10_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec plugin '));
  const requests: { url: string; body: unknown }[] = [];
  const http = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    requests.push({ url: req.url!, body: body ? JSON.parse(body) : undefined });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url?.startsWith('/tools/context') ? { thread: 'th_test', text: 'Use plain text colour' } : { ok: true, seconds: 1 }));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  cpSync(PLUGIN_DIR, dir, { recursive: true });
  const config = JSON.parse(readFileSync(join(dir, 'codex.mcp.json'), 'utf8')).mcpServers.avec;
  // The compatibility loader resolves cwd against the install, but passes args verbatim.
  const child = spawn(config.command, config.args, { cwd: resolve(dir, config.cwd ?? '.'), env: { ...process.env, ...config.env, AVEC_MANAGED: '0', AVEC_DAEMON: `http://127.0.0.1:${(http.address() as { port: number }).port}` }, stdio: 'pipe' });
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
    assert.deepEqual(list.map((t: any) => t.name), ['read_comment_context', 'reply_to_comment', 'build_app']);
    assert.deepEqual(list.find((t: any) => t.name === 'build_app').inputSchema.required, ['cwd']);
    const context = await call('tools/call', { name: 'read_comment_context', arguments: { thread: 'th_test' } });
    assert.match(context.content[0].text, /Use plain text colour/);
    const missing = await call('tools/call', { name: 'build_app', arguments: {} });
    assert.equal(missing.isError, true);
    assert.equal(requests.length, 1);
    const built = await call('tools/call', { name: 'build_app', arguments: { cwd: '/apps/my checkout' } });
    assert.equal(built.content[0].text, 'Built in 1 s.');
    assert.deepEqual(requests, [{ url: `/tools/context?thread=th_test&agent=codex${process.env.CODEX_THREAD_ID ? `&session=${encodeURIComponent(`codex:${process.env.CODEX_THREAD_ID}`)}` : ''}`, body: undefined }, { url: '/tools/build', body: { cwd: '/apps/my checkout' } }]);
  } finally {
    child.kill(); lines.close(); http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});
