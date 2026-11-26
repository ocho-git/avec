// Build a self-contained Mac archive with the current Node runtime and prebuilt canvas.
// No publishing or changes to the user's installation. Run on each supported Mac architecture.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
if (process.platform !== 'darwin') throw new Error('Build releases on macOS for their target architecture.');
const root = resolve(import.meta.dirname, '..');
execFileSync('npm', ['run', 'build', '-w', '@avec/canvas'], { cwd: root, stdio: 'inherit' });
const temp = mkdtempSync(join(tmpdir(), 'avec-release-')), stage = join(temp, 'avec');
const output = resolve(process.argv[2] ?? join(root, 'output', 'releases'));
mkdirSync(stage, { recursive: true }); mkdirSync(output, { recursive: true });
try {
  for (const file of ['package.json', 'package-lock.json']) cpSync(join(root, file), join(stage, file));
  for (const name of readdirSync(join(root, 'packages'))) {
    mkdirSync(join(stage, 'packages', name), { recursive: true });
    try { cpSync(join(root, 'packages', name, 'package.json'), join(stage, 'packages', name, 'package.json')); } catch {}
  }
  for (const folder of ['packages/daemon/src', 'packages/protocol/src', 'packages/cli/src', 'packages/plugin', 'packages/canvas/dist', '.claude-plugin', '.agents', 'docs']) cpSync(join(root, folder), join(stage, folder), { recursive: true });
  cpSync(join(root, 'README.md'), join(stage, 'README.md'));
  execFileSync('npm', ['ci', '--omit=dev', '--workspace=@avec/daemon', '--workspace=@avec/protocol', '--workspace=avec-cli', '--include-workspace-root'], { cwd: stage, stdio: 'inherit' });
  mkdirSync(join(stage, 'bin'), { recursive: true });
  // Homebrew's Node links to Homebrew dylibs. Bundle the checksum-verified upstream binary instead.
  const nodeName = `node-${process.version}-darwin-${process.arch}`;
  const nodeBase = `https://nodejs.org/dist/${process.version}`;
  const checks = await fetch(`${nodeBase}/SHASUMS256.txt`, { signal: AbortSignal.timeout(60_000) });
  if (!checks.ok) throw new Error('Could not fetch the Node release checksums.');
  const expected = (await checks.text()).split('\n').find((line) => line.endsWith(`  ${nodeName}.tar.gz`))?.split(/\s+/)[0];
  if (!expected) throw new Error('This Node release has no matching macOS archive.');
  const response = await fetch(`${nodeBase}/${nodeName}.tar.gz`, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error('Could not download the portable Node runtime.');
  const nodeArchive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(nodeArchive).digest('hex') !== expected) throw new Error('Node archive checksum mismatch.');
  writeFileSync(join(temp, 'node.tar.gz'), nodeArchive);
  execFileSync('tar', ['-xzf', join(temp, 'node.tar.gz'), '-C', temp]);
  cpSync(join(temp, nodeName, 'bin/node'), join(stage, 'bin/node'));
  cpSync(join(temp, nodeName, 'LICENSE'), join(stage, 'bin/NODE-LICENSE'));
  // Plugins are copied to host-specific caches: keep their runtime inside that copy too.
  const plugin = join(stage, 'packages/plugin');
  cpSync(join(stage, 'bin/node'), join(plugin, 'bin/node'));
  cpSync(join(stage, 'bin/NODE-LICENSE'), join(plugin, 'bin/NODE-LICENSE'));
  for (const [file, command] of [['codex.mcp.json', './bin/node'], ['.mcp.json', '${CLAUDE_PLUGIN_ROOT}/bin/node']]) {
    const path = join(plugin, file), config = JSON.parse(readFileSync(path, 'utf8'));
    config.mcpServers.avec.command = command;
    writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
  }
  for (const [file, variable] of [['hooks/codex.json', 'PLUGIN_ROOT'], ['hooks/hooks.json', 'CLAUDE_PLUGIN_ROOT']]) {
    const path = join(plugin, file), config = JSON.parse(readFileSync(path, 'utf8'));
    for (const groups of Object.values(config.hooks)) for (const group of groups) for (const hook of group.hooks) {
      if (hook.type === 'command' && hook.command.startsWith('node ')) hook.command = '"${' + variable + '}/bin/node" ' + hook.command.slice(5);
    }
    writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
  }
  execFileSync(join(stage, 'bin/node'), ['--version'], { stdio: 'inherit' });
  writeFileSync(join(stage, 'bin/avec'), '#!/bin/sh\nAVEC_INSTALL=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$AVEC_INSTALL/bin/node" "$AVEC_INSTALL/packages/cli/src/main.ts" "$@"\n');
  chmodSync(join(stage, 'bin/avec'), 0o755);
  const name = `avec-0.3.0-darwin-${process.arch}.tar.gz`, archive = join(output, name);
  execFileSync('tar', ['-czf', archive, '-C', temp, 'avec']);
  writeFileSync(`${archive}.sha256`, `${createHash('sha256').update(readFileSync(archive)).digest('hex')}  ${name}\n`);
  console.log(`Built ${archive}. No release was published.`);
} finally { rmSync(temp, { recursive: true, force: true }); }
