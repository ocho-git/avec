// The one-line install: newest release, checksum checked before anything runs, PATH added once.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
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
  assert.match(stdout, /Avec 2\.0\.0 is installed\. Open a new terminal, then open a project in Claude and type \/avec\./);
  assert.match(stdout, /Added avec to your PATH in .*\.zshrc \(two lines marked # Avec; delete them to undo\)\./);
  assert.match(stdout, /To remove it: rm -rf/);
  assert.match(readlinkSync(join(home, '.local/share/avec/current')), /avec-2\.0\.0-/);
  await run();
  assert.equal(readFileSync(join(home, '.zshrc'), 'utf8').split('.local/share/avec/bin').length - 1, 1, 'PATH is added once');
  served = `${'0'.repeat(64)}  ${name}\n`;
  rmSync(join(home, '.local'), { recursive: true, force: true });
  await assert.rejects(run(), /The download was damaged\. Nothing was installed\. Try again\./);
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

test('install.sh cut short anywhere runs nothing', async () => {
  const text = readFileSync(script, 'utf8');
  // The rule itself: all the work is in one function, and the call to it is the last line.
  assert.equal(text.trimEnd().split('\n').at(-1), 'avec_install "$@"');
  assert.equal(text.split('\n').filter((l) => /^\S/.test(l) && !/^(#|set -eu|avec_install\(\) \{|\}|avec_install "\$@")/.test(l)).length, 0, 'nothing runs outside it');
  const dir = mkdtempSync(join(tmpdir(), 'avec-cut-'));
  try {
    for (let i = 1; i <= 120; i++) {
      const cut = Math.floor((text.length * i) / 121);
      const home = join(dir, `home-${i}`);
      mkdirSync(home);
      // Pointed at nothing: anything that did run would try the network and fail, and leave its traces.
      const result = spawnSync('/bin/sh', ['-c', text.slice(0, cut)], { env: { ...process.env, HOME: home, AVEC_INSTALL_BASE: 'http://127.0.0.1:1', AVEC_INSTALL_API: 'http://127.0.0.1:1', AVEC_INSTALL_SKIP_SETUP: '1' }, encoding: 'utf8', timeout: 10_000 });
      assert.equal(result.stdout, '', `cut at ${cut} printed something`);
      assert.deepEqual(readdirSync(home), [], `cut at ${cut} changed the home`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
