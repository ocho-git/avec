// Build a self-contained Mac archive with the current Node runtime and prebuilt canvas.
// No publishing or changes to the user's installation. Run on each supported Mac architecture.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { pinPluginNode } from '../packages/cli/src/plugin-node.ts';
import { RELEASE_PUBLIC_KEY } from '../packages/daemon/src/release-key.ts';
import { withReleaseKey } from './release-key-line.mjs';
if (process.platform !== 'darwin') throw new Error('Build releases on macOS for their target architecture.');
const root = resolve(import.meta.dirname, '..');
// One version, written in several places: the plugin for Claude and for Codex, the marketplace, the tool server.
const version = JSON.parse(readFileSync(join(root, 'packages/plugin/.claude-plugin/plugin.json'), 'utf8')).version;
const written = {
  'the Codex plugin': JSON.parse(readFileSync(join(root, 'packages/plugin/.codex-plugin/plugin.json'), 'utf8')).version,
  'the plugin package': JSON.parse(readFileSync(join(root, 'packages/plugin/package.json'), 'utf8')).version,
  'the marketplace': JSON.parse(readFileSync(join(root, '.claude-plugin/marketplace.json'), 'utf8')).plugins.find((p) => p.name === 'avec')?.version,
  'the tool server': /const VERSION = '([^']+)'/.exec(readFileSync(join(root, 'packages/plugin/bin/tools.mjs'), 'utf8'))?.[1],
};
for (const [where, said] of Object.entries(written)) if (said !== version) throw new Error(`The version in ${where} is ${said}, not ${version}. No release was made.`);
// Every release is signed: Avec installs by itself only what this key signed. The private key lives outside the
// repository, at the path AVEC_RELEASE_KEY names (docs/RELEASING.md), and matches the public key in release-key.ts.
// Checked before anything is built.
const keyPath = process.env.AVEC_RELEASE_KEY ? resolve(process.env.AVEC_RELEASE_KEY) : undefined;
if (!keyPath) throw new Error('Set AVEC_RELEASE_KEY to the path of the release signing key. See docs/RELEASING.md. No release was made.');
if (keyPath === root || keyPath.startsWith(root + '/')) throw new Error('The release signing key must live outside the repository. No release was made.');
const privateKey = createPrivateKey(readFileSync(keyPath, 'utf8'));
if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('The release key must be ECDSA P-256, which macOS’s own openssl checks. See docs/RELEASING.md. No release was made.');
if (!RELEASE_PUBLIC_KEY) throw new Error('Put the public half of the release key in packages/daemon/src/release-key.ts first. See docs/RELEASING.md. No release was made.');
if (createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString().trim() !== RELEASE_PUBLIC_KEY.trim()) throw new Error('That key does not match the public key in release-key.ts. No release was made.');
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
  for (const folder of ['packages/daemon/src', 'packages/protocol/src', 'packages/cli/src', 'packages/plugin', 'packages/canvas/dist', '.claude-plugin', '.agents', 'docs', 'scripts/install-release.sh']) cpSync(join(root, folder), join(stage, folder), { recursive: true });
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
  pinPluginNode(plugin, { claude: '${CLAUDE_PLUGIN_ROOT}/bin/node', codex: '${PLUGIN_ROOT}/bin/node', codexMcp: './bin/node' });
  execFileSync(join(stage, 'bin/node'), ['--version'], { stdio: 'inherit' });
  writeFileSync(join(stage, 'bin/avec'), '#!/bin/sh\nAVEC_INSTALL=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$AVEC_INSTALL/bin/node" "$AVEC_INSTALL/packages/cli/src/main.ts" "$@"\n');
  chmodSync(join(stage, 'bin/avec'), 0o755);
  const name = `avec-${JSON.parse(readFileSync(join(root, "packages/plugin/.claude-plugin/plugin.json"), "utf8")).version}-darwin-${process.arch}.tar.gz`, archive = join(output, name);
  execFileSync('tar', ['-czf', archive, '-C', temp, 'avec']);
  const sums = `${createHash('sha256').update(readFileSync(archive)).digest('hex')}  ${name}\n`;
  writeFileSync(`${archive}.sha256`, sums);
  writeFileSync(`${archive}.sha256.sig`, sign('sha256', Buffer.from(sums), privateKey).toString('base64') + '\n');
  // The one-line install is a download of the release, so the line fetches what that version shipped, not main.
  // With the release key's public half written in, so the one-line install checks the signature too.
  writeFileSync(join(output, 'install.sh'), withReleaseKey(readFileSync(join(root, 'scripts/install.sh'), 'utf8'), RELEASE_PUBLIC_KEY));
  console.log(`Built and signed ${archive}. Upload it with its .sha256, .sha256.sig and install.sh. No release was published.`);
} finally { rmSync(temp, { recursive: true, force: true }); }
