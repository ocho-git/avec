import { chatStatusWords, own } from '@avec/protocol';
// The Claude mod polls only for the chat explicitly connected to this checkout.
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';
import { randomUUID } from 'node:crypto';
import { autoUpdate, thisInstall } from './update.ts';
import { connectHint, hasCommands, hasMod, laneChat, noteMod, STALE_WORDS, staleChat } from './chat-plugin.ts';

/** Doctor pings waiting for a chat's answer, by id. */
const pings = new Map<string, { laneId: string; done: (session: string) => void }>();

/** This daemon's version, said on every answer so the plugin can tell when the two differ. */
let version: string | undefined;
const daemonVersion = (): string => (version ??= thisInstall().version);

/** How long the linked chat may stay silent before a new chat may take its place. */
export const STALE_MS = 30_000;
/** Said to a chat when another one has the lane: how to take it names a command only where this chat has it. */
export const otherChat = (commands: boolean): string => `Another chat is linked to Avec here. To use this one, ${connectHint(commands).replace(' in it', ' in this chat')}.`;

/** What the chat's status line says about this lane: how many comments wait, whether you held them, screens updating. */
export interface NativeStatus { waiting: number; held: boolean; updating: boolean; branch?: string; firstBuildWaits?: boolean }
export function nativeStatus(store: Store, lanes: Lanes, laneId: string): NativeStatus {
  return {
    branch: own(store.state.lanes, laneId)?.branch,
    waiting: lanes.waitingFor(laneId, 'claude').length,
    held: lanes.work.get(laneId, 'claude')?.phase === 'paused',
    updating: store.state.captures?.[laneId]?.phase === 'updating',
    // A new project's first build waits for its owner's yes on the canvas: said, never answered, from the chat.
    ...(lanes.newCheckout(laneId) ? { firstBuildWaits: true } : {}),
  };
}

/** Where the project's Claude chat stands, for the canvas chip, in the status line's words; null: no chat linked lately. */
export function chatWords(store: Store, lanes: Lanes, laneId: string): string[] | null {
  const seen = Number(store.meta(`native-seen:${laneId}:claude`) ?? 0);
  const linked = !!store.meta(`native:${laneId}:claude`) && Date.now() - seen <= STALE_MS;
  // The lane's chat runs a plugin from before an update: that is what it says, linked or not, while the chat is open.
  const chat = laneChat(store, laneId);
  if (chat && staleChat(store, chat) && (linked || lanes.sessionOpen(chat))) return [...STALE_WORDS];
  if (!linked) return null;
  return chatStatusWords({ linked: true, ...nativeStatus(store, lanes, laneId) });
}

export function nativeMessage(store: Store, lanes: Lanes, base: string, body: Record<string, unknown>): object {
  const answer = nativeAnswer(store, lanes, base, body) as Record<string, unknown>;
  const lane = lanes.laneAt(String(body.cwd ?? ''));
  const failed = autoUpdate(store.dir).failed;
  return { ...answer, version: daemonVersion(), ...(failed ? { updateFailed: failed } : {}), ...(lane ? { status: nativeStatus(store, lanes, lane.id) } : {}) };
}

