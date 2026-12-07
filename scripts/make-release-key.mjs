// Once, on the Mac you release from: makes Avec's release signing key and writes its public half into
// packages/daemon/src/release-key.ts. The private half goes to ~/.avec-release/signing-key.pem (or AVEC_RELEASE_KEY),
// readable by you alone, and never into the repository. It never replaces a key that is already there.
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const refuse = (why) => { console.error(why); process.exit(1); };
const root = resolve(import.meta.dirname, '..');
const keyPath = resolve(process.env.AVEC_RELEASE_KEY || join(homedir(), '.avec-release', 'signing-key.pem'));
const source = join(root, 'packages/daemon/src/release-key.ts');
const EMPTY = /^export const RELEASE_PUBLIC_KEY: string \| undefined = undefined;$/m;

if (keyPath === root || keyPath.startsWith(root + '/')) refuse('The release signing key must live outside the repository. Nothing was made.');
if (existsSync(keyPath)) refuse(`There is a key at ${keyPath} already. It was left as it is; nothing was made.`);
const text = readFileSync(source, 'utf8');
if (!EMPTY.test(text)) refuse('release-key.ts already holds a public key. To replace a lost or seen key, see docs/RELEASING.md. Nothing was made.');

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
chmodSync(dirname(keyPath), 0o700);
writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString().trim();
writeFileSync(source, text.replace(EMPTY, `export const RELEASE_PUBLIC_KEY: string | undefined = ${JSON.stringify(pem)};`));

console.log(`Made the release key. Its private half is at ${keyPath} (yours alone); its public half is in packages/daemon/src/release-key.ts.`);
console.log('Now:');
console.log(`  1. Keep a copy of ${keyPath} somewhere safe and offline, such as your password manager. Whoever holds it can make a version every Avec installs by itself.`);
console.log('  2. Commit release-key.ts.');
console.log('  3. npm run release   (on an Apple silicon Mac, and on an Intel Mac for the other build)');
