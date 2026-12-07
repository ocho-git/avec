// The Worker in front of every shared canvas. It decides who a request is from, then hands sockets to the
// canvas's room and pictures to R2. Everything else is a file of the canvas page.
import { MAX_ROOM_PICTURE_BYTES, readDetails, thumbnailWidths } from '@avec/protocol';
import { socialPreview, withSocialHead } from '../social.ts';
import { handleApi, signedIn } from '../api.ts';
import { apiDeps, devLogin, identify, type Env } from './auth.ts';
import { roomHeaders } from '../room-headers.ts';

export { CanvasRoom } from './room.ts';

const text = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

/**
 * A page of ours may not be shown inside another site's frame: signed in there, a click could be lined up
 * with "Allow" on an approval. Set on every HTML answer; public/_headers does the same for the files served
 * without the Worker.
 */
function unframed(response: Response): Response {
  if (!(response.headers.get('content-type') ?? '').includes('text/html')) return response;
  const framed = new Response(response.body, response);
  framed.headers.set('content-security-policy', "frame-ancestors 'none'");
  framed.headers.set('x-frame-options', 'DENY');
  return framed;
}

/** What goes on to Firebase: not our session, not a Mac's secret, not what we tell the room. */
function forFirebase(headers: Headers): Headers {
  const clean = new Headers();
  for (const [name, value] of headers) {
    if (name === 'cookie' || name === 'authorization' || name.startsWith('x-avec-')) continue;
    clean.append(name, value);
  }
  return clean;
}

const hostId = /^host_[A-Za-z0-9]{3,40}$/;

/**
 * What a picture is served as: an image type only, whatever a Mac called it. Otherwise a Mac could store a
 * page under our address and have it run as avec.dev for whoever opens the link.
 */
