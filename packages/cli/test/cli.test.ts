import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pinPluginNode } from '../src/plugin-node.ts';
const exec = promisify(execFile);
test('CLI fallback respects AVEC_DAEMON and doctor emits machine-readable JSON', async (t) => {
  const urls: string[] = [];
  const keys: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    urls.push(req.url!);
    keys.push(req.headers['x-avec-owner'] as string | undefined);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url === '/health' ? { ok: true } : req.url === '/lanes' ? { id: 'lane_second', title: 'Second', branch: 'main' } : req.url === '/open/code' ? { code: 'c'.repeat(22) } : req.url?.startsWith('/setup') ? { ready: false, checks: [] } : { receipt: 'read_test', thread: 'th_test' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  // A data folder of its own, with a stand-in owner key: the real one is never read.
  const home = mkdtempSync(join(tmpdir(), 'avec-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const key = 'k'.repeat(43);
  writeFileSync(join(home, 'owner-key'), key + '\n', { mode: 0o600 });
  const env = { ...process.env, AVEC_HOME: home, AVEC_DAEMON: `http://127.0.0.1:${(server.address() as any).port}`, AVEC_PORT: '' };
  delete (env as NodeJS.ProcessEnv).AVEC_PORT;
  const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  const result = await exec(process.execPath, [cli, 'context', 'th_test', '--agent', 'codex'], { env });
  assert.equal(JSON.parse(result.stdout).receipt, 'read_test');
  assert.match(urls[0]!, /^\/tools\/context\?thread=th_test&agent=codex/);
  assert.equal(keys[0], key, 'agent routes take the owner key too, so the CLI sends it everywhere');
  const report = await exec(process.execPath, [cli, 'doctor', '--json'], { env });
  assert.equal(JSON.parse(report.stdout).ready, false);
  const opened = await exec(process.execPath, [cli, 'open', '--no-browser'], { env });
  assert.equal(keys[urls.indexOf('/lanes')], key, 'an owner route is sent the key');
  assert.match(opened.stdout, new RegExp(`Canvas: http://127\\.0\\.0\\.1:\\d+/open\\?code=${'c'.repeat(22)}&to=%2F%3Flocal%26project%3Dlane_second`));
  assert.ok(!opened.stdout.includes(key), 'the owner key is never printed');
});

test('setup and releases point the plugin at one Node, and leave a pinned command alone', () => {
  const plugin = mkdtempSync(join(tmpdir(), 'avec-plugin-'));
  try {
    mkdirSync(join(plugin, 'hooks'));
    writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { avec: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/tools.mjs'] } } }));
    writeFileSync(join(plugin, 'hooks/hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'http', url: 'x' }, { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/wait.mjs"' }] }] } }));
    pinPluginNode(plugin, { claude: '/opt/node 26/bin/node', codex: '/opt/node 26/bin/node' });
    const read = (file: string) => JSON.parse(readFileSync(join(plugin, file), 'utf8'));
    assert.equal(read('.mcp.json').mcpServers.avec.command, '/opt/node 26/bin/node');
    assert.equal(read('hooks/hooks.json').hooks.Stop[0].hooks[1].command, '"/opt/node 26/bin/node" "${CLAUDE_PLUGIN_ROOT}/bin/wait.mjs"');
    pinPluginNode(plugin, { claude: '/other/node', codex: '/other/node' });
    assert.equal(read('.mcp.json').mcpServers.avec.command, '/opt/node 26/bin/node', 'once pinned, it stays');
  } finally { rmSync(plugin, { recursive: true, force: true }); }
});
