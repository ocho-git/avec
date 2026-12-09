// What the page and the daemon ask the Worker outside a canvas's room: signing in, canvases, invites, and
// linking a Mac. Web-standard requests and responses only, so it is tested in Node with the real directory.
import { MAX_ALL_ROOTS, parseRepoClaim, parseRepoHeader, related as relatedRoots } from '@avec/protocol';
import { composeInvite } from './mail.ts';
import type { Person } from './core.ts';
import type { Directory } from './directory.ts';
import { joinHuddle, type HuddleConfig } from './huddle.ts';
import { readSessionClaims, signSession, verifyIdToken, type Jwk } from './identity.ts';

/** Whose open connections to close: a person's browsers, or one Mac. */
export type Disconnect = { person: string } | { host: string };

/**
 * Tries a room call up to three times. A connection left open after someone was let go keeps working, so a
 * failure is said, not swallowed. True when it went through.
 */
async function retried(call: () => Promise<unknown>): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await call();
      return true;
    } catch (error) {
      console.error(`a room call failed (attempt ${attempt + 1} of 3): ${error instanceof Error ? error.message : String(error)}`);
      if (attempt < 2) await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
  return false;
}

export interface ApiDeps {
  dir: Directory;
  /** Google's public keys, by key id. */
  keys: (kid: string) => Promise<Jwk | undefined>;
  /** The Firebase project sign-ins must be for. */
  projectId: string;
  /** Signs our session cookie. Without it nobody can be signed in. */
  sessionSecret: string;
  /** False only in local development, where the page is not on https. */
  secure: boolean;
  /** Set when the huddle is set up on this deployment. */
  huddle?: HuddleConfig;
  /** Sends an email (invites). Without it an invite is a link to pass on by hand. */
  mail?: (to: string, message: { subject: string; text: string; html: string }) => Promise<unknown>;
  /** Closes every connection of someone taken off a canvas, at once. */
  /** Takes someone off a canvas's room. `removal` names the removal, so asking again does not say it twice. */
  kick?: (canvasId: string, personId: string, removal?: number) => Promise<unknown>;
  /** Closes what is open on a canvas for a person's browsers (signed out) or for one Mac (unlinked), without taking anyone off. */
  disconnect?: (canvasId: string, target: Disconnect) => Promise<unknown>;
  now?: () => number;
}

export const sessionCookie = 'avec_session';
const month = 30 * 86_400_000;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const refuse = (status: number, error: string) => json(status, { error });

export function cookieOf(request: Request, name: string): string | undefined {
  return new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(request.headers.get('cookie') ?? '')?.[1];
}

/**
 * The signed-in person behind a request, from our own cookie, and when they last signed in with Firebase
 * (absent on a cookie from before that was recorded). A cookie made before "sign out everywhere" is refused.
 */
export async function sessionOf(request: Request, deps: Pick<ApiDeps, 'dir' | 'sessionSecret' | 'now'>): Promise<{ person: Person; signedInAt?: number } | undefined> {
  const claims = await readSessionClaims(cookieOf(request, sessionCookie), deps.sessionSecret, deps.now?.() ?? Date.now());
  if (!claims) return undefined;
  const known = await deps.dir.session(claims.person);
  if (!known || known.version !== claims.version) return undefined;
  return { person: known.person, ...(claims.signedInAt !== undefined ? { signedInAt: claims.signedInAt } : {}) };
}

/** The signed-in person behind a request, from our own cookie. */
export async function signedIn(request: Request, deps: Pick<ApiDeps, 'dir' | 'sessionSecret' | 'now'>): Promise<Person | undefined> {
  return (await sessionOf(request, deps))?.person;
}

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const text = await request.text();
    const value: unknown = text.length <= 20_000 ? JSON.parse(text) : null;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const text = (value: unknown, max = 4000): string => (typeof value === 'string' && value.length <= max ? value : '');

