// Spike 4. Passes every request, streams and WebSockets included, to serve-sim on the Mac.
// The forwarded headers make serve-sim treat the request as remote, so its auth token is required.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-for', request.headers.get('cf-connecting-ip') ?? 'unknown');
    headers.set('x-forwarded-host', url.host);
    headers.set('x-forwarded-proto', 'https');
    const upstream = new Request(`http://127.0.0.1:3210${url.pathname}${url.search}`, {
      method: request.method, headers, body: request.body, redirect: 'manual',
    });
    try {
      return await env.SIM.fetch(upstream);
    } catch (err) {
      return new Response(`Mac not reachable: ${err.message}`, { status: 502 });
    }
  },
};
