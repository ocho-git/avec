import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile);
test('CLI fallback respects AVEC_DAEMON and doctor emits machine-readable JSON', async (t) => {
  const urls: string[] = [];
  const server = createServer((req, res) => {
    urls.push(req.url!);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url === '/health' ? { ok: true } : req.url === '/lanes' ? { id: 'lane_second', title: 'Second', branch: 'main' } : req.url?.startsWith('/setup') ? { ready: false, checks: [] } : { receipt: 'read_test', thread: 'th_test' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const env = { ...process.env, AVEC_DAEMON: `http://127.0.0.1:${(server.address() as any).port}`, AVEC_PORT: '' };
  delete (env as NodeJS.ProcessEnv).AVEC_PORT;
  const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  const result = await exec(process.execPath, [cli, 'context', 'th_test', '--agent', 'codex'], { env });
  assert.equal(JSON.parse(result.stdout).receipt, 'read_test');
  assert.match(urls[0]!, /^\/tools\/context\?thread=th_test&agent=codex/);
  const report = await exec(process.execPath, [cli, 'doctor', '--json'], { env });
  assert.equal(JSON.parse(report.stdout).ready, false);
  const opened = await exec(process.execPath, [cli, 'open', '--no-browser'], { env });
  assert.match(opened.stdout, /Canvas: http:\/\/127\.0\.0\.1:\d+\/\?local&project=lane_second/);
});
