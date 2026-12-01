import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { PLUGIN_DIR } from '../src/wake.ts';

test('Codex command hook namespaces sessions, forwards context and skips managed turns', async () => {
  const calls: any[] = [];
  const http = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    calls.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'A canvas comment' } }));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const port = (http.address() as { port: number }).port;
  const run = (managed: boolean) => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [join(PLUGIN_DIR, 'bin/codex-hook.mjs'), `--avec-daemon=http://127.0.0.1:${port}`], { env: { ...process.env, AVEC_MANAGED: managed ? '1' : '0' }, stdio: 'pipe' });
    let out = ''; child.stdout.on('data', (b) => out += b); child.on('error', reject); child.on('close', () => resolve(out));
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd: '/test', session_id: 'native' }));
  });
  try {
    assert.match(await run(false), /A canvas comment/);
    assert.equal(calls[0].session_id, 'codex:native'); assert.equal(calls[0].agent, 'codex');
    assert.equal(await run(true), ''); assert.equal(calls.length, 1);
  } finally { http.closeAllConnections(); await new Promise<void>((r) => http.close(() => r())); }
});
