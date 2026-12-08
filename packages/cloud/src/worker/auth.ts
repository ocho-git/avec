// Who is on the other end of a request. The room believes what this says and nothing a connection claims.
//
// A person is known by our session cookie, set after a Firebase sign-in was checked (api.ts). A Mac is known by
// the secret it was handed when its owner linked it. Either must also belong on the canvas being asked for.
//
// Development has its own way in, which works under `wrangler dev` on a developer's own machine and nowhere
// else: it needs DEV=1, which is set in .dev.vars and never deployed.
import { cookieOf, sessionCookie, sessionOf, type ApiDeps, type Disconnect } from '../api.ts';
import type { Person, Who } from '../core.ts';
import { Directory, type Sql } from '../directory.ts';
import { googleKeys, signSession } from '../identity.ts';

export interface Env {
  ROOMS: DurableObjectNamespace;
  IMAGES: R2Bucket;
  ASSETS: Fetcher;
  DB: D1Database;
  FIREBASE_PROJECT?: string;
  /** The huddle: the RealtimeKit app, the preset people join with, and the API token (a secret). */
  REALTIME_ACCOUNT?: string;
  REALTIME_APP?: string;
  REALTIME_PRESET?: string;
  REALTIME_TOKEN?: string;
  /** Where the canvas lives, for links in emails. */
  ORIGIN?: string;
  EMAIL?: { send(message: { to: string; from: { email: string; name: string }; subject: string; text: string; html: string }): Promise<unknown> };
  /** Signs session cookies. A secret, never in the config file. */
  SESSION_SECRET?: string;
  /** "1" only under `wrangler dev`. */
  DEV?: string;
  /** What a daemon must present in development. */
  DEV_HOST_SECRET?: string;
}

/** The directory's statements, run on D1. */
const d1 = (db: D1Database): Sql => ({
  run: async (sql, ...params) => void (await db.prepare(sql).bind(...params).run()),
  first: async <T>(sql: string, ...params: (string | number | null)[]) => (await db.prepare(sql).bind(...params).first<T>()) ?? undefined,
  all: async <T>(sql: string, ...params: (string | number | null)[]) => (await db.prepare(sql).bind(...params).all<T>()).results,
});

// Google's keys are kept between requests for as long as this instance of the Worker lives.
const keys = googleKeys();

export const directory = (env: Env): Directory => new Directory(d1(env.DB));

export function apiDeps(env: Env): ApiDeps {
  const huddle = env.REALTIME_ACCOUNT && env.REALTIME_APP && env.REALTIME_TOKEN ? { accountId: env.REALTIME_ACCOUNT, appId: env.REALTIME_APP, token: env.REALTIME_TOKEN, preset: env.REALTIME_PRESET ?? 'group_call_host' } : undefined;
  const email = env.EMAIL;
  return {
    dir: new Directory(d1(env.DB)), keys, projectId: env.FIREBASE_PROJECT ?? '', sessionSecret: env.SESSION_SECRET ?? '', secure: env.DEV !== '1', ...(huddle ? { huddle } : {}),
    ...(email ? { mail: (to: string, m: { subject: string; text: string; html: string }) => email.send({ to, from: { email: 'notifications@avec.dev', name: 'Avec' }, ...m }) } : {}),
    kick: (canvasId: string, personId: string, removal?: number) => (env.ROOMS.get(env.ROOMS.idFromName(canvasId)) as unknown as { kick(personId: string, removal?: number): Promise<number> }).kick(personId, removal),
    disconnect: (canvasId: string, target: Disconnect) => (env.ROOMS.get(env.ROOMS.idFromName(canvasId)) as unknown as { disconnect(target: Disconnect): Promise<number> }).disconnect(target),
    forwarded: (canvasId: string, host: string) => (env.ROOMS.get(env.ROOMS.idFromName(canvasId)) as unknown as { forwarded(host: string): Promise<boolean> }).forwarded(host),
  };
}

