// What the Worker tells a canvas's room about a connection. The room believes these headers, so they are
// built here from nothing: a client's own `x-avec-…` headers never reach it.

import type { Who } from './core.ts';

/**
 * The headers a room is handed for a WebSocket the Worker has checked: the upgrade itself, who it is, which
 * canvas, and for a simulator stream which Mac's. Nothing else the client sent goes along.
 */
export function roomHeaders(from: Headers, who: Who, canvasId: string, stream?: string): Headers {
  const headers = new Headers();
  // The runtime needs these to hand the socket on; none of them is something the room trusts.
  for (const name of ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
    const value = from.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set('x-avec-who', encodeURIComponent(JSON.stringify(who)));
  headers.set('x-avec-canvas', canvasId);
  if (stream !== undefined) headers.set('x-avec-stream', stream);
  return headers;
}

/**
 * Which Mac's stream a room connection carries, from the headers the Worker built, or undefined for a log
 * connection. A Mac may only ever send its own stream: told otherwise, the connection is refused (null).
 */
export function streamOf(headers: Headers, who: Who): string | undefined | null {
  const stream = headers.get('x-avec-stream') ?? undefined;
  if (stream !== undefined && who.kind === 'host' && stream !== who.host) return null;
  return stream;
}
