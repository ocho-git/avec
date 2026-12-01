// The one-line install: newest release, checksum checked before anything runs, PATH added once.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(new URL('../../../scripts/install.sh', import.meta.url));
const installer = fileURLToPath(new URL('../../../scripts/install-release.sh', import.meta.url));
const arch = process.arch === 'x64' ? 'x64' : 'arm64';

test('install.sh installs the newest release, adds PATH once, and refuses a bad checksum', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-oneline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = `avec-2.0.0-darwin-${arch}.tar.gz`;
  mkdirSync(join(dir, 'stage', 'avec', 'bin'), { recursive: true });
  mkdirSync(join(dir, 'stage', 'avec', 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'stage', 'avec', 'bin', 'node'), '#!/bin/sh\necho v26\n');
  chmodSync(join(dir, 'stage', 'avec', 'bin', 'node'), 0o755);
  copyFileSync(installer, join(dir, 'stage', 'avec', 'scripts', 'install-release.sh'));
  execFileSync('tar', ['-czf', join(dir, name), '-C', join(dir, 'stage'), 'avec']);
  const sum = execFileSync('shasum', ['-a', '256', name], { cwd: dir, encoding: 'utf8' });
  let served = sum;
  const server = createServer((req, res) => {
    if (req.url === '/repos/ocho-git/avec/releases/latest') return void res.end(JSON.stringify({ tag_name: 'v2.0.0' }));
    if (req.url === `/ocho-git/avec/releases/download/v2.0.0/${name}`) return void res.end(readFileSync(join(dir, name)));
    if (req.url === `/ocho-git/avec/releases/download/v2.0.0/${name}.sha256`) return void res.end(served);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { ...process.env, HOME: home, AVEC_INSTALL_BASE: at, AVEC_INSTALL_API: at, AVEC_INSTALL_SKIP_SETUP: '1' };
  const run = () => promisify(execFile)('/bin/sh', [script], { env });
  const { stdout } = await run();
  assert.match(stdout, /Avec 2\.0\.0 is installed\. Open a project in Claude and type \/avec\./);
  assert.match(readlinkSync(join(home, '.local/share/avec/current')), /avec-2\.0\.0-/);
  await run();
  assert.equal(readFileSync(join(home, '.zshrc'), 'utf8').split('.local/share/avec/bin').length - 1, 1, 'PATH is added once');
  served = `${'0'.repeat(64)}  ${name}\n`;
  rmSync(join(home, '.local'), { recursive: true, force: true });
  await assert.rejects(run(), /does not match its checksum/);
  assert.equal(existsSync(join(home, '.local/share/avec')), false, 'nothing was installed');
});

test('the landing page, the setup docs and the script give the same one line', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), 'utf8');
  const line = /export const INSTALL = '([^']+)'/.exec(read('packages/canvas/src/ui/account/Landing.tsx'))?.[1];
  assert.ok(line);
  assert.ok(read('docs/SETUP.md').includes(line), 'SETUP.md');
  assert.ok(read('scripts/install.sh').includes(line), 'install.sh says how it is run');
  assert.match(read('packages/canvas/src/ui/account/Landing.tsx'), /type \/avec in this chat/);
});
