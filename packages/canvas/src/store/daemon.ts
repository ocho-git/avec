// The canvas side of the log sync in `@avec/protocol` (wire.ts), against the contract in
// docs/build/M0-protocol.md: say hello with the last sequence number we have, get `welcome`,
// then entries in order, first to catch up and then as they happen. Proposals go the same way.
import { isSignable, parseServerMessage, type ClientMessage, type ConversationResult, type Op, type Presence, type SelectedPick } from '@avec/protocol';
import { retry, watchLine, type Liveness, type PageEvents } from './connection.ts';
import { signOp } from './device-key.ts';
import type { LogSource, ProposeResult, SourceHandle, SourceSink, UploadResult } from './source.ts';

export const DAEMON_HTTP = 'http://127.0.0.1:4747';
export const DAEMON_SYNC = 'ws://127.0.0.1:4747/sync';

/** The part of a WebSocket this uses, so tests can pass a stand-in. */
export interface Socket {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface DaemonOptions {
  url?: string;
  imageBase?: string;
  canvasId?: string;
  /** `room` for a shared canvas: the same protocol, served by the room instead of the daemon. */
  name?: 'daemon' | 'room';
  /**
   * Sends the text frame `ping` this often once connected, and ignores `pong`. The room answers those without
   * waking up, and tells a dead connection from an idle one by them. Off for the daemon.
   */
  heartbeatMs?: number;
  /** How long to wait for `welcome` before giving up on a first connection. */
  welcomeTimeoutMs?: number;
  /** Delays between tries after a connection that worked has dropped. The last one repeats. */
  retryMs?: readonly number[];
  /** How long a proposal may wait for its answer. */
  proposeTimeoutMs?: number;
  open?: (url: string) => Socket;
  /** Where the page says it is back (online, shown again). The window's, unless a test passes its own. */
  page?: PageEvents;
  /** How long a ping may go unanswered before the line counts as dead. */
  answerMs?: number;
}

let proposals = 0;

/**
 * The daemon's log over its WebSocket. Fails quietly: if the first connection never gets
 * a `welcome`, the status becomes `failed` and nothing is retried, so the caller can fall back.
 * Once it has worked, a drop is retried from the last entry we have.
 */
export function daemonSource(options: DaemonOptions = {}): LogSource {
  const url = options.url ?? DAEMON_SYNC;
  const canvasId = options.canvasId ?? 'local';
  const welcomeTimeoutMs = options.welcomeTimeoutMs ?? 1500;
  const proposeTimeoutMs = options.proposeTimeoutMs ?? 10000;
  const retryMs = options.retryMs ?? [500, 1000, 2000, 5000];
  const open = options.open ?? ((u: string) => new WebSocket(u) as unknown as Socket);
  const imageBase = options.imageBase ?? DAEMON_HTTP;

  const heartbeatMs = options.heartbeatMs ?? 0;

  return {
    name: options.name ?? 'daemon',
    imageBase,
    cacheKey: `${options.name ?? 'daemon'}|${url}|${canvasId}`,
    start(sink: SourceSink): SourceHandle {
      let stopped = false;
      let everWelcomed = false;
      let socket: Socket | null = null;
      /** The open line's watch: a ping on the beat, and a check when the page comes back. */
      let line: Liveness | undefined;
      /** The server said it answers `ping` with `pong`. */
      let pongs = false;
      /** Welcomed as this Mac's owner's own page. */
      let ownerPage = false;
      let live = false;
      /** The log our entries came from, as named in its first welcome, or as kept in the browser from before. */
      let logId: string | undefined = sink.knownLogId?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const pending = new Map<string, { resolve: (r: ProposeResult) => void; timer: ReturnType<typeof setTimeout> }>();
      const commands = new Map<string, { resolve: (r: ConversationResult) => void; timer: ReturnType<typeof setTimeout> }>();
      const commandDone = (result: ConversationResult) => {
        const p = commands.get(result.id); if (!p) return;
        clearTimeout(p.timer); commands.delete(result.id); p.resolve(result);
      };

      const settle = (id: string, result: ProposeResult) => {
        const p = pending.get(id);
        if (!p) return;
        clearTimeout(p.timer);
        pending.delete(id);
        p.resolve(result);
      };
      const failAll = (reason: string) => {
        for (const id of [...pending.keys()]) settle(id, { ok: false, reason });
        for (const id of commands.keys()) commandDone({ id, ok: false, reason });
      };

      const connect = () => {
        if (stopped) return;
        let welcomed = false;
        /** A second hello is out: what comes before its welcome is for the first. */
        let rehello = false;
        let catchupHead = 0;
        let closed = false;
        let ws: Socket;
        try {
          ws = open(url);
        } catch {
          sink.status('failed');
          return;
        }
        socket = ws;
        const send = (message: ClientMessage) => ws.send(JSON.stringify(message));

        const end = () => {
          if (closed) return;
          closed = true;
          live = false;
          clearTimeout(timer);
          line?.stop();
          if (socket === ws) socket = null;
          try {
            ws.close();
          } catch {
            // Already closed.
          }
          // An answer that was on its way is lost with the connection. The entry may still have been appended.
          failAll('The connection dropped before the answer came. Check whether it arrived.');
          // Who is listening is not known again until the daemon says so.
          sink.listening?.(null);
          sink.hosts?.(null);
          sink.people?.({ t: 'drop' });
          if (stopped) return;
          if (!everWelcomed) {
            sink.status('failed');
            // A room is tried again, so a page that could not connect at first connects once it can (the sign-in
            // gate shows meanwhile). The daemon on this Mac is not: the page falls back to something else.
            if (options.name === 'room') again.later();
            return;
          }
          sink.status('reconnecting');
          again.later();
        };

        timer = setTimeout(() => {
          if (!welcomed) end();
        }, welcomeTimeoutMs);

        ws.onopen = () => {
          send({ t: 'hello', canvasId, since: sink.seq() });
          // A line that stops answering is dead even if no close event ever comes (a laptop asleep, a network
          // change): pinged on the beat, checked when the page comes back, and tried again when nothing answers.
          line?.stop();
          // Only a server that answers pings is judged by them: every room does, a daemon says so in its welcome.
          line = watchLine({ ping: () => ws.send('ping'), dead: end, beatMs: heartbeatMs, answers: () => options.name === 'room' || pongs, ...(options.answerMs ? { answerMs: options.answerMs } : {}), ...(options.page ? { page: options.page } : {}) });
        };
        ws.onmessage = (event) => {
          if (closed || stopped) return;
          line?.heard();
          if (event.data === 'pong') return;
          const message = typeof event.data === 'string' ? parseServerMessage(event.data) : null;
          if (!message) return;
          if (message.t === 'welcome') {
            rehello = false;
            // What this browser kept is shown only now, and only if it was kept for this person and this log.
            if (sink.welcomed?.({ ...(message.person ? { person: message.person } : {}), ...(message.logId ? { logId: message.logId } : {}) }) === 'dropped') {
              rehello = true;
              send({ t: 'hello', canvasId, since: 0 });
              return;
            }
            welcomed = true;
            everWelcomed = true;
            live = true;
            pongs = message.pong === true;
            ownerPage = message.owner === true;
            again.worked();
            clearTimeout(timer);
            catchupHead = message.head;
            // Welcome is not the data. A stalled initial replay must reconnect too.
            if (message.head > sink.seq()) timer = setTimeout(end, welcomeTimeoutMs);
            // The log on the other side is not the one we hold: it was replaced while this page was open
            // (another name, or shorter than what we have). Everything here describes a canvas that is gone,
            // lanes included, so drop it and read the new log from the start.
            const replaced = (logId !== undefined && message.logId !== undefined && message.logId !== logId) || message.head < sink.seq();
            if (message.logId !== undefined) { logId = message.logId; sink.logIdIs?.(message.logId); }
            sink.you?.(message.you ?? null);
            if (replaced) {
              clearTimeout(timer);
              timer = setTimeout(end, welcomeTimeoutMs);
              sink.reset();
              rehello = true;
              send({ t: 'hello', canvasId, since: 0 });
              return;
            }
            // Nothing to catch up on: we are ready now. Otherwise wait for the entries.
            if (message.head <= sink.seq()) sink.status('ready');
          } else if (message.t === 'entries') {
            // Entries from before a second hello are for what was dropped: the next welcome starts again.
            if (rehello) return;
            const fits = sink.entries(message.entries);
            // A gap means we missed something. Start again from what we have.
            if (!fits) end();
            else {
              clearTimeout(timer);
              // Ready means caught up to the head the welcome named, not the first batch of it: what is worked out
              // from the whole log (who has seen what, what to tell) must not start from part of it.
              if (sink.seq() < catchupHead) timer = setTimeout(end, welcomeTimeoutMs);
              else sink.status('ready');
            }
          } else if (message.t === 'progress') {
            sink.progress?.(message.progress);
          } else if (message.t === 'listening') {
            sink.listening?.(message.lanes);
          } else if (message.t === 'chatStatus') {
            sink.chatStatus?.(message.laneId, message.words);
          } else if (message.t === 'reporting') {
            sink.reporting?.(message.laneId, message.state);
          } else if (message.t === 'simulatorStopped') {
            sink.simulatorStopped?.(message.laneId, message.stopped);
          } else if (message.t === 'show') {
            sink.show?.({ laneId: message.laneId, ...(message.screenId ? { screenId: message.screenId } : {}), ...(message.stateId ? { stateId: message.stateId } : {}), ...(message.threadId ? { threadId: message.threadId } : {}) });
          } else if (message.t === 'hosts') {
            sink.hosts?.(message.online);
          } else if (message.t === 'here' || message.t === 'presence' || message.t === 'left') {
            sink.people?.(message);
          } else if (message.t === 'conversation') {
            sink.conversation?.(message.update);
          } else if (message.t === 'conversationResult') {
            commandDone(message.result);
          } else if (message.t === 'chat') {
            sink.chat?.(message.laneId, message.items, message.reset === true, message.closed);
          } else if (message.t === 'ack') {
            settle(message.id, { ok: true, seq: message.seq });
          } else if (message.t === 'reject') {
            settle(message.id, { ok: false, reason: message.reason });
          }
        };
        ws.onerror = () => end();
        ws.onclose = () => end();
      };

      const again = retry(connect, { delays: retryMs, ...(options.page ? { page: options.page } : {}) });
      sink.status('connecting');
      connect();
      return {
        sendConversations(targets) {
          if (!live || !socket) return false;
          try { socket.send(JSON.stringify({ t: 'conversations', targets } satisfies ClientMessage)); return true; } catch { return false; }
        },
        conversationCommand(command) {
          if (!live || !socket) return Promise.resolve({ id: command.id, ok: false, reason: 'Not connected to the Mac.' });
          const ws = socket;
          return new Promise((resolve) => {
            const timer = setTimeout(() => commandDone({ id: command.id, ok: false, reason: 'No answer yet. Check the conversation before retrying.' }), proposeTimeoutMs);
            commands.set(command.id, { resolve, timer });
            try { ws.send(JSON.stringify({ t: 'conversationCommand', command } satisfies ClientMessage)); }
            catch { commandDone({ id: command.id, ok: false, reason: 'The connection dropped. Check whether the message arrived.' }); }
          });
        },
        stop() {
          stopped = true;
          clearTimeout(timer);
          line?.stop();
          again.stop();
          failAll('Stopped.');
          try {
            socket?.close();
          } catch {
            // Already closed.
          }
        },
        sendChat(laneId: string | null): boolean {
          if (!live || !socket) return false;
          try {
            socket.send(JSON.stringify({ t: 'chat', laneId } satisfies ClientMessage));
            return true;
          } catch {
            return false;
          }
        },
        sendInView(laneId: string, keys: string[]): void {
          if (!live || !socket) return;
          try { socket.send(JSON.stringify({ t: 'inView', laneId, keys: keys.slice(0, 500) } satisfies ClientMessage)); } catch { /* Only an order hint. */ }
        },
        ownerPage: () => ownerPage,
        sendSelected(laneId: string, pick: SelectedPick | null): boolean {
          // The owner's own page only: the viewer beside a chat never sends one (its daemon ignores it too).
          if (!live || !socket || !ownerPage) return false;
          try { socket.send(JSON.stringify({ t: 'selected', laneId, pick } satisfies ClientMessage)); return true; } catch { return false; }
        },
        sendPresence(presence: Presence): boolean {
          if (!live || !socket) return false;
          try {
            socket.send(JSON.stringify({ t: 'presence', presence } satisfies ClientMessage));
            return true;
          } catch {
            return false;
          }
        },
        async upload(file: Blob): Promise<UploadResult> {
          try {
            // Raw bytes with no type of their own: a plain request, so a canvas on another port needs no preflight.
            const response = await fetch(`${imageBase}/images`, { method: 'POST', body: new Blob([await file.arrayBuffer()]) });
            const text = await response.text();
            if (!response.ok) {
              let reason = text.trim();
              try {
                reason = String((JSON.parse(text) as { error?: unknown }).error ?? reason);
              } catch {
                // Plain text.
              }
              return { ok: false, reason: reason || `The Mac that holds this canvas said ${response.status}.` };
            }
            const body = JSON.parse(text) as { hash?: unknown; width?: unknown; height?: unknown };
            if (typeof body.hash !== 'string' || typeof body.width !== 'number' || typeof body.height !== 'number') return { ok: false, reason: 'The answer was not understood.' };
            return { ok: true, hash: body.hash, width: body.width, height: body.height };
          } catch {
            return { ok: false, reason: 'Could not reach the Mac that holds this canvas.' };
          }
        },
        async propose(op: Op) {
          if (!socket || !live) return { ok: false, reason: 'Not connected to the Mac that holds this canvas.' };
          // On a shared canvas, answers only a Mac's owner may give go signed by this browser's key: the Mac checks it.
          if (options.name === 'room' && isSignable(op) && !op.signed) {
            const signed = await signOp(op, canvasId).catch(() => undefined);
            if (signed) op = { ...op, signed };
          }
          if (!socket || !live) return { ok: false, reason: 'Not connected to the Mac that holds this canvas.' };
          const id = `p${++proposals}`;
          const ws = socket;
          return new Promise<ProposeResult>((resolve) => {
            const timeout = setTimeout(() => settle(id, { ok: false, reason: 'No answer from the Mac that holds this canvas.' }), proposeTimeoutMs);
            pending.set(id, { resolve, timer: timeout });
            try {
              ws.send(JSON.stringify({ t: 'propose', id, op } satisfies ClientMessage));
            } catch {
              settle(id, { ok: false, reason: 'Not connected to the Mac that holds this canvas.' });
            }
          });
        },
      };
    },
  };
}