const pictureType = (said: string | null | undefined): string => {
  const type = (said ?? '').split(';')[0]!.trim().toLowerCase();
  return type === 'image/png' || type === 'image/jpeg' ? type : 'image/webp';
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const login = await devLogin(url, env);
    if (login) return login;

    // Firebase's own sign-in pages, passed through under our address. Google then says "Sign in to avec.dev",
    // not the project's Firebase address, and the browser sees one site instead of two.
    // Only what sign-in needs goes along: the method, the body, and headers other than our cookie and secrets.
    // Our own page frames Firebase's helper (/__/auth/iframe) from this same address, so these pages may be
    // framed by us and by nobody else. Firebase's own headers are kept; ours are added to them.
    if (url.pathname.startsWith('/__/') && env.FIREBASE_PROJECT) {
      const upstream = new Request(new URL(url.pathname + url.search, `https://${env.FIREBASE_PROJECT}.firebaseapp.com`), request);
      const answer = await fetch(new Request(upstream, { headers: forFirebase(request.headers) }));
      const response = new Response(answer.body, answer);
      response.headers.append('content-security-policy', "frame-ancestors 'self'");
      if (!response.headers.has('x-frame-options')) response.headers.set('x-frame-options', 'SAMEORIGIN');
      return response;
    }

    // A person's picture. Kept in the same storage as stills; anyone signed in may see one, since it shows
    // beside what that person writes on every canvas they are on.
    if (url.pathname === '/api/me/avatar' || url.pathname.startsWith('/api/avatars/')) {
      const deps = apiDeps(env);
      const me = await signedIn(request, deps);
      if (!me) return text(401, 'Not signed in.');
      if (url.pathname === '/api/me/avatar') {
        if (request.headers.get('origin') !== url.origin) return text(403, 'Not allowed from here.');
        if (request.method === 'DELETE') {
          const old = await deps.dir.setAvatar(me.id, null);
          if (old) await env.IMAGES.delete(`avatars/${old}`);
          return Response.json({ profile: await deps.dir.profile(me.id) });
        }
        if (request.method !== 'PUT') return text(405, 'Not allowed.');
        const type = (request.headers.get('content-type') ?? '').split(';')[0]!;
        const bytes = new Uint8Array(await request.arrayBuffer());
        // Told by its first bytes, not by what the request calls it.
        const kind = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : bytes[0] === 0x52 && bytes[8] === 0x57 ? 'image/webp' : undefined;
        if (!kind || bytes.length > 1_000_000) return text(400, type ? 'A picture: PNG, JPEG or WebP, at most 1 MB.' : 'A picture is needed.');
        const key = `${me.id}-${crypto.randomUUID().slice(0, 8)}`;
        await env.IMAGES.put(`avatars/${key}`, bytes, { httpMetadata: { contentType: kind } });
        const old = await deps.dir.setAvatar(me.id, key);
        if (old) await env.IMAGES.delete(`avatars/${old}`);
        return Response.json({ profile: await deps.dir.profile(me.id) });
      }
      const key = /^\/api\/avatars\/(p_[a-z0-9]+-[a-f0-9]{8})$/.exec(url.pathname)?.[1];
      const found = key ? await env.IMAGES.get(`avatars/${key}`) : null;
      if (!found) return text(404, 'No such picture.');
      // A new picture gets a new address, so this one never changes.
      return new Response(found.body, { headers: { 'content-type': found.httpMetadata?.contentType ?? 'image/png', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
    }

    // Signing in, canvases, invites, linking a Mac.
    const api = await handleApi(request, apiDeps(env));
    if (api) return api;

    // Metadata is in the initial HTML, so chat link crawlers need neither JavaScript nor sign-in.
    if (request.method === 'GET' || request.method === 'HEAD') {
      const preview = await socialPreview(url, apiDeps(env).dir);
      if (preview) {
        const page = await env.ASSETS.fetch(new Request(new URL('/', url), { method: 'GET' }));
        const headers = new Headers(page.headers);
        headers.delete('content-length'); headers.delete('etag'); headers.delete('content-encoding');
        headers.set('cache-control', 'private, no-store');
        headers.set('referrer-policy', 'no-referrer');
        headers.set('content-security-policy', "frame-ancestors 'none'");
        headers.set('x-frame-options', 'DENY');
        return new Response(request.method === 'HEAD' ? null : withSocialHead(await page.text(), preview), { status: page.status, headers });
      }
    }

    const path = /^\/c\/([A-Za-z0-9_-]{1,64})(\/.*)?$/.exec(url.pathname);
    if (!path) return unframed(await env.ASSETS.fetch(request));
    const canvasId = path[1]!, rest = path[2] ?? '';

    // The log, live: a person's canvas on /sync, a host's daemon on /host.
    if (rest === '/sync' || rest === '/host') {
      if (request.headers.get('upgrade') !== 'websocket') return text(426, 'Expected a WebSocket.');
      // A page elsewhere must not be able to open a socket here with this browser's sign-in.
      const origin = request.headers.get('origin');
      if (rest === '/sync' && origin !== url.origin) return text(403, 'Not allowed from here.');
      const who = await identify(request, env, rest === '/host' ? 'host' : 'person', canvasId);
      if (!who) return text(401, 'Not signed in.');
      return env.ROOMS.get(env.ROOMS.idFromName(canvasId)).fetch(new Request(request, { headers: roomHeaders(request.headers, who, canvasId) }));
    }

    // A Mac's simulator, live: the Mac sends on /stream/host, people watch on /stream/view?host=<that Mac>.
    if (rest === '/stream/host' || rest === '/stream/view') {
      if (request.headers.get('upgrade') !== 'websocket') return text(426, 'Expected a WebSocket.');
      const viewing = rest === '/stream/view';
      if (viewing && request.headers.get('origin') !== url.origin) return text(403, 'Not allowed from here.');
      const who = await identify(request, env, viewing ? 'person' : 'host', canvasId);
      if (!who) return text(401, 'Not signed in.');
      const host = who.kind === 'host' ? who.host : (url.searchParams.get('host') ?? '');
      if (!hostId.test(host)) return text(400, 'Which Mac?');
      return env.ROOMS.get(env.ROOMS.idFromName(canvasId)).fetch(new Request(request, { headers: roomHeaders(request.headers, who, canvasId, host) }));
    }

    // A lane's app, built for the simulator. Its Mac puts it here; another Mac on the canvas pulls it to run.
    // Kept per Mac: a build is stored under the Mac that sent it, so one Mac can never replace another's, and
    // a Mac pulling it names whose it wants (?host=), the Mac its owner agreed to trust.
    const build = /^\/builds\/(v_[A-Za-z0-9]{6,40})$/.exec(rest);
    if (build) {
      const version = build[1]!;
      const who = await identify(request, env, 'host', canvasId);
      if (!who || who.kind !== 'host') return text(401, 'Not signed in.');
      if (request.method === 'PUT') {
        const size = Number(request.headers.get('content-length'));
        if (!request.body || !(size > 0) || size > 90_000_000) return text(413, 'A build can be at most 90 MB.');
        await env.IMAGES.put(`${canvasId}/builds/${who.host}/${version}.zip`, request.body, { httpMetadata: { contentType: 'application/zip' }, customMetadata: { host: who.host } });
        return text(200, 'Stored.');
      }
      if (request.method !== 'GET') return text(405, 'Not allowed.');
      // Only a Mac pulls a build: it is run there, after that Mac's owner has agreed to it.
      const from = url.searchParams.get('host');
      if (from !== null && !hostId.test(from)) return text(400, 'Which Mac?');
      // Without ?host=, the one place builds were kept before they were kept per Mac. This goes once those
      // old builds have aged out and every daemon sends ?host=.
      const found = await env.IMAGES.get(from ? `${canvasId}/builds/${from}/${version}.zip` : `${canvasId}/builds/${version}.zip`);
      return found ? new Response(found.body, { headers: { 'content-type': 'application/zip', 'cache-control': 'private, no-store' } }) : text(404, 'No such build.');
    }

    // Pictures. A host puts them; anyone on the canvas may look.
    // Each Mac's pictures are kept under that Mac (`<canvas>/hosts/<host>/<hash>`): a picture's name is a hash of
    // the Mac's original pixels, but what is sent is a smaller copy, so the Worker cannot check the bytes against
    // the name. Kept per Mac, no Mac can put a picture where another Mac's is looked for. A page names whose it
    // wants with `?host=`. Without it (pages from before), the canvas-wide copy is served: the first Mac's to finish.
    const image = /^\/images\/([0-9a-f]{32})(?:@(\d{2,4}))?$/.exec(rest);
    if (image) {
      const hash = image[1]!, width = image[2];
      const full = `${canvasId}/${hash}`;
      const mine = (host: string) => `${canvasId}/hosts/${host}/${hash}`;
      if (request.method === 'PUT') {
        const who = await identify(request, env, 'host', canvasId);
        if (!who || who.kind !== 'host') return text(401, 'Not signed in.');
        if (width && !thumbnailWidths.includes(Number(width) as (typeof thumbnailWidths)[number])) return text(400, 'Not a width we keep.');
        const size = Number(request.headers.get('content-length'));
        if (!request.body || !(size > 0) || size > MAX_ROOM_PICTURE_BYTES) return text(413, 'A picture can be at most 12 MB.');
        const bytes = await request.arrayBuffer();
        const meta = { httpMetadata: { contentType: pictureType(request.headers.get('content-type')) }, customMetadata: { host: who.host } };
        await env.IMAGES.put(width ? `${mine(who.host)}@${width}` : mine(who.host), bytes, meta);
        // The canvas-wide copy, for pages that do not say whose: the first Mac's to finish its full copy keeps it.
        // Narrow copies come first and the full one last, so the full one is what decides. Pictures from before
        // carry no Mac and are nobody's to change. Another Mac's is never replaced, and not refused either: this
        // Mac's own copy is already kept above.
        const whose = async (key: string) => { const there = await env.IMAGES.head(key); return there ? (there.customMetadata?.host ?? '') : undefined; };
        const owner = await whose(full);
        if (owner === undefined || owner === who.host) {
          await env.IMAGES.put(width ? `${full}@${width}` : full, bytes, meta);
          // The full copy is here: narrow ones another Mac sent before it are dropped, and the full one is shown instead.
          if (!width) {
            for (const narrow of thumbnailWidths) {
              const other = await whose(`${full}@${narrow}`);
              if (other !== undefined && other !== who.host) await env.IMAGES.delete(`${full}@${narrow}`);
            }
          }
        }
        return text(200, 'Stored.');
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'Not allowed.');
      const asHost = await identify(request, env, 'host', canvasId);
      if (!asHost && !(await identify(request, env, 'person', canvasId))) return text(401, 'Not signed in.');
      // Whose: as asked, or a Mac asking about its own.
      const named = url.searchParams.get('host');
      if (named !== null && !hostId.test(named)) return text(400, 'Which Mac?');
      const host = named ?? (asHost?.kind === 'host' ? asHost.host : undefined);
      // The narrowest copy at least as wide as asked for, else the full picture.
      const asked = Number(url.searchParams.get('w')) || undefined;
      const bucket = width ? Number(width) : asked ? thumbnailWidths.find((w) => w >= asked) : undefined;
      // A Mac asking whether it already sent a picture means its own copy; a page falls back to the canvas-wide one,
      // and to the copies from before pictures were kept per Mac.
      const keys = host ? [mine(host), ...(asHost?.kind === 'host' && !named ? [] : [full])] : [full];
      if (request.method === 'HEAD') {
        for (const key of keys) if (await env.IMAGES.head(bucket && width ? `${key}@${bucket}` : key)) return text(200, '');
        return text(404, '');
      }
      let found: R2ObjectBody | null = null;
      for (const key of keys) {
        found = (bucket ? await env.IMAGES.get(`${key}@${bucket}`) : null) ?? (await env.IMAGES.get(key));
        if (found) break;
      }
      if (!found) return text(404, 'No such picture.');
      // Named by what it shows, so it never changes: keep it for good, but only in this person's browser.
      return new Response(found.body, { headers: { 'content-type': pictureType(found.httpMetadata?.contentType), 'cache-control': 'private, max-age=31536000, immutable', etag: found.httpEtag, 'x-content-type-options': 'nosniff' } });
    }

    // A still's details (`Frame.details`): its regions and change boxes, kept beside the log. Unlike a picture, what
    // a Mac sends is the very bytes the name is the hash of, so the room checks it and keeps one copy for the canvas.
    const details = /^\/details\/([0-9a-f]{32})$/.exec(rest);
    if (details) {
      const key = `${canvasId}/details/${details[1]}`;
      if (request.method === 'PUT') {
        const who = await identify(request, env, 'host', canvasId);
        if (!who || who.kind !== 'host') return text(401, 'Not signed in.');
        const size = Number(request.headers.get('content-length'));
        if (!request.body || !(size > 0) || size > 2_000_000) return text(413, 'Details can be at most 2 MB.');
        const bytes = await request.arrayBuffer();
        if (await detailsName(bytes) !== details[1]) return text(400, 'The details do not match their name.');
        // Checked as a frame's regions are in the log: every region and box, none too many, no text too long.
        let parsed: unknown;
        try { parsed = JSON.parse(new TextDecoder().decode(bytes)); } catch { parsed = undefined; }
        if (!readDetails(parsed, false)) return text(400, 'These are not a still’s details.');
        await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: 'application/json' }, customMetadata: { host: who.host } });
        return text(200, 'Stored.');
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'Not allowed.');
      if (!(await identify(request, env, 'host', canvasId)) && !(await identify(request, env, 'person', canvasId))) return text(401, 'Not signed in.');
      if (request.method === 'HEAD') return text((await env.IMAGES.head(key)) ? 200 : 404, '');
      const found = await env.IMAGES.get(key);
      if (!found) return text(404, 'No such details.');
      return new Response(found.body, { headers: { 'content-type': 'application/json', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
    }

    // Anything else under /c/<canvas> is the page itself.
    if (request.method !== 'GET') return text(404, 'Not found.');
    return unframed(await env.ASSETS.fetch(new Request(new URL('/', url), request)));
  },
} satisfies ExportedHandler<Env>;

/** The name a still's details go by: the first 32 hex digits of the sha256 of their bytes, as the Mac names them. */
export async function detailsName(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