/** Claude's permission modes, as hooks name them. Only these are kept. */
const MODES = new Set(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
/** The chat's permission mode as the plugin last saw it, kept where the hooks keep theirs. */
export function noteMode(lanes: Pick<Lanes, 'setMode'>, session: string, mode: unknown): void {
  if (typeof mode !== 'string' || !MODES.has(mode) || !/^[a-zA-Z0-9_-]{6,100}$/.test(session)) return;
  lanes.setMode(session, mode);
}

function nativeAnswer(store: Store, lanes: Lanes, base: string, body: Record<string, unknown>): object {
  const lane = lanes.laneAt(String(body.cwd ?? ''));
  if (!lane) throw new Error('Open this project with avec setup first.');
  const session = String(body.session ?? '');
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(session)) throw new Error('Missing chat identity.');
  noteMode(lanes, session, body.mode);
  noteMod(store, session, body.commands);
  const key = `native:${lane.id}:claude`;
  const bound = store.meta(key);
  const action = body.action;
  // A linked chat owns delivery through `native:` while it is open (the hook path stands down by itself then), so no
  // `binding:` is written for it: one would outlive the chat and keep the hooks of the next chat waiting for good.
  // One written by an earlier version for a native chat is cleared here.
  const unbind = (old: string | undefined) => { if (old && store.meta(`binding:${lane.id}:claude`) === old) store.setMeta(`binding:${lane.id}:claude`, ''); };
  unbind(bound);
  unbind(session);
  // The chat ends: the lane is free for the next one at once.
  if (action === 'bye') {
    if (bound === session) { store.setMeta(key, ''); store.setMeta(`native-seen:${lane.id}:claude`, ''); }
    return { connected: false };
  }
  if (action === 'hello' || action === 'connect') {
    const work = lanes.work.get(lane.id, 'claude');
    const busy = !!work && !lanes.work.finished(work, 'claude');
    if (bound && bound !== session && action === 'hello') {
      // A new chat takes over from one that has gone quiet: it polls every 1.5 s while open.
      const seen = Number(store.meta(`native-seen:${lane.id}:claude`) ?? 0);
      if (busy || Date.now() - seen < STALE_MS) return { connected: false, note: otherChat(hasCommands(store, session)) };
    }
    if (bound && bound !== session && busy) throw new Error('Finish or review the current canvas batch before switching chats.');
    store.setMeta(key, session);
    store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now()));
    lanes.nativeSeen(lane.id);
    return { connected: true, lane: lane.title };
  }
  // The chat a person last typed in is the lane's chat: a turn starting in another chat takes the lane over, unless a
  // delivery to the linked chat is still on its way (it finishes there first).
  if (action === 'start' && bound !== session) {
    const work = lanes.work.get(lane.id, 'claude');
    if (!work || lanes.work.finished(work, 'claude')) {
      store.setMeta(key, session);
      // A chat without the mod that had the lane by typing (lanes.ts `#claimChat`) has it no longer.
      if (store.meta(`binding:${lane.id}:claude`)) store.setMeta(`binding:${lane.id}:claude`, '');
      return { ...nativeAnswer(store, lanes, base, body), took: true };
    }
  }
  if (bound !== session) return { connected: false };
  store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now()));
  lanes.nativeSeen(lane.id);
  // A submit whose ack was lost is confirmed by the mod's next call.
  if (typeof body.ack === 'string') confirm(store, lanes, lane.id, session, body.ack);
  if (action === 'pause') lanes.work.pause(lane.id, 'claude');
  if (action === 'resume') lanes.work.resume(lane.id, 'claude');
  if (action === 'start' || action === 'finish') {
    lanes.onHook({ managed: true, agent: 'claude', cwd: lane.repoRoot, session_id: session, hook_event_name: action === 'start' ? 'UserPromptSubmit' : 'Stop' });
  }
  if (action === 'ack') confirm(store, lanes, lane.id, session, body.batch);
  // A turn that only reads or runs commands says it is alive about once a minute, so it is not swept as stalled.
  if (action === 'alive') lanes.touch(session);
  // The chat could not take this batch in (its plugin could not add the rows): let it go at once, to be offered again.
  if (action === 'release' && typeof body.batch === 'string') {
    const work = lanes.work.get(lane.id, 'claude');
    if (work?.id === body.batch && work.sessionId === session && work.phase === 'sending' && !work.commentIds.some((id) => store.state.deliveredByAgent[`${id}:claude`])) {
      store.setMeta(`work:${lane.id}:claude`, '');
      store.append({ kind: 'system' }, { type: 'work.updated', laneId: lane.id, agent: 'claude', commentIds: work.commentIds, phase: 'queued' });
    }
  }
  if (action === 'pong' && typeof body.id === 'string') { const ping = pings.get(body.id); if (ping?.laneId === lane.id) ping.done(session); }
  if (action !== 'poll') return { connected: true };
  const active = lanes.work.get(lane.id, 'claude');
  if (active?.phase === 'sending' && Date.now() - active.createdAt > 30_000) lanes.work.transition(lane.id, 'claude', active.id, 'review');
  const prepared = lanes.desktopComments(lane.id, base, 'claude');
  if (!prepared.comments.length || Date.now() - prepared.comments[0]!.createdAt < 500) return { connected: true };
  const batch = lanes.work.reserve(lane.id, 'claude', session, prepared.comments);
  // `line` is for the person only (the plugin shows it as a notice Claude never reads), `note` for Claude; `text` is the
  // same note for an older plugin, and `count` builds the plugin's neutral prompt.
  return batch ? { connected: true, batch: batch.id, count: prepared.comments.length, line: prepared.line, note: prepared.note, text: prepared.text } : { connected: true };
}

