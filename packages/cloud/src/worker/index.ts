// The Worker in front of every shared canvas. It decides who a request is from, then hands sockets to the
// canvas's room and pictures to R2. Everything else is a file of the canvas page.
import { thumbnailWidths } from '@avec/protocol';
import { socialPreview, withSocialHead } from '../social.ts';
import { handleApi, signedIn } from '../api.ts';
import { apiDeps, devLogin, identify, type Env } from './auth.ts';

export { CanvasRoom } from './room.ts';

const text = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const login = await devLogin(url, env);
    if (login) return login;

    // Firebase's own sign-in pages, passed through under our address. Google then says "Sign in to avec.dev",
    // not the project's Firebase address, and the browser sees one site instead of two.
    if (url.pathname.startsWith('/__/') && env.FIREBASE_PROJECT) {
      return fetch(new Request(new URL(url.pathname + url.search, `https://${env.FIREBASE_PROJECT}.firebaseapp.com`), request));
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
        return new Response(request.method === 'HEAD' ? null : withSocialHead(await page.text(), preview), { status: page.status, headers });
      }
    }

    const path = /^\/c\/([A-Za-z0-9_-]{1,64})(\/.*)?$/.exec(url.pathname);
    if (!path) return env.ASSETS.fetch(request);
    const canvasId = path[1]!, rest = path[2] ?? '';

    // The log, live: a person's canvas on /sync, a host's daemon on /host.
    if (rest === '/sync' || rest === '/host') {
      if (request.headers.get('upgrade') !== 'websocket') return text(426, 'Expected a WebSocket.');
      // A page elsewhere must not be able to open a socket here with this browser's sign-in.
      const origin = request.headers.get('origin');
      if (rest === '/sync' && origin !== url.origin) return text(403, 'Not allowed from here.');
      const who = await identify(request, env, rest === '/host' ? 'host' : 'person', canvasId);
      if (!who) return text(401, 'Not signed in.');
      const headers = new Headers(request.headers);
      headers.set('x-avec-who', encodeURIComponent(JSON.stringify(who)));
      headers.set('x-avec-canvas', canvasId);
      return env.ROOMS.get(env.ROOMS.idFromName(canvasId)).fetch(new Request(request, { headers }));
    }

    // A Mac's simulator, live: the Mac sends on /stream/host, people watch on /stream/view?host=<that Mac>.
    if (rest === '/stream/host' || rest === '/stream/view') {
      if (request.headers.get('upgrade') !== 'websocket') return text(426, 'Expected a WebSocket.');
      const viewing = rest === '/stream/view';
      if (viewing && request.headers.get('origin') !== url.origin) return text(403, 'Not allowed from here.');
      const who = await identify(request, env, viewing ? 'person' : 'host', canvasId);
      if (!who) return text(401, 'Not signed in.');
      const host = who.kind === 'host' ? who.host : (url.searchParams.get('host') ?? '');
      if (!/^host_[A-Za-z0-9]{3,40}$/.test(host)) return text(400, 'Which Mac?');
      const headers = new Headers(request.headers);
      headers.set('x-avec-who', encodeURIComponent(JSON.stringify(who)));
      headers.set('x-avec-canvas', canvasId);
      headers.set('x-avec-stream', host);
      return env.ROOMS.get(env.ROOMS.idFromName(canvasId)).fetch(new Request(request, { headers }));
    }

    // A lane's app, built for the simulator. Its Mac puts it here; another Mac on the canvas pulls it to run.
    const build = /^\/builds\/(v_[A-Za-z0-9]{6,40})$/.exec(rest);
    if (build) {
      const key = `${canvasId}/builds/${build[1]}.zip`;
      if (request.method === 'PUT') {
        if (!(await identify(request, env, 'host', canvasId))) return text(401, 'Not signed in.');
        const size = Number(request.headers.get('content-length'));
        if (!request.body || !(size > 0) || size > 90_000_000) return text(413, 'A build can be at most 90 MB.');
        await env.IMAGES.put(key, request.body, { httpMetadata: { contentType: 'application/zip' } });
        return text(200, 'Stored.');
      }
      if (request.method !== 'GET') return text(405, 'Not allowed.');
      // Only a Mac pulls a build: it is run there, after that Mac's owner has agreed to it.
      if (!(await identify(request, env, 'host', canvasId))) return text(401, 'Not signed in.');
      const found = await env.IMAGES.get(key);
      return found ? new Response(found.body, { headers: { 'content-type': 'application/zip', 'cache-control': 'private, no-store' } }) : text(404, 'No such build.');
    }

    // Pictures. A host puts them; anyone on the canvas may look.
    const image = /^\/images\/([0-9a-f]{32})(?:@(\d{2,4}))?$/.exec(rest);
    if (image) {
      const hash = image[1]!, width = image[2];
      if (request.method === 'PUT') {
        if (!(await identify(request, env, 'host', canvasId))) return text(401, 'Not signed in.');
        if (width && !thumbnailWidths.includes(Number(width) as (typeof thumbnailWidths)[number])) return text(400, 'Not a width we keep.');
        const size = Number(request.headers.get('content-length'));
        if (!request.body || !(size > 0) || size > 12_000_000) return text(413, 'A picture can be at most 12 MB.');
        await env.IMAGES.put(`${canvasId}/${hash}${width ? `@${width}` : ''}`, request.body, { httpMetadata: { contentType: request.headers.get('content-type') ?? 'image/webp' } });
        return text(200, 'Stored.');
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'Not allowed.');
      if (!(await identify(request, env, 'person', canvasId)) && !(await identify(request, env, 'host', canvasId))) return text(401, 'Not signed in.');
      // The narrowest copy at least as wide as asked for, else the full picture.
      const asked = Number(url.searchParams.get('w')) || undefined;
      const bucket = width ? Number(width) : asked ? thumbnailWidths.find((w) => w >= asked) : undefined;
      const key = `${canvasId}/${hash}`;
      if (request.method === 'HEAD') return (await env.IMAGES.head(bucket && width ? `${key}@${bucket}` : key)) ? text(200, '') : text(404, '');
      const found = (bucket ? await env.IMAGES.get(`${key}@${bucket}`) : null) ?? (await env.IMAGES.get(key));
      if (!found) return text(404, 'No such picture.');
      // Named by what it shows, so it never changes: keep it for good, but only in this person's browser.
      return new Response(found.body, { headers: { 'content-type': found.httpMetadata?.contentType ?? 'image/webp', 'cache-control': 'private, max-age=31536000, immutable', etag: found.httpEtag } });
    }

    // Anything else under /c/<canvas> is the page itself.
    if (request.method !== 'GET') return text(404, 'Not found.');
    return env.ASSETS.fetch(new Request(new URL('/', url), request));
  },
} satisfies ExportedHandler<Env>;
