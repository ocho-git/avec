// Which page this is, from its address. Pure. The room serves the same page for every path.
//
//   /c/<canvasId>[/…]     a shared canvas
//   /join/<code>          an invite
//   /link?code=xxxx-xxxx  a Mac asking to be linked
//   anything else         home: your canvases (or, served by the daemon on this Mac, its canvas)

export type Route =
  | { page: 'canvas'; canvasId: string }
  | { page: 'join'; code: string }
  | { page: 'link'; code: string }
  | { page: 'home'; list: boolean };

export function routeOf(location: { pathname: string; search: string }): Route {
  const canvas = /^\/c\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(location.pathname);
  if (canvas) return { page: 'canvas', canvasId: canvas[1]! };
  const join = /^\/join\/([A-Za-z0-9_-]{8,200})\/?$/.exec(location.pathname);
  if (join) return { page: 'join', code: join[1]! };
  const params = new URLSearchParams(location.search);
  if (/^\/link\/?$/.test(location.pathname)) return { page: 'link', code: (params.get('code') ?? '').trim().toLowerCase() };
  return { page: 'home', list: params.has('list') };
}

/** Whether this address is the end of a sign-in link sent by email (Firebase adds these). */
export function isEmailSignInLink(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get('mode') === 'signIn' && params.has('oobCode');
}

/** The address without what Firebase added to it, once the sign-in is done. */
export function withoutSignInParams(location: { pathname: string; search: string; hash: string }): string {
  const params = new URLSearchParams(location.search);
  for (const key of ['mode', 'oobCode', 'apiKey', 'lang', 'continueUrl', 'tenantId']) params.delete(key);
  const search = params.toString();
  return `${location.pathname}${search ? `?${search}` : ''}${location.hash}`;
}

/** Development sign-in exists only where the page runs on this machine. */
export function isLocalHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}