/** The mod submitted this batch: its comments are delivered now. A late confirmation also settles a batch sent for review. */
function confirm(store: Store, lanes: Lanes, laneId: string, session: string, batchId: unknown): void {
  const work = lanes.work.get(laneId, 'claude');
  if (!work || work.id !== batchId || work.sessionId !== session) return;
  for (const id of work.commentIds) if (!store.state.deliveredByAgent[`${id}:claude`]) store.append({ kind: 'agent', agent: 'claude', laneId, sessionId: session }, { type: 'comment.delivered', commentId: id, sessionId: session });
  if (work.phase === 'review') lanes.work.save(laneId, 'claude', { ...work, phase: 'queued' });
  else lanes.work.transition(laneId, 'claude', work.id, 'queued');
}

/**
 * The poll's answer, with a batch in it, never reached the mod (the connection closed first). Nothing was submitted,
 * so the batch is let go and its comments wait to be offered again.
 */
export function nativeUnsent(store: Store, lanes: Lanes, body: Record<string, unknown>, batchId: string): void {
  const lane = lanes.laneAt(String(body.cwd ?? ''));
  const work = lane && lanes.work.get(lane.id, 'claude');
  if (!lane || !work || work.id !== batchId || work.phase !== 'sending') return;
  if (work.commentIds.some((id) => store.state.deliveredByAgent[`${id}:claude`])) return;
  store.setMeta(`work:${lane.id}:claude`, '');
  store.append({ kind: 'system' }, { type: 'work.updated', laneId: lane.id, agent: 'claude', commentIds: work.commentIds, phase: 'queued' });
}

/** How often an open stream says it is alive, so a dead daemon or a dead reader is noticed. */
export const WAIT_BEAT_MS = 20_000;
/** A comment is offered only once it is half a second old (above), so the nudge waits a little longer. */
export const WAIT_SETTLE_MS = 600;
/** A plugin that can only fetch (no child process) holds one request; the host gives up on it at 30 s. */
export const WAIT_ONCE_MS = 25_000;
// Each one may change what waits or what the status line says (a capture starting or ending).
const NUDGES = new Set(['thread.opened', 'comment.added', 'thread.reopened', 'thread.released', 'thread.resolved', 'comment.delivered', 'work.updated', 'capture.updated']);

interface Stream { write(text: string): unknown; end(): unknown }

/**
 * The plugin's held line (`GET /native/wait`), in place of a poll every 1.5 s. It carries no comments: a `work`
 * line only tells the chat to ask, and its ask (`poll`) keeps every rule above. A blank line every 20 s keeps it
 * honest both ways, and counts as the chat being seen.
 */
export class NativeStreams {
  readonly #open = new Map<Stream, () => void>();
  readonly #once = new WeakMap<Stream, (line: string) => void>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #beatMs: number;
  readonly #settleMs: number;

