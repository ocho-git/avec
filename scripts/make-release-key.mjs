// Once, on the Mac you release from: makes Avec's release signing key and writes its public half into
// packages/daemon/src/release-key.ts. The private half goes to ~/.avec-release/signing-key.pem (or AVEC_RELEASE_KEY),
// readable by you alone, and never into the repository. It never replaces a key that is already there; run again after
// it stopped half way, it finishes the job from the key it made.
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { insideRepository, realPath } from './release-paths.mjs';

const refuse = (why) => { console.error(why); process.exit(1); };
const root = resolve(import.meta.dirname, '..');
const keyPath = realPath(process.env.AVEC_RELEASE_KEY || join(homedir(), '.avec-release', 'signing-key.pem'));
const source = join(root, 'packages/daemon/src/release-key.ts');
const EMPTY = /^export const RELEASE_PUBLIC_KEY: string \| undefined = undefined;$/m;
const SET = /^export const RELEASE_PUBLIC_KEY: string \| undefined = ("(?:[^"\\]|\\.)*");$/m;

if (insideRepository(keyPath, root)) refuse('The release signing key must live outside the repository. Nothing was made.');
const text = readFileSync(source, 'utf8');
const written = SET.exec(text)?.[1];
let pem;
if (existsSync(keyPath)) {
  // A key made before: never replaced. Its public half finishes a run that stopped before writing release-key.ts.
  let key;
  try { key = createPrivateKey(readFileSync(keyPath, 'utf8')); } catch { refuse(`${keyPath} is there but is not a private key. It was left as it is; nothing was made.`); }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') refuse(`${keyPath} is there but is not an ECDSA P-256 key. It was left as it is; nothing was made.`);
  pem = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString().trim();
  if (written && JSON.parse(written).trim() === pem) { console.log(`Already done: the key at ${keyPath} is the one in release-key.ts.`); process.exit(0); }
  if (written) refuse(`There is a key at ${keyPath} already, and release-key.ts holds another. Both were left as they are; see docs/RELEASING.md.`);
} else {
  if (written) refuse('release-key.ts already holds a public key. To replace a lost or seen key, see docs/RELEASING.md. Nothing was made.');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  // A folder made here is yours alone; one that was already there is left as it is (the key file itself is 0600).
  if (!existsSync(dirname(keyPath))) mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  pem = publicKey.export({ type: 'spki', format: 'pem' }).toString().trim();
}
if (!EMPTY.test(text)) refuse('release-key.ts is not in the shape this script writes. Nothing was written into it.');
writeFileSync(source, text.replace(EMPTY, `export const RELEASE_PUBLIC_KEY: string | undefined = ${JSON.stringify(pem)};`));

console.log(`Release key ready. Its private half is at ${keyPath} (yours alone); its public half is in packages/daemon/src/release-key.ts.`);
console.log('Now:');
console.log(`  1. Keep a copy of ${keyPath} somewhere safe and offline, such as your password manager. Whoever holds it can make a version every Avec installs by itself.`);
console.log('  2. Commit release-key.ts.');
console.log('  3. npm run release   (on an Apple silicon Mac, and on an Intel Mac for the other build)');
