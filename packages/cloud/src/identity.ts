// Who someone is, checked by us: a Firebase sign-in token is verified against Google's public keys, and after
// that the browser carries our own session cookie. Nothing here trusts what a request says about itself.
// Plain Web Crypto, so it runs in a Worker and is tested in Node.

const encoder = new TextEncoder();
const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '='));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/** A public key as Google publishes it. */
export type Jwk = { kid?: string; kty?: string; n?: string; e?: string; alg?: string; use?: string };
const toBase64Url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const json = (part: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(part)));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

export interface SignedIn {
  /** Firebase's id for this person. Stable across sign-ins and ways of signing in. */
  uid: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
}

/**
 * Checks a Firebase ID token the way Firebase's own documentation says a third party should: the signature
 * against Google's key for that token, then who it is for, who issued it, and that it is current.
 * Returns who signed in, or why the token is refused.
 */
export async function verifyIdToken(token: string, projectId: string, key: (kid: string) => Promise<Jwk | undefined>, now: number = Date.now()): Promise<SignedIn | string> {
  const parts = token.split('.');
  if (parts.length !== 3) return 'Not a token.';
  const header = json(parts[0]!), claims = json(parts[1]!);
  if (!header || !claims) return 'Not a token.';
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return 'Not signed the way Firebase signs.';
  const jwk = await key(header.kid);
  if (!jwk) return 'Signed with a key Google does not list.';
  let valid = false;
  try {
    const publicKey = await crypto.subtle.importKey('jwk', { kty: jwk.kty ?? 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, fromBase64Url(parts[2]!), encoder.encode(`${parts[0]}.${parts[1]}`));
  } catch {
    valid = false;
  }
  if (!valid) return 'The signature does not match.';
  const seconds = now / 1000, slack = 60; // A minute of leeway for clocks that disagree.
  const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  const exp = number(claims.exp), iat = number(claims.iat), authTime = number(claims.auth_time);
  if (exp === undefined || exp <= seconds) return 'The sign-in has expired.';
  if (iat === undefined || iat > seconds + slack) return 'The token is from the future.';
  if (authTime === undefined || authTime > seconds + slack) return 'The sign-in is from the future.';
  if (claims.aud !== projectId) return 'The token is for another project.';
  if (claims.iss !== `https://securetoken.google.com/${projectId}`) return 'The token was not issued for this project.';
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128) return 'The token names nobody.';
  return {
    uid: claims.sub,
    emailVerified: claims.email_verified === true,
    ...(typeof claims.email === 'string' ? { email: claims.email.toLowerCase() } : {}),
    ...(typeof claims.name === 'string' && claims.name ? { name: claims.name.slice(0, 80) } : {}),
  };
}

/** Where Google publishes the keys Firebase signs ID tokens with. */
export const googleKeysUrl = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

/** Google's keys, fetched when needed and kept for as long as Google says they may be. */
export function googleKeys(fetcher: typeof fetch = fetch): (kid: string) => Promise<Jwk | undefined> {
  let keys = new Map<string, Jwk>(), until = 0;
  return async (kid) => {
    // An unknown key may be a new one: look again, but not more than once a minute.
    if (Date.now() >= until || (!keys.has(kid) && Date.now() >= until - 3_540_000)) {
      const response = await fetcher(googleKeysUrl);
      if (response.ok) {
        const body = (await response.json()) as { keys?: Jwk[] };
        keys = new Map((body.keys ?? []).filter((k) => typeof k.kid === 'string').map((k) => [k.kid!, k]));
        const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 3600);
        until = Date.now() + Math.min(Math.max(maxAge, 60), 86_400) * 1000;
      }
    }
    return keys.get(kid);
  };
}

const hmacKey = (secret: string) => crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

/**
 * What a session cookie says. `v`: the person's session version when it was made; bumping it ends every
 * session made before ("sign out everywhere"). `s`: when they last signed in with Firebase, not just carried
 * the cookie, so approving tool use can ask for a recent sign-in.
 */
export interface Session {
  person: string;
  expires: number;
  version: number;
  signedInAt?: number;
}

/** Our own session: who, and until when, signed with a secret only the Worker has. This is what the cookie holds. */
export async function signSession(personId: string, expires: number, secret: string, extra: { version?: number; signedInAt?: number } = {}): Promise<string> {
  const claims = { p: personId, e: expires, v: extra.version ?? 0, ...(extra.signedInAt !== undefined ? { s: extra.signedInAt } : {}) };
  const body = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(body)));
  return `${body}.${toBase64Url(signature)}`;
}

/** A session cookie, or undefined when it is not ours, was changed, or has run out. A cookie from before versions is version 0. */
export async function readSessionClaims(cookie: string | undefined, secret: string, now: number = Date.now()): Promise<Session | undefined> {
  const [body, signature, extra] = (cookie ?? '').split('.');
  if (!body || !signature || extra !== undefined || !secret) return undefined;
  let valid = false;
  try {
    valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromBase64Url(signature), encoder.encode(body));
  } catch {
    valid = false;
  }
  if (!valid) return undefined;
  const claims = json(body);
  if (!claims || typeof claims.p !== 'string' || typeof claims.e !== 'number' || claims.e <= now) return undefined;
  const version = claims.v === undefined ? 0 : typeof claims.v === 'number' && Number.isInteger(claims.v) ? claims.v : undefined;
  if (version === undefined) return undefined;
  return { person: claims.p, expires: claims.e, version, ...(typeof claims.s === 'number' && Number.isFinite(claims.s) ? { signedInAt: claims.s } : {}) };
}

/** The person a session cookie is for. The version is not checked here: that needs the directory (api.ts). */
export async function readSession(cookie: string | undefined, secret: string, now: number = Date.now()): Promise<string | undefined> {
  return (await readSessionClaims(cookie, secret, now))?.person;
}

/** A secret for a Mac or an invite: random, shown once, and kept by us only as its hash. */
export function newSecret(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hashSecret(secret: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(secret)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
