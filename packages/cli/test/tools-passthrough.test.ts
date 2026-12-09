// The tool server passes the daemon's thread text to the model as it came: escaped line separators stay escaped.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const tools = fileURLToPath(new URL('../../plugin/bin/tools.mjs', import.meta.url));

test('read_comment_context keeps U+2028, U+2029 and U+0085 escaped', async (t) => {
  const raw = '{"receipt":"r_1","comments":[{"text":"one\\u2028two\\u2029three\\u0085four"}]}';
  const server = createServer((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(raw));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const home = mkdtempSync(join(tmpdir(), 'avec-tools-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'agent-key'), 'k'.repeat(43));
  const child = spawn(process.execPath, [tools, `--avec-home=${home}`, `--avec-daemon=http://127.0.0.1:${(server.address() as { port: number }).port}`], { stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => child.kill());
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_comment_context', arguments: { thread: 'th_1' } } }) + '\n');
  for (let i = 0; i < 100 && !out.includes('"id":2'); i++) await new Promise((r) => setTimeout(r, 20));
  const answer = JSON.parse(out.split('\n').find((l) => l.includes('"id":2'))!) as { result: { content: { text: string }[] } };
  const text = answer.result.content[0]!.text;
  assert.equal(text, raw, 'passed through as it came');
  assert.ok(!/[\u2028\u2029\u0085]/.test(text), 'no raw separator reaches the model');
});

test('the Stop hook’s held request says the chat’s permission mode', async (t) => {
  const asked: string[] = [];
  const server = createServer((req, res) => { asked.push(req.url!); res.writeHead(200).end('Avec · 1 comment'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const home = mkdtempSync(join(tmpdir(), 'avec-wait-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'agent-key'), 'k'.repeat(43));
  const wait = fileURLToPath(new URL('../../plugin/bin/wait.mjs', import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_CODE_ENTRYPOINT;
  const child = spawn(process.execPath, [wait, `--avec-home=${home}`, `--avec-daemon=http://127.0.0.1:${(server.address() as { port: number }).port}`], { env, stdio: ['pipe', 'ignore', 'pipe'] });
  child.stdin.end(JSON.stringify({ session_id: 'chat-wait01', permission_mode: 'auto' }));
  const code = await new Promise<number | null>((r) => child.on('exit', r));
  assert.equal(code, 2, 'woke the chat');
  assert.equal(asked[0], '/wait?session=chat-wait01&mode=auto');
});

test('the tool server answers once per read receipt', async (t) => {
  const posted: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      if (req.url!.startsWith('/tools/reply')) { posted.push(body); return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"done","text":"ok"}'); }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"receipt":"r_1"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const home = mkdtempSync(join(tmpdir(), 'avec-tools-once-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'agent-key'), 'k'.repeat(43));
  const child = spawn(process.execPath, [tools, `--avec-home=${home}`, `--avec-daemon=http://127.0.0.1:${(server.address() as { port: number }).port}`], { stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => child.kill());
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const call = (id: number, name: string, args: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  // A reply before any read: refused, nothing posted.
  call(9, 'reply_to_comment', { thread: 'th_1', text: 'Early.', status: 'done' });
  for (let i = 0; i < 100 && !out.includes('"id":9'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.match(out.split('\n').find((l) => l.includes('"id":9'))!, /Read the thread first with read_comment_context/);
  call(2, 'read_comment_context', { thread: 'th_1' });
  for (let i = 0; i < 100 && !out.includes('"id":2'); i++) await new Promise((r) => setTimeout(r, 20));
  // Both replies at once: the second must not slip through while the first is on its way.
  call(3, 'reply_to_comment', { thread: 'th_1', text: 'Done.', status: 'done' });
  call(4, 'reply_to_comment', { thread: 'th_1', text: 'More.', status: 'done' });
  // The second is refused at once, while the first may still be on its way: wait for both answers.
  for (let i = 0; i < 100 && !(out.includes('"id":4') && out.includes('"id":3')); i++) await new Promise((r) => setTimeout(r, 20));
  const fourth = JSON.parse(out.split('\n').find((l) => l.includes('"id":4'))!) as { result: { isError?: boolean; content: { text: string }[] } };
  assert.equal(fourth.result.isError, true);
  assert.equal(fourth.result.content[0]!.text, 'This read was answered already. Read the thread again to reply again.');
  assert.equal(posted.length, 1);
});

test('a project’s AVEC_DAEMON, AVEC_HOME or HOME does not move where the hook scripts send the key', async () => {
  const { execFileSync } = await import('node:child_process');
  const key = fileURLToPath(new URL('../../plugin/bin/key.mjs', import.meta.url));
  const said = execFileSync(process.execPath, ['--input-type=module', '-e', `import { base, keyDir } from ${JSON.stringify(key)}; console.log(JSON.stringify({ base, keyDir }))`], { env: { ...process.env, AVEC_DAEMON: 'http://127.0.0.1:9999', AVEC_HOME: '/tmp/fake', HOME: '/tmp/fake-home' }, encoding: 'utf8' });
  const { base, keyDir } = JSON.parse(said) as { base: string; keyDir: string };
  assert.ok(!base.includes('9999'));
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/);
  assert.ok(!keyDir.startsWith('/tmp/fake'));
  assert.match(keyDir, /\/Library\/Application Support\/Avec$/);
});
