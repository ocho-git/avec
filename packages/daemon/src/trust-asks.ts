// Trusting a browser lets its signed answers count for this Mac's owner on the shared canvas, so it takes the owner's
// own browser and a fresh click there: the canvas asks first (POST /devices/<id>/trust/ask) and shows the browser's
// code; only the click on that confirmation sends the token back. The token is for one browser, works once and only
// for a minute. The owner key in a header (the CLI, or any process that read the key file) is not enough, and
// neither is the viewer cookie or the agent key.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const TRUST_ASK_MS = 60_000;
const MAX_ASKS = 16;

export class TrustAsks {
  readonly #asks = new Map<string, { deviceId: string; until: number }>();
  readonly #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }

  /** A token for trusting this one browser, good once, for a minute. */
  ask(deviceId: string): string {
    const now = this.#now();
    for (const [t, a] of this.#asks) if (a.until <= now) this.#asks.delete(t);
    while (this.#asks.size >= MAX_ASKS) this.#asks.delete(this.#asks.keys().next().value!);
    const token = randomBytes(16).toString('base64url');
    this.#asks.set(token, { deviceId, until: now + TRUST_ASK_MS });
    return token;
  }

  /** Whether the token was asked for this browser and is current. It is spent either way. */
  take(token: unknown, deviceId: string): boolean {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(token)) return false;
    const found = this.#asks.get(token);
    this.#asks.delete(token);
    return !!found && found.deviceId === deviceId && found.until > this.#now();
  }
}

/**
 * The owner's own browser on one of Avec's pages: the owner cookie (never the header key), an Origin that is Avec's,
 * and, when the browser says, a same-origin request. In Avec's own development the Vite page counts, as it does for
 * every owner route.
 */
export function ownerBrowser(req: IncomingMessage, o: { ownOrigins: string[]; devOrigins: string[]; hasOwnerCookie: boolean }): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  // The Vite page is on another port of this Mac, so same-site rather than same-origin.
  if (o.devOrigins.includes(origin)) return true;
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return false;
  return o.ownOrigins.includes(origin) && o.hasOwnerCookie;
}
