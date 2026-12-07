// Build a self-contained Mac archive with the current Node runtime and prebuilt canvas.
// No publishing or changes to the user's installation. Run on each supported Mac architecture.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { RELEASE_PUBLIC_KEY } from '../packages/daemon/src/release-key.ts';
import { withReleaseKey } from './release-key-line.mjs';
import { insideRepository, realPath } from './release-paths.mjs';
import { BUILT, forbidden, listAll, releaseFiles, uncommitted } from './release-files.mjs';
/** A refusal is one plain line, not a stack trace. */
const refuse = (why) => { console.error(why); process.exit(1); };
if (process.platform !== 'darwin') refuse('Build releases on macOS for their target architecture.');
const root = resolve(import.meta.dirname, '..');
// One version, written in several places: the plugin for Claude and for Codex, the marketplace, the tool server.
const version = JSON.parse(readFileSync(join(root, 'packages/plugin/.claude-plugin/plugin.json'), 'utf8')).version;
const written = {
  'the Codex plugin': JSON.parse(readFileSync(join(root, 'packages/plugin/.codex-plugin/plugin.json'), 'utf8')).version,
  'the plugin package': JSON.parse(readFileSync(join(root, 'packages/plugin/package.json'), 'utf8')).version,
  'the marketplace': JSON.parse(readFileSync(join(root, '.claude-plugin/marketplace.json'), 'utf8')).plugins.find((p) => p.name === 'avec')?.version,
  'the tool server': /const VERSION = '([^']+)'/.exec(readFileSync(join(root, 'packages/plugin/bin/tools.mjs'), 'utf8'))?.[1],
};
for (const [where, said] of Object.entries(written)) if (said !== version) refuse(`The version in ${where} is ${said}, not ${version}. No release was made.`);
// Every release is signed: Avec installs by itself only what this key signed. The private key lives outside the
// repository, at the path AVEC_RELEASE_KEY names (docs/RELEASING.md), and matches the public key in release-key.ts.
// Checked before anything is built.
// Where `npm run release:key` puts it, unless AVEC_RELEASE_KEY names another place.
const keyPath = realPath(process.env.AVEC_RELEASE_KEY || join(homedir(), '.avec-release', 'signing-key.pem'));
if (insideRepository(keyPath, root)) refuse('The release signing key must live outside the repository. No release was made.');
if (!existsSync(keyPath)) refuse(`No release signing key at ${keyPath}. Make one once with npm run release:key (docs/RELEASING.md), or set AVEC_RELEASE_KEY. No release was made.`);
const privateKey = createPrivateKey(readFileSync(keyPath, 'utf8'));
if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') refuse('The release key must be ECDSA P-256, which macOS’s own openssl checks. See docs/RELEASING.md. No release was made.');
if (!RELEASE_PUBLIC_KEY) refuse('release-key.ts has no public key. npm run release:key makes the key and writes it in (docs/RELEASING.md). No release was made.');
if (createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString().trim() !== RELEASE_PUBLIC_KEY.trim()) refuse('That key does not match the public key in release-key.ts. No release was made.');
const changed = uncommitted(root);
if (changed.length) refuse(`Commit first: a release is built from what is committed, and these differ: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', …' : ''}. No release was made.`);
execFileSync('npm', ['run', 'build', '-w', '@avec/canvas'], { cwd: root, stdio: 'inherit' });
const temp = mkdtempSync(join(tmpdir(), 'avec-release-')), stage = join(temp, 'avec');
const output = resolve(process.argv[2] ?? join(root, 'output', 'releases'));
mkdirSync(stage, { recursive: true }); mkdirSync(output, { recursive: true });
try {
  // Only what git tracks in the shipped folders, and the canvas build.
  for (const file of releaseFiles(root)) { mkdirSync(dirname(join(stage, file)), { recursive: true }); cpSync(join(root, file), join(stage, file)); }
  for (const folder of BUILT) cpSync(join(root, folder), join(stage, folder), { recursive: true });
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
  // Node once. The plugin's scripts start with the Node this Mac's Avec runs on (node-hook.sh reads it from Avec's
  // folder), and `avec setup` and every update pin the installed plugin copies to this one.
  // Codex's own program is left out: fetched on first use and checked against package-lock.json (codex/fetch.ts).
  for (const name of readdirSync(join(stage, 'node_modules/@openai'))) if (name.startsWith('codex-darwin-')) rmSync(join(stage, 'node_modules/@openai', name), { recursive: true, force: true });
  execFileSync(join(stage, 'bin/node'), ['--version'], { stdio: 'inherit' });
  writeFileSync(join(stage, 'bin/avec'), '#!/bin/sh\nAVEC_INSTALL=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$AVEC_INSTALL/bin/node" "$AVEC_INSTALL/packages/cli/src/main.ts" "$@"\n');
  chmodSync(join(stage, 'bin/avec'), 0o755);
  const bad = forbidden(listAll(stage));
  if (bad.length) rmSync(temp, { recursive: true, force: true }), refuse(`The release would hold what it never may: ${bad.slice(0, 5).join('; ')}. No release was made.`);
  const name = `avec-${version}-darwin-${process.arch}.tar.gz`, archive = join(output, name);
  execFileSync('tar', ['-czf', archive, '-C', temp, 'avec']);
  const sums = `${createHash('sha256').update(readFileSync(archive)).digest('hex')}  ${name}\n`;
  writeFileSync(`${archive}.sha256`, sums);
  writeFileSync(`${archive}.sha256.sig`, sign('sha256', Buffer.from(sums), privateKey).toString('base64') + '\n');
  // The one-line install is a download of the release, so the line fetches what that version shipped, not main.
  // With the release key's public half written in, so the one-line install checks the signature too.
  writeFileSync(join(output, 'install.sh'), withReleaseKey(readFileSync(join(root, 'scripts/install.sh'), 'utf8'), RELEASE_PUBLIC_KEY));
  console.log(`Built and signed ${archive}. No release was published. To publish it (both architectures in one release):`);
  const q = (path) => `'${path.replaceAll("'", `'\\''`)}'`;
  console.log(`  gh release create v${version} ${[archive, `${archive}.sha256`, `${archive}.sha256.sig`, join(output, 'install.sh')].map(q).join(' ')} --title 'Avec ${version}' --notes '…'`);
  console.log(`  then, from the other Mac's build: gh release upload v${version} <its .tar.gz, .sha256 and .sha256.sig>`);
} finally { rmSync(temp, { recursive: true, force: true }); }