  constructor(store: Pick<Store, 'subscribe'>, options: { beatMs?: number; settleMs?: number } = {}) {
    this.#beatMs = options.beatMs ?? WAIT_BEAT_MS;
    this.#settleMs = options.settleMs ?? WAIT_SETTLE_MS;
    store.subscribe((entry) => { if (NUDGES.has(entry.op.type)) this.#soon(); });
  }

  /** Opens a stream: one `work` line at once (anything waiting from before), then beats. Returns its close. */
  add(stream: Stream, onBeat: () => void): () => void {
    stream.write('{"t":"work"}\n');
    const beat = setInterval(() => { stream.write('\n'); onBeat(); }, this.#beatMs);
    const close = () => { clearInterval(beat); this.#open.delete(stream); };
    this.#open.set(stream, close);
    return close;
  }

  /**
   * Holds one request: `work` and the end at the first nudge, `beat` and the end after 25 s. Nothing is said at
   * once, since the plugin asks before each hold.
   */
  addOnce(stream: Stream, onceMs = WAIT_ONCE_MS): () => void {
    const end = (line: string) => { close(); stream.write(line); stream.end(); };
    const timer = setTimeout(() => end('{"t":"beat"}\n'), onceMs);
    const close = () => { clearTimeout(timer); this.#open.delete(stream); };
    this.#open.set(stream, close);
    this.#once.set(stream, end);
    return close;
  }

  get size(): number { return this.#open.size; }

  /**
   * `avec doctor`'s round trip: a `ping` line down every open stream, answered by the plugin with a `pong` (below).
   * Resolves the chat that answered for this lane first, or undefined after `ms`.
   */
  ping(laneId: string, ms = 10_000): Promise<{ session: string; ms: number } | undefined> {
    const id = randomUUID();
    const t0 = Date.now();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { pings.delete(id); resolve(undefined); }, ms);
      pings.set(id, { laneId, done: (session) => { clearTimeout(timer); pings.delete(id); resolve({ session, ms: Date.now() - t0 }); } });
      for (const stream of this.#open.keys()) if (!this.#once.has(stream)) stream.write(`{"t":"ping","id":"${id}"}\n`);
    });
  }

  #soon(): void {
    if (this.#timer || !this.#open.size) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      for (const stream of [...this.#open.keys()]) {
        const once = this.#once.get(stream);
        if (once) once('{"t":"work"}\n'); else stream.write('{"t":"work"}\n');
      }
    }, this.#settleMs);
  }

  /** The daemon is stopping: every stream ends, and the readers come back once it is up again. */
  close(): void {
    clearTimeout(this.#timer);
    for (const [stream, close] of [...this.#open]) { close(); stream.end(); }
  }
}

/** Chats that just ran `avec connect claude`, by lane: the command's own tool call names its chat (server.ts). */
const asking = new Map<string, { session: string; at: number }>();
export const CONNECT_COMMAND = /(^|[\s;&|(])avec\s+connect\s+claude\b/;
export function noteConnectCall(laneId: string, session: string, command: unknown): void {
  if (typeof command === 'string' && CONNECT_COMMAND.test(command) && /^[a-zA-Z0-9_-]{6,100}$/.test(session)) asking.set(laneId, { session, at: Date.now() });
}

/**
 * `avec connect claude`, run by the owner, usually from inside the chat itself: that chat becomes the lane's chat,
 * with or without the mod, and comments paused in it reach it again. The chat is the one the command names (Claude
 * Code gives its tools the chat's id) if this lane knows it, else the one whose tool call ran the command just now.
 */
export function connectClaude(store: Store, lanes: Lanes, cwd: string, named: unknown): { linked: true; lane: string; resumed: boolean; commands: boolean } {
  const lane = lanes.laneAt(cwd);
  if (!lane) throw new Error('This folder is not an Avec project. Run avec setup claude in it first.');
  const recent = asking.get(lane.id);
  const session = typeof named === 'string' && /^[a-zA-Z0-9_-]{6,100}$/.test(named) && lanes.knowsSession(named, lane.id) ? named
    : recent && Date.now() - recent.at < 60_000 ? recent.session : undefined;
  if (!session) throw new Error('Run avec connect claude from inside the Claude chat you want linked, in this project.');
  asking.delete(lane.id);
  const work = lanes.work.get(lane.id, 'claude');
  if (work && work.phase === 'sending' && work.sessionId !== session) throw new Error('Finish or review the current canvas batch before switching chats.');
  const key = `native:${lane.id}:claude`, binding = `binding:${lane.id}:claude`;
  if (hasMod(store, session)) {
    store.setMeta(key, session);
    store.setMeta(`native-seen:${lane.id}:claude`, String(Date.now()));
    if (store.meta(binding)) store.setMeta(binding, '');
    lanes.nativeSeen(lane.id);
  } else {
    if (store.meta(key)) { store.setMeta(key, ''); store.setMeta(`native-seen:${lane.id}:claude`, ''); }
    store.setMeta(binding, session);
  }
  const resumed = work?.phase === 'paused';
  if (resumed) lanes.work.resume(lane.id, 'claude');
  return { linked: true, lane: lane.title, resumed, commands: hasCommands(store, session) };
}
