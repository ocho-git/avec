// Which Avec plugin each Claude chat runs, and whether Avec's own commands (/avec, /avec-connect, /avec-resume) are
// loaded in it. A chat keeps the plugin it started with: after an update it runs the old one until a new chat is
// opened. The commands come from the plugin's mod, which some Claude apps do not load (or have turned off); the hooks
// work either way. Nothing here is shared: it is this Mac's own memory, by session id.
import type { Store } from './store.ts';
import { newer, thisInstall } from './update.ts';

export const PLUGIN_VERSION = /^\d+\.\d+\.\d+$/;
/** What a chat on an older plugin is told, on the canvas, in doctor and in its own hooks' answers. */
export const STALE_WORDS = ['started before the update', 'open a new chat'] as const;

let daemon: string | undefined;
const daemonVersion = (): string => (daemon ??= thisInstall().version);
/** For tests: the version this daemon says it is. */
export function setDaemonVersionForTests(version: string | undefined): void { daemon = version; }

// Each hook would write the same few values again: kept in memory per store, so the store is written only on change.
const written = new WeakMap<Store, Map<string, string>>();
const setOnce = (store: Store, key: string, value: string) => {
  let seen = written.get(store);
  if (!seen) written.set(store, (seen = new Map()));
  if (seen.get(key) === value) return;
  seen.set(key, value);
  if (store.meta(key) !== value) store.setMeta(key, value);
};

/**
 * A turn's hooks (start and end) name the plugin that sent them. Hooks from a plugin before this one name none: that
 * plugin is older than this daemon. Tool hooks never name one, so only these are counted.
 */
export function notePlugin(store: Store, session: string, version: string | null | undefined): void {
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(session)) return;
  pruneChats(store);
  setOnce(store, `chat-plugin:${session}`, version && PLUGIN_VERSION.test(version) ? version : 'old');
  // When hooks were last seen on this Mac, by the hour: for doctor's line on the commands.
  setOnce(store, 'claude-hooks-seen', String(Math.floor(Date.now() / 3_600_000) * 3_600_000));
}

/**
 * The chat's mod spoke (any /native call): it says whether Avec's commands registered. A mod from before this Avec
 * does not say, and always registered them.
 */
export function noteMod(store: Store, session: string, commands: unknown): void {
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(session)) return;
  let heard = modHeard.get(store);
  if (!heard) modHeard.set(store, (heard = new Map()));
  heard.set(session, Date.now());
  // The mod's beat says nothing about its commands: what it said last stands (a mod from before this Avec never
  // says, and always registered them).
  if (commands === undefined && store.meta(`chat-mod:${session}`)) return;
  const ok = commands !== false;
  setOnce(store, `chat-mod:${session}`, ok ? 'commands' : 'no-commands');
  if (ok) setOnce(store, 'claude-commands-seen', String(Math.floor(Date.now() / 3_600_000) * 3_600_000));
}

/**
 * Whether this chat runs the mod now: it links and polls by itself then (every 1.5 s while open). Its latest report
 * decides: a chat whose mod has not spoken for `MOD_QUIET_MS` (turned off, or a reload without it) links by typing.
 */
export const MOD_QUIET_MS = 30_000;
const modHeard = new WeakMap<Store, Map<string, number>>();
export const hasMod = (store: Store, session: string | undefined): boolean => !!session && Date.now() - (modHeard.get(store)?.get(session) ?? 0) < MOD_QUIET_MS;

/** What this Mac keeps per chat, kept a day past its last sign of life (lanes.ts `#remember`). */
const PER_CHAT = ['chat-plugin:', 'chat-mod:', 'chat-told:', 'chat-ended:', 'session-lane:', 'permission-mode:'];
export const CHAT_KEPT_MS = 24 * 60 * 60_000;
const pruned = new WeakMap<Store, number>();
/** Drops what is kept for chats gone a day: at most once an hour. */
export function pruneChats(store: Store, now = Date.now(), force = false): void {
  if (!force && now - (pruned.get(store) ?? 0) < 3_600_000) return;
  pruned.set(store, now);
  for (const prefix of PER_CHAT) for (const [key] of store.metaPrefixed(prefix)) {
    const session = key.slice(prefix.length);
    // A Codex thread is not a Claude chat: it keeps what it has.
    if (session.startsWith('codex:')) continue;
    if (now - Number(store.meta(`last-seen:${session}`) ?? 0) < CHAT_KEPT_MS) continue;
    store.deleteMeta(key);
    written.get(store)?.delete(key);
    modHeard.get(store)?.delete(session);
  }
  // Last, the signs of life the others were judged by.
  for (const [key, value] of store.metaPrefixed('last-seen:')) if (now - Number(value) >= CHAT_KEPT_MS) store.deleteMeta(key);
}
/** Whether /avec-connect and /avec-resume exist in this chat. */
export const hasCommands = (store: Store, session: string | undefined): boolean => !!session && store.meta(`chat-mod:${session}`) === 'commands';

/** Said once in a stale chat, through its own hooks: an older plugin prints the daemon's answer as it comes. */
export function staleNotice(store: Store, session: string): string | undefined {
  if (!staleChat(store, session) || store.meta(`chat-told:${session}`)) return undefined;
  store.setMeta(`chat-told:${session}`, '1');
  return `Avec · this chat ${STALE_WORDS.join(' · ')}`;
}

/** Whether this chat runs a plugin older than this Avec: it started before the update. */
export function staleChat(store: Store, session: string | undefined, version = daemonVersion()): { plugin: string; avec: string } | undefined {
  if (!session) return undefined;
  const plugin = store.meta(`chat-plugin:${session}`);
  if (!plugin) return undefined;
  if (plugin !== 'old' && !newer(version, plugin)) return undefined;
  return { plugin, avec: version };
}

/** The Claude chat a lane has now: the one linked through the mod, else the one last typed in. */
export function laneChat(store: Store, laneId: string): string | undefined {
  const native = store.meta(`native:${laneId}:claude`);
  if (native) return native;
  const bound = store.meta(`binding:${laneId}:claude`);
  if (bound) return bound;
  try { const t = JSON.parse(store.meta(`transcript:${laneId}:claude`) ?? 'null') as { sessionId?: unknown } | null; return typeof t?.sessionId === 'string' ? t.sessionId : undefined; } catch { return undefined; }
}

/** What doctor says about Claude on this Mac: hooks arrive, and whether Avec's commands ever registered. */
export function claudeApp(store: Store): { hooks: boolean; commands: boolean } {
  return { hooks: !!store.meta('claude-hooks-seen'), commands: !!store.meta('claude-commands-seen') };
}

/** The doctor line when hooks arrive but the commands never registered here. */
export const NO_COMMANDS_LINE = 'Claude app: Avec’s commands are not loaded here (older app or mods off) · comments still reach the chat you last typed in';

/** How a chat is told to make itself the linked one: by its command where the mod registered it, else by the CLI. */
export const connectHint = (commands: boolean): string => (commands ? 'type /avec-connect' : 'run avec connect claude in it');
