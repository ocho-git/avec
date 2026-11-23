// Who is on the other end of a request. The room believes what this says and nothing a connection claims.
//
// For now there is only the development way in, which works on a developer's own machine under `wrangler dev`
// and nowhere else: it needs DEV=1, which is set in .dev.vars and never deployed. Sign-in comes with M2.
import type { Person, Who } from '../core.ts';

export interface Env {
  ROOMS: DurableObjectNamespace;
  IMAGES: R2Bucket;
  ASSETS: Fetcher;
  /** "1" only under `wrangler dev`. */
  DEV?: string;
  /** What a daemon must present in development. */
  DEV_HOST_SECRET?: string;
}

const person = (raw: string | null | undefined): Person | undefined => {
  try {
    const o = JSON.parse(decodeURIComponent(raw ?? '')) as { id?: unknown; name?: unknown };
    if (typeof o.id === 'string' && /^p_[A-Za-z0-9]{3,40}$/.test(o.id) && typeof o.name === 'string' && o.name.length > 0 && o.name.length <= 80) return { kind: 'person', id: o.id, name: o.name };
  } catch {
    // Not ours.
  }
  return undefined;
};

/** Same length or not, compared without stopping at the first difference. */
function same(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ (y[i % (y.length || 1)] ?? 0);
  return diff === 0;
}

export async function identify(request: Request, env: Env, as: 'person' | 'host'): Promise<Who | undefined> {
  if (env.DEV !== '1') return undefined; // No sign-in yet: nobody gets in outside development.
  if (as === 'host') {
    const secret = env.DEV_HOST_SECRET ?? '';
    const given = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
    const host = request.headers.get('x-avec-host') ?? '';
    const owner = person(request.headers.get('x-avec-owner'));
    if (!secret || !same(given, secret) || !/^host_[A-Za-z0-9]{3,40}$/.test(host) || !owner) return undefined;
    return { kind: 'host', host, owner };
  }
  const cookie = /(?:^|;\s*)avec_dev=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1];
  const who = person(cookie);
  return who && { kind: 'person', person: who };
}

/** Development only: become a named person in this browser. */
export function devLogin(url: URL, env: Env): Response | undefined {
  if (env.DEV !== '1' || url.pathname !== '/dev/login') return undefined;
  const name = (url.searchParams.get('name') ?? '').slice(0, 80) || 'Someone';
  const id = `p_dev${[...name.toLowerCase()].filter((c) => /[a-z0-9]/.test(c)).join('').slice(0, 20) || 'x'}`;
  const to = url.searchParams.get('to') ?? '/';
  return new Response(null, {
    status: 302,
    headers: {
      location: to.startsWith('/') && !to.startsWith('//') ? to : '/',
      'set-cookie': `avec_dev=${encodeURIComponent(JSON.stringify({ id, name }))}; Path=/; HttpOnly; SameSite=Lax`,
    },
  });
}