/** Answers a request under /api/, or returns undefined when it is not one of ours. */
export async function handleApi(request: Request, deps: ApiDeps): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return undefined;
  const now = deps.now?.() ?? Date.now();
  const route = `${request.method} ${url.pathname}`;
  // The cookie goes with any request from the browser, so a change must come from our own page.
  if (request.method !== 'GET' && cookieOf(request, sessionCookie) && request.headers.get('origin') !== url.origin) return refuse(403, 'Not allowed from here.');
  const setCookie = (value: string, maxAge: number) => `${sessionCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${deps.secure ? '; Secure' : ''}`;
  const verified = async (idToken: unknown) => verifyIdToken(text(idToken, 8000), deps.projectId, deps.keys, now);

  // Signing in: a Firebase token in, our own cookie out. An invite can be used in the same step.
  if (route === 'POST /api/session') {
    if (!deps.sessionSecret) return refuse(503, 'Sign-in is not set up.');
    const sent = await body(request);
    const who = await verified(sent.idToken);
    if (typeof who === 'string') return refuse(401, who);
    const person = await deps.dir.signIn(who);
    const invite = text(sent.invite, 200);
    const joined = invite ? await deps.dir.acceptInvite(invite, person, who) : undefined;
    const version = (await deps.dir.session(person.id))?.version ?? 0;
    const cookie = await signSession(person.id, now + month, deps.sessionSecret, { version, signedInAt: now });
    return json(200, { person, ...(typeof joined === 'object' ? { joined: joined.canvas } : joined ? { inviteProblem: joined } : {}) }, { 'set-cookie': setCookie(cookie, month / 1000) });
  }
  if (route === 'POST /api/signout') return json(200, {}, { 'set-cookie': setCookie('', 0) });

  // Linking a Mac starts on the Mac, which has no sign-in yet.
  if (route === 'POST /api/link/start') {
    const sent = await body(request);
    // Which repository the asking Mac's project is: a claim, checked at approval; none from a Mac before 0.5.4.
    const link = await deps.dir.startLink(text(sent.name, 80), parseRepoClaim(sent.repo));
    return json(200, { device: link.device, user: link.user, url: `${url.origin}/link?code=${link.user}`, expires: link.expires });
  }
  if (route === 'POST /api/link/collect') {
    const result = await deps.dir.collectLink(text((await body(request)).device, 200));
    return typeof result === 'string' ? json(result === 'waiting' ? 202 : 410, { status: result }) : json(200, result);
  }

  // A linked Mac asks who it is linked for, without joining the room (members are not told it is there): before
  // its owner says yes to that person, it shares nothing. Refused once its link is revoked.
  if (route === 'GET /api/host/owner') {
    const linked = await deps.dir.hostByToken(/^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '');
    if (!linked) return refuse(401, 'This Mac’s link was revoked.');
    // With the project's repository (a claim in `x-avec-repo`): whether it is the one the canvas holds. A Mac from
    // before 0.5.4 sends none and is told nothing it acts on.
    const claim = parseRepoHeader(request.headers.get('x-avec-repo'));
    const repo = await deps.dir.hostRepo(linked, claim, text((() => { try { return decodeURIComponent(request.headers.get('x-avec-project') ?? ''); } catch { return ''; } })(), 80));
    // Its checkout another history than the canvas holds: whether the project is still this canvas's (any of its
    // branches or tags shares a root with it: a gh-pages checkout), so the Mac holds rather than stops. From the
    // claims alone: nothing else is asked.
    const related = repo === 'other' && relatedRoots(await deps.dir.canvasRepo(linked.canvas), parseRepoHeader(request.headers.get('x-avec-repo-all'), MAX_ALL_ROOTS));
    return json(200, { canvas: linked.canvas, owner: { id: linked.owner.id, name: linked.owner.name, ...(linked.ownerEmail ? { email: linked.ownerEmail } : {}) }, repo, ...(related ? { related: true } : {}) });
  }

  // A Mac gives up its own link (its project goes to a canvas of its own): it can only ever close itself, with the
  // secret it holds. Never known: nothing to do. Closed before: its connection is closed again, as a retry needs.
  if (route === 'POST /api/host/unlink') {
    const linked = await deps.dir.hostBySecret(/^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '');
    if (linked) {
      await deps.dir.revokeHost(linked.id, linked.person);
      // Revoked already or not, its open connection is closed: a Mac asks again until this answers 2xx.
      if (deps.disconnect && !(await retried(() => deps.disconnect!(linked.canvas, { host: linked.id })))) {
        return json(502, { error: 'Unlinked, but the Mac is still connected to the canvas. Try again in a moment.' });
      }
    }
    return json(200, {});
  }

  const me = await signedIn(request, deps);
  if (!me) return refuse(401, 'Not signed in.');

  // A page that was opened with ?trace says how far it got, for one that dies on a phone. Kept nowhere: it
  // goes to the Worker's log, which is read live with `wrangler tail`.
  if (route === 'POST /api/trace') {
    console.log('trace', me.id, (await request.text()).slice(0, 4000));
    return new Response(null, { status: 204 });
  }

  // Ends every session of this person, on every browser, this one too. For a lost laptop or a cookie that leaked.
  // Pages already open stay connected after their session ends, so every canvas closes them too.
  if (route === 'POST /api/signout/everywhere') {
    await deps.dir.endSessions(me.id);
    const canvases = deps.disconnect ? await deps.dir.canvasesOf(me.id) : [];
    const closed = await Promise.all(canvases.map((c) => retried(() => deps.disconnect!(c.id, { person: me.id }))));
    if (closed.includes(false)) return json(502, { error: 'Signed out everywhere, but a canvas still has a page of yours open. Try again in a moment.' }, { 'set-cookie': setCookie('', 0) });
    return json(200, {}, { 'set-cookie': setCookie('', 0) });
  }

  // `emailChecked`: whether Avec knows this person's email as Firebase checked it. A page
  // that sees false sends a fresh token to `/api/me/email`, so a Mac can tell who its owner is.
  // `email`: their own, as Firebase checked it, for the account popover; only ever to themselves.
  if (route === 'GET /api/me') {
    const email = await deps.dir.verifiedEmail(me.id);
    return json(200, { person: me, profile: await deps.dir.profile(me.id), canvases: await deps.dir.cardsOf(me.id), hosts: await deps.dir.hostsOf(me.id), emailChecked: !!email, ...(email ? { email } : {}) });
  }
  // The checked email from a fresh Firebase token of this same person, as at sign-in. The email is the token's, never
  // the page's; a token of another account is refused and changes nothing.
  if (route === 'POST /api/me/email') {
    const who = await verified((await body(request)).idToken);
    if (typeof who === 'string') return refuse(401, who);
    if (!(await deps.dir.refreshEmail(me.id, who))) return refuse(403, 'That sign-in is someone else.');
    return json(200, { emailChecked: !!(await deps.dir.verifiedEmail(me.id)) });
  }
  // How this person shows up to others: their name, and a username to be tagged by.
  if (route === 'POST /api/me') {
    const changed = await deps.dir.setProfile(me.id, await body(request));
    return typeof changed === 'string' ? refuse(400, changed) : json(200, { profile: changed });
  }
  if (route === 'POST /api/canvases') return json(200, await deps.dir.createCanvas(me, text((await body(request)).name, 80)));
  if (route === 'POST /api/invites/accept') {
    // The address an invite is matched against comes from a fresh sign-in token, not from what we stored.
    const sent = await body(request);
    const who = await verified(sent.idToken);
    if (typeof who === 'string') return refuse(401, who);
    if ((await deps.dir.signIn(who)).id !== me.id) return refuse(403, 'That sign-in is someone else.');
    const joined = await deps.dir.acceptInvite(text(sent.code, 200), me, who);
    return typeof joined === 'string' ? refuse(403, joined) : json(200, { joined: joined.canvas });
  }
  if (route === 'POST /api/link/approve') {
    const sent = await body(request);
    // `replace`: the canvas owner, on purpose, makes it hold this project's repository instead of the one it holds.
    const approved = await deps.dir.approveLink(text(sent.user, 20), me.id, text(sent.canvas, 64), sent.replace === true);
    if (typeof approved === 'string') return refuse(409, approved);
    return approved ? json(200, {}) : refuse(403, 'That code is not waiting, or the canvas is not yours to share.');
  }
  const link = /^GET \/api\/link\/([a-z0-9-]{9})$/i.exec(route);
  if (link) {
    const found = await deps.dir.link(link[1]!);
    // How the asking project fits each of this person's canvases: the page offers only the ones it may go to.
    return found ? json(200, { ...found, ...(await deps.dir.linkFit(link[1]!, me.id)) }) : refuse(404, 'That code is not waiting. Run the command on the Mac again.');
  }
  const host = /^DELETE \/api\/hosts\/(host_[a-z0-9]{6,40})$/.exec(route);
  if (host) {
    // The Mac's open connection keeps working until its canvas closes it.
    // Looked up unlinked or not: asking again after a failed close must close it.
    const linked = await deps.dir.hostOwnedBy(host[1]!, me.id);
    await deps.dir.revokeHost(host[1]!, me.id);
    if (linked && deps.disconnect && !(await retried(() => deps.disconnect!(linked.canvas, { host: linked.id })))) {
      return json(502, { error: 'Unlinked, but the Mac is still connected to the canvas. Try again in a moment.' });
    }
    return json(200, {});
  }

  // Taking someone off a canvas: its owner only. They are let go at once and stay out until invited again.
  const removal = /^DELETE \/api\/c\/([A-Za-z0-9_-]{1,64})\/members\/(p_[A-Za-z0-9]{3,40})$/.exec(route);
  if (removal) {
    const [canvasId, personId] = [removal[1]!, removal[2]!];
    const done = await deps.dir.remove(canvasId, me.id, personId);
    // Taken off already, but their connections may not have closed: the owner can ask again.
    const again = done !== true && (await deps.dir.role(canvasId, me.id)) === 'owner' && (await deps.dir.removedFrom(canvasId)).some((r) => r.person === personId);
    if (done !== true && !again) return refuse(403, done);
    const decided = (await deps.dir.removedFrom(canvasId)).find((r) => r.person === personId)?.at;
    if (deps.kick && !(await retried(() => deps.kick!(canvasId, personId, decided)))) {
      return json(502, { error: 'Taken off the canvas, but a page of theirs is still open. Try again in a moment.' });
    }
    return json(200, {});
  }

  const canvas = /^(GET|POST) \/api\/c\/([A-Za-z0-9_-]{1,64})\/(members|invites|settings|huddle|join-link)$/.exec(route);
  if (canvas) {
    const [, method, canvasId, what] = canvas;
    const role = await deps.dir.role(canvasId!, me.id);
    if (!role) return refuse(404, 'No such canvas.'); // Not "forbidden": whether it exists is not theirs to know.
    if (method === 'GET' && what === 'members') {
      // Everyone sees who is on it. The owner also sees who is on the way, who was taken off, and the join link.
      // With emails as `emailSeen` allows: the owner sees everyone's, anyone else their own and the owner's.
      const members = await deps.dir.membersFor(canvasId!, me.id);
      if (role !== 'owner') return json(200, { members });
      const code = await deps.dir.joinCode(canvasId!, me.id);
      return json(200, { members, invited: await deps.dir.pendingInvites(canvasId!), removed: await deps.dir.removedFrom(canvasId!), ...(code ? { joinLink: `${url.origin}/join/${code}` } : {}) });
    }
    // A new join link: the old one stops working. For a link that went somewhere it should not have.
    if (method === 'POST' && what === 'join-link') {
      const code = await deps.dir.rotateJoinCode(canvasId!, me.id);
      return code ? json(200, { joinLink: `${url.origin}/join/${code}` }) : refuse(403, 'Only the owner of this canvas can make a new link.');
    }
    // Joining the canvas's huddle: a pass for this person, for this canvas's meeting only.
    if (method === 'POST' && what === 'huddle') {
      if (!deps.huddle) return refuse(503, 'The huddle is not set up yet.');
      const pass = await joinHuddle(deps.dir, deps.huddle, canvasId!, me);
      return typeof pass === 'string' ? refuse(502, pass) : json(200, pass);
    }
    // How this person wants to hear about this canvas: an email for what stays unseen, for everything, or never.
    if (method === 'GET' && what === 'settings') return json(200, { email: await deps.dir.emailMode(canvasId!, me.id) });
    if (method === 'POST' && what === 'settings') {
      const mode = (await body(request)).email;
      if (mode !== 'smart' && mode !== 'always' && mode !== 'never') return refuse(400, 'Choose smart, always or never.');
      await deps.dir.setEmailMode(canvasId!, me.id, mode);
      return json(200, { email: mode });
    }
    // An invite goes out by email, with a link that signs them in and takes them to the canvas. The link comes back
    // too, for when the email does not arrive.
    if (method === 'POST' && what === 'invites') {
      const email = text((await body(request)).email, 200).trim().toLowerCase();
      const code = await deps.dir.invite(canvasId!, me.id, email);
      if (!code) return refuse(400, /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? 'They were taken off this canvas. Only its owner can invite them again.' : 'That is not an email address.');
      const link = `${url.origin}/join/${code}`;
      let sent = false;
      if (deps.mail) {
        const name = (await deps.dir.canvasName(canvasId!)) ?? 'a canvas';
        sent = await deps.mail(email, composeInvite(name, me.name, link)).then(() => true, () => false);
      }
      return json(200, { link, sent });
    }
  }
  return refuse(404, 'Not found.');
}