const devPerson = (raw: string | null | undefined): Person | undefined => {
  try {
    const o = JSON.parse(decodeURIComponent(raw ?? '')) as { id?: unknown; name?: unknown };
    if (typeof o.id === 'string' && /^p_[A-Za-z0-9]{3,40}$/.test(o.id) && typeof o.name === 'string' && o.name.length > 0 && o.name.length <= 80) return { kind: 'person', id: o.id, name: o.name };
  } catch {
    // Not ours.
  }
  return undefined;
};

/** Same or not, compared without stopping at the first difference. */
function same(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ (y[i % (y.length || 1)] ?? 0);
  return diff === 0;
}

/**
 * Who a request is from. A person also carries `signedInAt`: when they last signed in with Firebase, from
 * their session cookie. The room can ask for a recent one before it takes an approval. Absent on a cookie
 * from before it was recorded.
 */
export type Identified = Who & { signedInAt?: number };

/** Who this request is from, if they belong on that canvas. Undefined means: not let in. */
export async function identify(request: Request, env: Env, as: 'person' | 'host', canvasId: string): Promise<Identified | undefined> {
  const deps = apiDeps(env);
  const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
  if (as === 'host') {
    const linked = await deps.dir.hostByToken(bearer);
    if (linked) return linked.canvas === canvasId ? { kind: 'host', host: linked.host, owner: linked.owner, ...(linked.ownerEmail ? { ownerEmail: linked.ownerEmail } : {}), role: (await deps.dir.role(canvasId, linked.owner.id)) ?? 'member' } : undefined;
    if (env.DEV !== '1') return undefined;
    const host = request.headers.get('x-avec-host') ?? '', owner = devPerson(request.headers.get('x-avec-owner'));
    if (!env.DEV_HOST_SECRET || !same(bearer, env.DEV_HOST_SECRET) || !/^host_[A-Za-z0-9]{3,40}$/.test(host) || !owner) return undefined;
    return { kind: 'host', host, owner };
  }
  const session = await sessionOf(request, deps);
  if (session) {
    const role = await deps.dir.role(canvasId, session.person.id);
    return role ? { kind: 'person', person: session.person, role, ...(session.signedInAt !== undefined ? { signedInAt: session.signedInAt } : {}) } : undefined;
  }
  if (env.DEV !== '1') return undefined;
  // Development has no Firebase: its people count as just signed in.
  const dev = devPerson(cookieOf(request, 'avec_dev'));
  return dev && { kind: 'person', person: dev, signedInAt: Date.now() };
}

/**
 * Development only: become a named person in this browser, without Firebase. The person is a real one in the
 * local directory, with a real session, so canvases, invites and linking a Mac can all be tried locally.
 */
export async function devLogin(url: URL, env: Env): Promise<Response | undefined> {
  if (env.DEV !== '1' || url.pathname !== '/dev/login') return undefined;
  const name = (url.searchParams.get('name') ?? '').slice(0, 80) || 'Someone';
  const slug = [...name.toLowerCase()].filter((c) => /[a-z0-9]/.test(c)).join('').slice(0, 20) || 'x';
  const to = url.searchParams.get('to') ?? '/';
  const headers = new Headers({ location: to.startsWith('/') && !to.startsWith('//') ? to : '/' });
  headers.append('set-cookie', `avec_dev=${encodeURIComponent(JSON.stringify({ id: `p_dev${slug}`, name }))}; Path=/; HttpOnly; SameSite=Lax`);
  const deps = apiDeps(env);
  if (deps.sessionSecret) {
    const who = { uid: `dev-${slug}`, email: `${slug}@dev.invalid`, emailVerified: true, name };
    const person = await deps.dir.signIn(who);
    const invite = url.searchParams.get('invite');
    if (invite) await deps.dir.acceptInvite(invite, person, who);
    const version = (await deps.dir.session(person.id))?.version ?? 0;
    headers.append('set-cookie', `${sessionCookie}=${await signSession(person.id, Date.now() + 30 * 86_400_000, deps.sessionSecret, { version, signedInAt: Date.now() })}; Path=/; HttpOnly; SameSite=Lax`);
  }
  return new Response(null, { status: 302, headers });
}
