// The owner key: what tells this Mac's owner apart from anything else that can reach the daemon on 127.0.0.1.
// It lives in the daemon's folder, readable only by this user. The CLI sends it as a header, the browser as a cookie
// set through `avec open`. The plugin never gets it: agents only use the agent routes.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const OWNER_HEADER = 'x-avec-owner';
export const OWNER_COOKIE = 'avec_owner';

const shape = /^[A-Za-z0-9_-]{43}$/;

export function ownerKeyFile(dir: string): string {
  return join(dir, 'owner-key');
}

/** The key, if this Mac has one. Never creates it. */
export function readOwnerKey(dir: string): string | undefined {
  try {
    const key = readFileSync(ownerKeyFile(dir), 'utf8').trim();
    return shape.test(key) ? key : undefined;
  } catch {
    return undefined;
  }
}

/** The key, made on first use: 32 random bytes, base64url, in a file only this user can read. */
export function ownerKey(dir: string): string {
  const file = ownerKeyFile(dir);
  const found = readOwnerKey(dir);
  if (found) {
    chmodSync(file, 0o600);
    return found;
  }
  mkdirSync(dir, { recursive: true });
  const key = randomBytes(32).toString('base64url');
  // A broken file is replaced. A new one is written whole, then narrowed again in case it already existed.
  if (existsSync(file)) chmodSync(file, 0o600);
  writeFileSync(file, key + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return key;
}

/** Compares in constant time, whatever the lengths. */
export function sameKey(given: string | undefined, key: string): boolean {
  if (!given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(key).digest();
  return timingSafeEqual(a, b);
}

/** The value of one cookie in a Cookie header. */
export function cookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}
