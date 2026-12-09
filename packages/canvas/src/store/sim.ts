// Talking to the daemon about the lane's simulator: whether there is one, its stream, touches, and opening a
// state's preview (or the app) in it. All at the daemon's own address.
import type { SimMessage } from '../model/sim.ts';

export type SimInfo =
  | { kind: 'live'; lane: string; busy: boolean; screen: { width: number; height: number }; own?: OwnSimulator }
  /** No simulator for the lane yet; the daemon's reason says what to do. */
  | { kind: 'none'; reason: string }
  /** The daemon did not answer. */
  | { kind: 'down' };

/** Where the project's stills are taken: Avec's own simulator (empty until it is a copy of the person's), or theirs. */
export interface OwnSimulator { inMine: boolean; empty: boolean }

/** Asks Avec to copy the person's simulator into its own now, or to take stills in theirs, or in its own again. */
export async function ownSimulator(base: string, action: 'copy' | 'use-mine' | 'use-avec'): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const res = await fetch(`${base}/sim/own`, { method: 'POST', body: JSON.stringify({ action }) });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, reason: body.error ?? 'That did not work.' };
  } catch {
    return { ok: false, reason: 'The daemon is not answering.' };
  }
}

export function streamUrl(base: string): string {
  return `${base}/sim/stream.mjpeg`;
}

export async function simInfo(base: string, signal?: AbortSignal): Promise<SimInfo> {
  try {
    const res = await fetch(`${base}/sim`, { signal: signal ?? null, cache: 'no-store' });
    const body = (await res.json().catch(() => ({}))) as { lane?: string; busy?: boolean; screen?: { width?: number; height?: number }; own?: { inMine?: unknown; empty?: unknown }; error?: string };
    if (res.status === 404) return { kind: 'none', reason: body.error ?? 'No simulator yet.' };
    if (!res.ok || !body.screen?.width || !body.screen.height) return { kind: 'down' };
    const own = body.own ? { own: { inMine: body.own.inMine === true, empty: body.own.empty === true } } : {};
    return { kind: 'live', lane: body.lane ?? '', busy: body.busy === true, screen: { width: body.screen.width, height: body.screen.height }, ...own };
  } catch {
    return { kind: 'down' };
  }
}

/** Opens a state's preview live, or the app itself. Waits behind a capture, so it can take a while. */
export async function openInSim(base: string, what: { screenId: string; stateId?: string | undefined; appearance?: 'light' | 'dark' } | { app: true }): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    // Sent as plain text, like a picture upload: a simple request, with no preflight from the dev server's origin.
    const res = await fetch(`${base}/sim/open`, { method: 'POST', body: JSON.stringify(what) });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, reason: body.error ?? 'The simulator did not open it.' };
  } catch {
    return { ok: false, reason: 'The daemon did not answer.' };
  }
}

/** What is on the simulator's screen now, stored as a picture. Refused while a capture has the simulator. */
export async function keepStill(base: string): Promise<{ ok: true; hash: string; width: number; height: number; scale: number } | { ok: false; reason: string }> {
  try {
    const res = await fetch(`${base}/sim/still`, { method: 'POST' });
    const body = (await res.json().catch(() => ({}))) as { hash?: string; width?: number; height?: number; scale?: number; error?: string };
    if (!res.ok || !body.hash || !body.width || !body.height) return { ok: false, reason: body.error ?? 'The simulator did not give a picture.' };
    return { ok: true, hash: body.hash, width: body.width, height: body.height, scale: body.scale ?? 1 };
  } catch {
    return { ok: false, reason: 'The daemon did not answer.' };
  }
}

/** The touch socket: opened with the panel, kept while it is open, reopened on the next touch when it drops. */
export class TouchLine {
  private ws: WebSocket | null = null;
  private queue: string[] = [];
  private closed = false;
  private readonly base: string;
  constructor(base: string) {
    this.base = base;
  }

  send(message: SimMessage): void {
    if (this.closed) return;
    const text = JSON.stringify(message);
    const ws = this.socket();
    if (ws.readyState === WebSocket.OPEN) ws.send(text);
    // A touch made while the line opens goes out once it is open; only the start of a gesture waits that long.
    else if (this.queue.length < 64) this.queue.push(text);
  }

  /** Opens the line ahead of the first touch, so a quick tap does not wait on it. */
  connect(): void {
    if (!this.closed) this.socket();
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    this.ws?.close();
    this.ws = null;
  }

  private socket(): WebSocket {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return this.ws;
    const target = new URL(`${this.base}/sim/input`, location.href);
    target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = target.href;
    const ws = new WebSocket(url);
    ws.onopen = () => {
      for (const text of this.queue) ws.send(text);
      this.queue = [];
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
    };
    this.ws = ws;
    return ws;
  }
}
