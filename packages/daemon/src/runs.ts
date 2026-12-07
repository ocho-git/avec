// Running a change asked for by someone who may not start processes on this Mac.
//
// Level 2 lets someone prompt this Mac's agent; level 3 lets them start processes here. A change the agent made for
// someone below level 3 runs as soon as anything builds or serves it: a web dev server reloads it, a Swift macro or
// build plugin runs at build time, the built app runs in the simulator. So running it counts as starting a process.
//
// The rule is about trees, not chats:
//
// - Once such a person's words are handed to an agent anywhere in a project (a chat, a woken turn, a Codex chat, takes,
//   a thread shown as context, a take picked), the project is guarded (`guard:<repo>`): every worktree of its
//   repository, any project whose folder holds one of them, and any repository inside them. Only the owner's Back to
//   normal ends it: not a yes, not a turn ending, not time. Kept across a restart; one that cannot be read is guarded.
// - While guarded, nothing builds or serves the live folder. What runs is a private copy in Avec's folder (tree.ts),
//   brought up to the live folder when something asks to run, and hashed whole (ignored files and installed packages
//   included). It runs only when that hash is one the owner approved for that worktree. Right before the process
//   starts (its abort registered first), the copy is hashed again and checked; nothing changes the copy until it ends.
// - A tree not approved gets one card for that worktree, updated in place as the tree changes: who asked, guarded since
//   when, what changed since the last approved tree (file names, for the owner only), with Build this, Don't build and
//   Back to normal. A yes approves exactly the tree on the card. The owner's own edits ask too.
// - Hooks and sessions never decide: a chat seen working in another project only guards that one too, and a yes
//   while a chat works is fine (it approves the tree on the card, not what the chat writes next).
//
// `mayRun` is the gate every build, capture, preview start, live screen and take asks; `exec` is where a process
// starts. Only the Mac's owner answers (`run.allowed`, `run.declined`).
import { MAX_CHANGES, commentsOf, own, judgedAs, laneOfTake, levelOn, ownsLane, runDeclined, runOpen, type Actor, type Comment, type Id, type Lane, type LogEntry, type RunWait, type Take } from '@avec/protocol';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readMap } from './capture/flows.ts';
import { avecGitAsync, gitForCopy } from './git.ts';
import { newId } from './ids.ts';
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';
import { CopyRefused, outputsHash, outputsIn, restoreCopy, wipeOutputs, changedPaths, ensurePrivateDir, hashTree, pointsOutside, syncCopy, under, walk, writeGit, type Forbidden } from './tree.ts';

const system = { kind: 'system' } as const;
/** Who an asked-instead thread's words are from when its original is gone: nobody's id, so never the owner's. */
const UNKNOWN_AUTHOR = 'someone';

/**
 * Why git could not read a working copy, in plain words for the card, by cause: a file Avec may not open (named, as
 * a path inside the project), a damaged git folder, a repository format Avec does not support. git's own message
 * goes to the log only.
 */
export function whyUnread(message: string, root: string): string {
  const text = message.replace(/\s+/g, ' ');
  if (/permission denied|operation not permitted|EACCES|EPERM/i.test(text)) {
    const quoted = /(?:open|read|stat|lstat|opendir|scandir)\s*\(?\s*["'‘]([^"'’]+)["'’]/i.exec(text)?.[1] ?? /["'‘]([^"'’]+)["'’]/.exec(text)?.[1];
    const inside = quoted ? (quoted.startsWith(`${root}/`) ? quoted.slice(root.length + 1) : quoted.startsWith('/') ? undefined : quoted) : undefined;
    return inside ? `Avec isn’t allowed to open ${inside.slice(0, 160)}.` : 'Avec isn’t allowed to open a file in the project.';
  }
  if (/repositoryformatversion|unknown repository extension|repository extension|expected git repo version|unsupported repository format/i.test(text)) return 'The project uses a git repository format Avec doesn’t support yet.';
  if (/corrupt|bad object|bad signature|unable to read|loose object|object file .* is empty|invalid object|not a git repository|bad tree|broken|missing object|fatal: bad/i.test(text)) return 'The project’s git folder is damaged.';
  return 'git could not read the project. The details are in Avec’s log.';
}

export type Who = { id: Id; name: string };

/** Who a new worktree's first build waits for, in its `run.waiting`: no person, the checkout itself. */
export const NEW_CHECKOUT_BY = 'new-checkout';

/** Names said in a sentence: "Anna", "Anna and Bo", "Anna, Bo and Cy". */
export function namesOf(people: readonly Who[]): string {
  const names = people.map((p) => p.name);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
const named = (people: Who[]) => ({ by: people[0] ?? { id: 'someone', name: 'Someone' }, ...(people.length > 1 ? { others: people.slice(1) } : {}) });
const unique = (people: Who[]): Who[] => people.filter((p, i) => people.findIndex((q) => q.id === p.id) === i);
const names = (card: RunWait, people: Who[]) => {
  const want = people.length ? people : [{ id: 'someone', name: 'Someone' }];
  return want.length === 1 + (card.others?.length ?? 0) && want.every((p) => p.id === card.by.id || card.others?.some((o) => o.id === p.id));
};

/**
 * Tools that only read. A chat that was handed someone's words and runs anything else in another project guards that
 * project too. Avec's own tools are matched by their exact names, as the plugin's server (`plugin_avec_avec`) or a
 * server added by hand as `avec`: never another server that has `avec` in its name.
 */
const READING = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'TodoWrite', 'ToolSearch']);
const AVEC_READING = /^mcp__plugin_avec_avec__(read_comment_context|reply_to_comment|show_on_canvas|build_app|capture_screens|approve)$/;
export const readsOnly = (tool: string): boolean => READING.has(tool) || AVEC_READING.test(tool);

/**
 * Whether the project's own `.mcp.json` defines a server whose tools Claude Code would name like the plugin's
 * (`plugin_avec_avec`): then a tool by that name may be the project's, and counts as one that may change files.
 */
export function definesAvecServer(root: string): boolean {
  try {
    const servers = (JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {};
    return Object.keys(servers).some((name) => /^plugin[^a-z0-9]avec[^a-z0-9]avec$/i.test(name) || name.replace(/[^A-Za-z0-9_-]/g, '_') === 'plugin_avec_avec');
  } catch {
    return false;
  }
}

/** A guarded project, as kept in `guard:<repo>`: since when, whose words, and the folders of its worktrees. */
/** `wide`: words reached a chat Avec could not name, so every project on this Mac is guarded with this one. */
interface Guard { since: number; people: Who[]; roots: string[]; wide?: true }

/** A chat that was handed such words: whose, and the repositories it has been seen working in. Wording and reach only. */
/**
 * A chat that was handed someone's words: who, and each project it was seen in. `cleared`: projects the owner put back
 * to normal since, which the same words never guard again (only new words do).
 */
interface Source { people: Who[]; repos: Record<string, number>; cleared?: Record<string, number> }

/** A worktree's (or a take's) copy as last hashed: its tree and every file's digest, or why it could not be read. */
interface Current { hash?: string; files?: Map<string, string>; unread?: string; /** The lane's version the copy was read at (`prepare`). */ version?: Id }

/** Why the gate says no. */
export type Wait =
  | { kind: 'first'; people: Who[] }
  | { kind: 'held'; people: Who[]; answer: 'waiting' | 'no'; unread?: string; /** The copy's map serves from the owner's own dev server, which Avec does not show while guarded. */ ownServer?: true };

/** What the card and the owner are told about a guarded web project that uses its own dev server. */
export const OWN_SERVER_LINE = 'This project uses your own dev server. While guarded Avec does not show it.';

/** What the owner is told when the gate stops their own build, capture or preview. */
export function waitLine(wait: Exclude<Wait, { kind: 'first' }>): string {
  const names = namesOf(wait.people) || 'Someone';
  if (wait.unread) return `Avec can’t read this project, so nothing builds: ${wait.unread}`;
  if (wait.ownServer) return `${OWN_SERVER_LINE} On the canvas, in your own browser, choose Back to normal to show it again.`;
  if (wait.answer === 'no') return `You said no to building this project as it is now. On the canvas, in your own browser, choose Build it after all, or Back to normal.`;
  return `This project is guarded since ${names}’s request: what is in it now builds after your yes on the canvas, in your own browser.`;
}

/** What the agent is told when the gate stops its build or capture. */
export function agentWaitLine(wait: Exclude<Wait, { kind: 'first' }>): string {
  const names = namesOf(wait.people) || 'someone';
  if (wait.answer === 'no') return `The owner said no to building this project as it is now. Reply without building.`;
  return `This project is guarded since ${names}’s request, who may not start processes on this Mac. A build waits for its owner to say yes on the canvas. Finish the change and reply without building.`;
}

export interface RunsOptions {
  /** Stops whatever runs the lane's code now: its web preview (starting or running) and any build. Says whether a preview was. */
  stopPreview(lane: Lane): boolean;
  /** Stops a take's build that is running now (its abort, so it says why); its processes are killed besides. */
  stopTake?(takeId: Id): void;
  /** Builds the lane and takes its stills as after any turn, and starts its web preview again if `preview`. */
  run(lane: Lane, preview: boolean): void;
  /** A guard began on the lane, or ended (Back to normal): what Avec knew was built from its copy no longer counts. */
  guardChanged?(lane: Lane, guarded: boolean): void;
  /** Every process started on a project's code, for tests: where, and the copy's tree when guarded. */
  executed?(laneId: Id, root: string, tree: string | undefined): void;
}

export class Runs {
  readonly store: Store;
  readonly lanes: Lanes;
  #options: RunsOptions;
  /** Takes whose build waits, by take id: the build to run on a yes. Kept in memory only (docs/OPEN.md). */
  #takes = new Map<Id, { build: () => Promise<unknown>; queued?: true }>();
  /** Each copy as last hashed, by lane or take id. Read again after a restart. */
  #current = new Map<Id, Current>();
  /** One thing at a time on a copy: bringing it up to date, or a process running from it. */
  #locks = new Map<Id, Promise<unknown>>();

  constructor(store: Store, lanes: Lanes, options: RunsOptions) {
    this.store = store;
    this.lanes = lanes;
    this.#options = options;
    // A lane never leaves a guarded repository because where its git folder points changed (lanes.ts `repoOf`).
    lanes.keepsRepo = (key) => this.store.meta(`guard:${key}`) !== undefined;
    this.#migrate();
    // Copies made before output folders were left out may hold the live folder's caches: wiped before their next use.
    if (this.store.meta('copies-outputs') !== '1') {
      for (const lane of this.#lanes()) this.#wipe.add(lane.id);
      this.store.setMeta('copies-outputs', '1');
    }
    store.subscribe((entry) => this.#onEntry(entry));
    lanes.onSeen = (sessionId, lane) => this.see(sessionId, lane);
    lanes.onTool = (sessionId, tool, where) => this.tool(sessionId, tool, where);
    lanes.freshFor = (lane) => this.#guardOf(lane) !== undefined;
    // The plugin's tool hooks skip Avec while no project is guarded only once this Mac's daemon says it keeps the
    // `watching` file: an older daemon never writes it and relies on every tool call (`watches`, with its process id).
    // And which Node to start the plugin's hooks with, so nothing on a project's PATH decides it.
    try {
      writeFileSync(join(this.store.dir, 'watches'), String(process.pid));
      writeFileSync(join(this.store.dir, 'node'), process.execPath);
    } catch { /* The hooks send every call and find Node themselves. */ }
    rmSync(join(this.store.dir, 'watching'), { force: true });
    this.#syncWatch();
    lanes.onHanded = (laneId, sessionId, comments) => this.handed(laneId, sessionId, comments);
    // The owner is told which projects came up guarded after the update, and why, with Back to normal on each card.
    if (this.#migrated.length) setImmediate(() => { for (const lane of this.#migrated.splice(0)) void this.#refresh(lane).then(() => { if (!this.#closed) this.ask(lane, true); }); });
  }

  #closed = false;
  close(): void {
    this.#closed = true;
    // An Avec started after this one may be an older one, which relies on every tool call.
    try { if (readFileSync(join(this.store.dir, 'watches'), 'utf8') === String(process.pid)) rmSync(join(this.store.dir, 'watches'), { force: true }); } catch { /* Gone already. */ }
    if (this.#watchStamp !== undefined) rmSync(join(this.store.dir, 'watching'), { force: true });
  }

  /** Nothing to sweep any more: kept for callers. */
  async tick(): Promise<void> { /* The guard has no clock. */ }

  // Who may

  /** Whether the person may not start processes on the lane's Mac. */
  restricted(lane: Lane, person: Id): boolean {
    return !ownsLane(lane, person, this.lanes.here) && levelOn(this.store.state, lane, person, this.lanes.here) < 3;
  }

  /** Every author among these comments who may not start processes there, once each. */
  restrictedAuthors(lane: Lane, comments: readonly Comment[]): Who[] {
    const words = comments.flatMap((c) => [...(c.author.kind === 'person' ? [{ id: judgedAs(c.author)!, name: c.author.name }] : []), ...this.#askedOf(c)]);
    return unique(words.filter((who) => this.restricted(lane, who.id)));
  }

  /**
   * A comment in a thread asked instead of another (Ask mine instead): its words began as the original's first
   * comment, so they count as that author's too, judged as if they had written here. The owner pressing Ask is not
   * an approval of their text. An original that cannot be found counts as someone restricted.
   */
  #askedOf(comment: Comment): Who[] {
    const state = this.store.state;
    const from = own(state.threads, comment.threadId)?.askedFrom;
    if (from === undefined) return [];
    const first = commentsOf(state, from)[0];
    if (!own(state.threads, from) || !first) return [{ id: UNKNOWN_AUTHOR, name: 'Someone' }];
    return first.author.kind === 'person' ? [{ id: judgedAs(first.author)!, name: first.author.name }] : [];
  }

  // Guards

  /** Every guard kept, by repository; `undefined` for one that cannot be read (it guards its repository all the same). */
  #guards(): [string, Guard | undefined][] {
    return this.store.metaPrefixed('guard:').map(([key, value]) => {
      const g = read<Guard>(value);
      const ok = g && typeof g.since === 'number' && Array.isArray(g.people) && Array.isArray(g.roots);
      return [key.slice('guard:'.length), ok ? g : undefined];
    });
  }

  /** The folders a guard covers: the ones kept with it, and every worktree of its repository now. */
  #roots(repo: string, guard: Guard | undefined): string[] {
    return [...(guard?.roots ?? []), ...this.#lanes().filter((l) => this.lanes.repoOf(l) === repo).map((l) => l.repoRoot)];
  }

  /**
   * Whether the lane is guarded, and since when and for whom: its repository is, or a guarded folder holds it or is
   * inside it. Several guards are one: everyone in them, since the earliest.
   */
  #guardOf(lane: Lane): Guard | undefined {
    const repo = this.lanes.repoOf(lane);
    let found: Guard | undefined;
    for (const [key, guard] of this.#guards()) {
      // A guard of words Avec could not place covers every project on this Mac, those registered after it too, but not
      // one the owner put back to normal since it began.
      const wide = !!guard?.wide && !(Number(this.store.meta(`normal-since:${lane.id}`)) >= guard.since);
      const covers = key === repo || wide || this.#roots(key, guard).some((root) => nests(root, lane.repoRoot));
      if (!covers) continue;
      const g = guard ?? { since: 0, people: [], roots: [] };
      found = found ? { since: Math.min(found.since, g.since), people: unique([...found.people, ...g.people]), roots: [], ...(found.wide || g.wide ? { wide: true as const } : {}) } : { ...g, roots: [] };
    }
    return found;
  }

  /** Guarded web projects whose copy's map serves from the owner's own dev server (`prepare`). */
  #ownServer = new Set<Id>();
  /** Whether a guarded project's approved copy serves from the owner's own dev server, which Avec does not show. */
  ownServer(lane: Lane): boolean {
    return this.#guardOf(lane) !== undefined && this.#ownServer.has(lane.id);
  }

  /** Whether the lane is guarded now. */
  guarded(lane: Lane): boolean {
    return this.#guardOf(lane) !== undefined;
  }

  /** This Mac's lanes a guard on `lane`'s project covers, `lane` among them. */
  #covered(lane: Lane): Lane[] {
    const all = this.#lanes().filter((l) => l.id === lane.id || this.#guardOf(l) !== undefined && this.#related(lane, l));
    return all.some((l) => l.id === lane.id) ? all : [lane, ...all];
  }
  #related(a: Lane, b: Lane): boolean {
    return this.lanes.repoOf(a) === this.lanes.repoOf(b) || nests(a.repoRoot, b.repoRoot);
  }

  /**
   * Someone's words are handed to an agent on this project: from now on it is guarded, in their name too. Whatever
   * runs its code now stops; each worktree's copy is made, so the card can say what changes from here.
   */
  #guard(lane: Lane, people: Who[], wide = false): void {
    const repo = this.lanes.repoOf(lane);
    const kept = read<Guard>(this.store.meta(`guard:${repo}`));
    const roots = [...new Set([...(kept?.roots ?? []), ...this.#roots(repo, undefined), lane.repoRoot])];
    const g: Guard = { since: kept?.since ?? Date.now(), people: unique([...(kept?.people ?? []), ...people]), roots, ...(wide || kept?.wide ? { wide: true as const } : {}) };
    const same = kept && g.people.length === kept.people.length && roots.length === kept.roots.length && !!g.wide === !!kept.wide;
    if (same) return;
    this.store.setMeta(`guard:${repo}`, JSON.stringify(g));
    this.#syncWatch();
    const covered = this.#covered(lane);
    for (const each of covered) this.store.deleteMeta(`normal-since:${each.id}`);
    for (const each of covered) {
      this.#writeOld(each, g);
      this.#options.guardChanged?.(each, true);
      this.#stop(each);
    }
    // Whatever runs from these projects' folders now, previews, builds and takes' builds among them, is killed in
    // this same turn: nothing started from the live folder keeps running once someone's words reach it. The copy is
    // brought up to date only once they are gone (`prepare`).
    const ids = new Set(covered.map((l) => l.id));
    for (const id of ids) this.#wipe.add(id);
    for (const [id, owner] of this.#ownerOf) {
      if (!ids.has(owner)) continue;
      if (id !== owner) this.#options.stopTake?.(id);
      this.#kill(id);
    }
    for (const each of covered) void this.#refresh(each);
  }

  /** The guard as the Avec before this one reads it (`run-hold:<lane>`), so going back keeps the project held. */
  #writeOld(lane: Lane, g: Guard | undefined): void {
    const old = this.store.meta(`run-hold:${lane.id}`);
    if (g) this.store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ by: g.people[0] ?? { id: 'someone', name: 'Someone' }, since: g.since, preview: this.#wantsPreview(lane.id) }));
    else if (old !== undefined && old !== 'null') this.store.setMeta(`run-hold:${lane.id}`, 'null');
  }

  /**
   * The marker file the plugin's tool hooks look for before they start at all (`watching` in the daemon's folder):
   * there while any project on this Mac is guarded, or any chat carries someone's words (it guards each project it is
   * seen in next), so tool calls cost next to nothing otherwise. Nothing is safe only because of it: the gate reads
   * the guard, never this file, and every route a build or a preview takes asks the gate.
   */
  #syncWatch(): void {
    const on = this.#guards().length > 0 || this.store.metaPrefixed('held-source:').length > 0;
    const file = join(this.store.dir, 'watching');
    const stamp = () => { try { const s = statSync(file); return `${s.ino}:${s.mtimeMs}`; } catch { return undefined; } };
    try {
      if (on && this.#watchStamp !== undefined && stamp() !== this.#watchStamp) {
        this.#watchStamp = undefined;
        rmSync(file, { force: true });
      }
      if (on && !existsSync(file)) { writeFileSync(file, ''); this.#watchStamp = stamp(); }
      if (!on) { this.#watchStamp = undefined; if (existsSync(file)) rmSync(file, { force: true }); }
    } catch (error) {
      console.error(`${new Date().toISOString()} could not ${on ? 'write' : 'remove'} ${file}: ${error instanceof Error ? error.message : error}`);
    }
  }
  #watchStamp: string | undefined;

  /**
   * Holds kept by the Avecs before this one, read once: a repository whose requests still waited, or a lane held by
   * an older key, is guarded from when it began. Never weaker than what was kept.
   */
  /** Projects that came up guarded from an older Avec's records: each gets its card once Avec is up, saying whose request. */
  #migrated: Lane[] = [];
  #migrate(): void {
    for (const lane of this.#lanes()) {
      const repo = this.lanes.repoOf(lane);
      if (this.store.meta(`guard:${repo}`) !== undefined) continue;
      const people: Who[] = [];
      let since = Date.now();
      const mark = read<{ asks?: { at: number; who: Who }[]; cleared?: number }>(this.store.meta(`mark:${repo}`));
      // Under this Avec's rule words once handed stay in the chat, so a mark cleared since can still guard: one asked in
      // the last week, or one a chat that is still open received. Older ones come up as they were (the card says which
      // came up guarded, and why).
      for (const a of mark?.asks ?? []) if (this.#stillCarried(repo, a)) { people.push(a.who); since = Math.min(since, a.at); }
      const raw = this.store.meta(`run-hold:${lane.id}`);
      const old = read<{ by?: Who; also?: Who[]; since?: number }>(raw);
      if (old?.by) { people.push(old.by, ...(old.also ?? [])); since = Math.min(since, old.since ?? since); }
      const kept = read<{ held?: { people: Who[] }; sources?: Record<string, { people: Who[] }> }>(this.store.meta(`hold:${lane.id}`));
      if (kept) { people.push(...(kept.held?.people ?? []), ...Object.values(kept.sources ?? {}).flatMap((s) => s.people)); this.store.deleteMeta(`hold:${lane.id}`); }
      // Kept but unreadable: guarded all the same.
      const unreadable = raw !== undefined && raw !== 'null' && !old;
      if (!people.length && !unreadable) continue;
      this.store.setMeta(`guard:${repo}`, JSON.stringify({ since, people: unique(people), roots: [lane.repoRoot] } satisfies Guard));
      this.#migrated.push(lane);
    }
  }

  /** An older Avec's request on a repository that still matters after the update: recent, or held by an open chat. */
  #stillCarried(repo: string, ask: { at: number; who: Who }): boolean {
    if (Date.now() - ask.at < 7 * 86_400_000) return true;
    const state = this.store.state;
    for (const [commentId, d] of Object.entries(state.delivered)) {
      const comment = own(state.comments, commentId);
      if (!comment || comment.author.kind !== 'person' || judgedAs(comment.author) !== ask.who.id) continue;
      const lane = own(state.lanes, own(state.threads, comment.threadId)?.anchor.laneId ?? '');
      if (!lane || this.lanes.repoOf(lane) !== repo) continue;
      // Open: never said it ended, and handed the words in the last month (a chat idle longer is taken as closed).
      if (this.store.meta(`chat-ended:${d.sessionId}`) === undefined && Date.now() - d.at < 30 * 86_400_000) return true;
    }
    return false;
  }

  /**
   * Words from someone below level 3 are handed to an agent on this project (a chat, a woken turn, a Codex chat,
   * takes): it is guarded from now on. The chat, if one, guards any other project it is seen working in.
   */
  hold(laneId: Id, who: Who | Who[], sessionId?: string): void {
    const lane = this.#local(laneId);
    if (!lane) return;
    const people = Array.isArray(who) ? who : [who];
    if (sessionId) {
      const known = this.#source(sessionId);
      const repo = this.lanes.repoOf(lane);
      // New words, wherever they arrive: every project the owner put back to normal is guarded again once the chat is
      // seen there, since the owner looked at the project before these words reached it.
      this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ people: unique([...(known?.people ?? []), ...people]), repos: { ...known?.repos, [repo]: known?.repos[repo] ?? Date.now() }, cleared: {} } satisfies Source));
    }
    this.#guard(lane, people);
  }

  /**
   * The one place that decides whether text handed to an agent guards its project: comments delivered to a chat, the
   * thread read as context, the comment that started a thread given along with a follow-up.
   */
  handed(laneId: Id, sessionId: string | undefined, comments: readonly Comment[]): void {
    const lane = this.#local(laneId);
    if (!lane) return;
    const by = this.restrictedAuthors(lane, comments);
    if (!by.length) return;
    if (sessionId) return this.hold(lane.id, by, sessionId);
    // Handed to a chat Avec cannot name (a linked app's chat, a thread read without a session): where it goes next is
    // not knowable, so every project on this Mac is guarded, and its card says why.
    this.#guard(lane, by);
    for (const each of this.#lanes()) if (this.#local(each.id)) this.#guard(each, by, true);
  }

  #source(sessionId: string | undefined): Source | undefined {
    const kept = sessionId ? read<Partial<Source> & { people: Who[] }>(this.store.meta(`held-source:${sessionId}`)) : undefined;
    return kept ? { people: kept.people, repos: kept.repos ?? {}, cleared: kept.cleared ?? {} } : undefined;
  }

  /** A chat that was handed such words shows in another project (a hook, a tool call, a build request): that one is guarded too. */
  see(sessionId: string, lane: Lane): void {
    const source = this.#source(sessionId);
    if (!source || !this.#local(lane.id)) return;
    const repo = this.lanes.repoOf(lane);
    // The owner put this project back to normal after these words: they do not guard it again.
    if (source.cleared?.[repo] !== undefined) return;
    if (source.repos[repo] === undefined) this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ ...source, repos: { ...source.repos, [repo]: Date.now() } } satisfies Source));
    this.#guard(lane, source.people);
  }

  /** A chat that names its session builds, captures or asks something in a project. */
  carry(sessionId: string, lane: Lane): void {
    if (sessionId) this.see(sessionId, lane);
  }

  /** A chat runs a tool: one that may change files, from a chat that was handed such words, guards where it ran. */
  tool(sessionId: string, tool: string, where: Lane[] = []): void {
    if (readsOnly(tool) && !(tool.startsWith('mcp__') && where.some((lane) => definesAvecServer(lane.repoRoot)))) return;
    for (const lane of where) this.see(sessionId, lane);
  }

  /** A chat's turn ended. Nothing for the guard: kept for callers. */
  chatStopped(_sessionId: string): void { /* The guard does not follow chats. */ }

  // Copies

  #dir(): string { return join(this.store.dir, 'copies'); }
  /** The lane's (or take's) private copy: one stable path, so build caches keyed on it stay warm. */
  copyOf(id: Id): string { return join(this.#dir(), safe(id)); }
  #file(id: Id, what: 'copy' | 'hash' | 'approved' | 'base' | 'outputs' | 'outputs-hash'): string { return join(this.#dir(), `${safe(id)}.${what}.json`); }

  /** One thing at a time on a copy. */
  #lock<T>(id: Id, fn: () => Promise<T>): Promise<T> {
    const before = this.#locks.get(id) ?? Promise.resolve();
    const run = before.catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    this.#locks.set(id, tail);
    void tail.then(() => { if (this.#locks.get(id) === tail) this.#locks.delete(id); });
    return run;
  }

  /** Lanes of their own inside a folder, as paths under it: left out of its copy. */
  #nested(root: string): string[] {
    return [...new Set([...this.#lanes().flatMap((l) => (l.repoRoot !== root ? [under(root, l.repoRoot)] : [])).filter((p): p is string => !!p), '.claude/worktrees'])];
  }

  /**
   * Brings the lane's (or take's) copy up to its live folder and hashes it, when the project is guarded: what the next
   * decision reads. What serves the copy stops first, if anything in it changes. Off the event loop.
   */
  async prepare(lane: Lane, take?: { id: Id; root: string }, keepRunning = false): Promise<void> {
    if (this.#closed || !this.#guardOf(lane)) return;
    const id = take?.id ?? lane.id;
    const live = take?.root ?? lane.repoRoot;
    let stopped = false;
    await this.#lock(id, async () => {
      if (this.#closed) return;
      const copy = this.copyOf(id);
      // The newest version before the copy is read: what it holds is that version or newer, never older, so stills of
      // what runs from it are never labelled with a version newer than they show.
      const version = take ? undefined : this.store.state.laneVersions[lane.id]?.at(-1);
      try {
        await ensurePrivateDir(this.#dir());
        // Nothing started from the live folder runs on while its copy is made (a guard that just began killed them).
        if ([...this.#alive.get(id) ?? []].some((c) => this.#startedIn.get(c) !== copy)) { this.#kill(id); await this.#gone(id); }
        const busy = this.alive(id) > 0;
        const ran = this.#ran.get(id);
        // A capture of what runs never stops it: the tree it reads is the one that started, which the owner approved.
        if (busy && keepRunning && ran) { this.#current.set(id, ran); return; }
        const outputs = await this.#outputsFor(id, live);
        // When the guard begins (and once after an update), output a copy may hold from before is wiped: a guarded build
        // starts from caches of its own (Avec 0924eac cloned the live folder's).
        if (this.#wipe.has(id) && !busy) { await wipeOutputs(copy, outputs); this.#wipe.delete(id); this.#forgetOutputs(id); }
        // Nothing started from the copy sees it change: it is stopped, and gone, before the first file does. While it
        // runs, only a change in the live folder stops it, never what it wrote itself.
        const before = async () => { stopped = true; if (!take) this.#stop(lane); this.#kill(id); await this.#gone(id); };
        const synced = await syncCopy(live, copy, this.#file(id, 'copy'), { git: 'all', folders: this.#nested(live), outputs }, before, this.#forbid(lane, id), busy);
        if (synced.untouched && ran) { this.#current.set(id, ran); return; }
        let git: ReturnType<typeof gitForCopy>;
        try { git = gitForCopy(live); } catch { git = undefined; }
        await writeGit(copy, git);
        // Avec's own `.git` in the copy is never part of the tree: a commit is not a change to approve.
        const hashed = await hashTree(copy, this.#file(id, 'hash'), { git: 'root', outputs }, synced.entries);
        this.#current.set(id, { hash: hashed.hash, files: hashed.files, ...(version ? { version } : {}) });
        // What the copy's map serves from: the owner's own dev server (no command) is never shown while guarded.
        if (!take) {
          const m = readMap(copy);
          if (m && !('problems' in m) && m.map.app.web && !m.map.app.web.command?.length) this.#ownServer.add(id); else this.#ownServer.delete(id);
        }
        // A take's changes are shown against its project's (`holdTake`): it has no base of its own.
        if (!take && !existsSync(this.#file(id, 'approved')) && !existsSync(this.#file(id, 'base'))) await saveJson(this.#file(id, 'base'), Object.fromEntries(hashed.files));
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        const unread = error instanceof CopyRefused ? raw : whyUnread(raw, live);
        if (!(error instanceof CopyRefused)) console.error(`${new Date().toISOString()} ${lane.title}: Avec could not copy the project, so it stays held: ${raw.split('\n')[0]?.slice(0, 500)}`);
        this.#current.set(id, { unread });
      }
    });
    // A preview stopped only because the live folder was touched (the tree is still one the owner approved) starts again.
    const cur = this.#current.get(id);
    if (stopped && !take && !this.#closed && cur?.hash && this.#approved(id).includes(cur.hash)) this.#run(lane);
  }

  /** Which folders are output in this project (`tree.ts` `outputsIn`), read from git there and kept for the copy. */
  async #outputsFor(id: Id, live: string): Promise<(rel: string, name: string) => boolean> {
    let ignored: string[] | undefined;
    try { ignored = (await avecGitAsync(live, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'], { work: true, maxBuffer: 64_000_000 })).split('\0').filter(Boolean); } catch { /* Not git: nothing is output. */ }
    if (ignored) await saveJson(this.#file(id, 'outputs'), ignored).catch(() => undefined);
    return outputsIn(ignored ?? []);
  }
  /** The same, as last read: what the copy's hash right before a start leaves out. */
  #outputsKept(id: Id): (rel: string, name: string) => boolean {
    return outputsIn(read<string[]>(readText(this.#file(id, 'outputs'))) ?? []);
  }
  /** Copies whose output folders are wiped before their next update: the guard just began, or Avec was updated. */
  #wipe = new Set<Id>();
  /** The tree that last started from each copy, with its files: what runs there until it exits. */
  #ran = new Map<Id, Current>();
  /** What the output folders of each copy held when its last process exited (`outputsHash`): checked before the next start. */
  #outputsAt(id: Id): string | undefined { return readText(this.#file(id, 'outputs-hash'))?.trim() || undefined; }
  #forgetOutputs(id: Id): void { rmSync(this.#file(id, 'outputs-hash'), { force: true }); }
  #outputsSaving = new Map<Id, Promise<void>>();

  /** The same, then the card, for whatever just changed (a version, a turn's end, the guard itself). */
  async #refresh(lane: Lane): Promise<void> {
    if (this.#closed) return;
    const done = this.prepare(lane).catch(() => undefined).then(() => { if (!this.#closed) this.ask(lane); });
    this.#inflight.add(done);
    try { await done; } finally { this.#inflight.delete(done); }
  }
  #inflight = new Set<Promise<void>>();
  /** Resolves once no copy is being brought up to date, nothing runs from one, and every answer is carried out. */
  async idle(): Promise<void> {
    for (;;) {
      const busy = [...this.#inflight, ...this.#locks.values(), ...(this.#answering ? [this.#answering] : [])];
      if (!busy.length) return;
      await Promise.allSettled(busy);
    }
  }

  /** The trees the owner approved for a lane (or take), newest last. */
  #approved(id: Id): string[] {
    return read<string[]>(this.store.meta(`approved:${id}`)) ?? [];
  }
  async #approve(id: Id, tree: string): Promise<void> {
    this.store.setMeta(`approved:${id}`, JSON.stringify([...this.#approved(id).filter((t) => t !== tree), tree].slice(-50)));
    const cur = this.#current.get(id);
    if (cur?.hash === tree && cur.files) await saveJson(this.#file(id, 'approved'), Object.fromEntries(cur.files)).catch(() => undefined);
  }

  /** What the card compares with: the last approved tree, or the one when the guard began. */
  #baseline(id: Id): Record<string, string> {
    for (const what of ['approved', 'base'] as const) {
      const kept = read<Record<string, string>>(readText(this.#file(id, what)));
      if (kept) return kept;
    }
    return {};
  }

  // The gate

  /** The same as `mayRun`, with a guarded project's copy brought up to date first (off the event loop): what every route asks. */
  async mayRunNow(lane: Lane, serve = false, starting = false, keepRunning = false): Promise<Wait | undefined> {
    await this.prepare(lane, undefined, keepRunning);
    if (this.#closed) throw new Error('Avec is stopping.');
    return this.mayRun(lane, serve, starting);
  }

  /**
   * Whether the lane's code may run now: build, capture, show it live, or (with `serve`) start its preview. Undefined
   * when it may (from its copy, when guarded: `exec`); else why not, with the card made sure of.
   */
  mayRun(lane: Lane, serve = false, _starting = false): Wait | undefined {
    if (this.lanes.newCheckout(lane.id, true) !== undefined) {
      this.ask(lane);
      return { kind: 'first', people: this.heldFor(lane) };
    }
    const guard = this.#guardOf(lane);
    if (!guard) return undefined;
    const cur = this.#current.get(lane.id);
    if (cur?.hash && this.#approved(lane.id).includes(cur.hash)) {
      // Approved, but what it would show is the owner's own server, which Avec did not start from the copy.
      if (!serve || !this.#ownServer.has(lane.id)) return undefined;
      this.ask(lane, true);
      return { kind: 'held', people: guard.people, answer: 'waiting', ownServer: true };
    }
    this.ask(lane, true);
    return { kind: 'held', people: guard.people, answer: this.store.meta(`guard-no:${lane.id}`) ? 'no' : 'waiting', ...(cur?.unread ? { unread: cur.unread } : {}) };
  }

  /**
   * Starts a process on the lane's (or a take's) code; `start` gets the folder to run in. Not guarded at this moment:
   * the live folder, at once, in this same turn of the event loop. Guarded: its copy, hashed again now (whoever stops
   * it registered its abort before this) and refused unless that tree is approved; the copy stays as it is until
   * `start`'s promise settles.
   */
  exec<T>(lane: Lane, start: (root: string, keep: (child: ChildProcess) => void) => T | Promise<T>, take?: { id: Id; root: string }): Promise<T> {
    const id = take?.id ?? lane.id;
    if (!this.#guardOf(lane)) {
      const root = take?.root ?? lane.repoRoot;
      try {
        this.#options.executed?.(id, root, undefined);
        return Promise.resolve(start(root, this.#keep(id, lane.id, root)));
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return this.#lock(id, async () => {
      const copy = this.copyOf(id);
      const live = take?.root ?? lane.repoRoot;
      const outputs = this.#outputsKept(id);
      let hashed: Awaited<ReturnType<typeof hashTree>>;
      try {
        if (this.alive(id) === 0) {
          // What the last process wrote in the copy is put back as approved, and its output folders are checked: changed
          // since it exited (by anything but it) means wiped, so a build never starts on output it did not make.
          const keep = new Set((this.#current.get(id)?.files ?? new Map(Object.entries(this.#baseline(id)))).keys());
          await restoreCopy(live, copy, this.#file(id, 'copy'), { outputs }, keep);
          await this.#outputsSaving.get(id);
          const was = this.#outputsAt(id);
          const now = await outputsHash(copy, outputs);
          if (now.roots.length && now.hash !== was) await wipeOutputs(copy, outputs);
        }
        hashed = await hashTree(copy, this.#file(id, 'hash'), { git: 'root', outputs });
      } catch {
        throw new Error('Avec’s copy of this project is not ready. Build again.');
      }
      const tree = hashed.hash;
      const version = this.#current.get(id)?.version;
      if (!this.#approved(id).includes(tree)) {
        // Refused, the copy still read at the same version: what it says stays, for whatever is asked next.
        this.#current.set(id, { hash: tree, files: hashed.files, ...(version ? { version } : {}) });
        if (!take) setImmediate(() => { if (!this.#closed) this.ask(lane, true); });
        throw new Error('This project changed since its tree was approved, so it asks again on the canvas.');
      }
      this.#options.executed?.(id, copy, tree);
      this.#ran.set(id, { hash: tree, files: hashed.files, ...(version ? { version } : {}) });
      this.#current.set(id, { hash: tree, files: hashed.files, ...(version ? { version } : {}) });
      // What it says back names the project, never the copy: the agent reads it.
      try {
        return scrubbed(await start(copy, this.#keep(id, lane.id, copy)), copy);
      } catch (error) {
        throw scrubbed(error, copy);
      }
    });
  }

  /**
   * Refuses a command (a preview's server, a build) that would read or run something outside the folder it starts in,
   * while the project is guarded: the live folder or Avec's by full path, another project, the home folder, a climb.
   */
  checkCommand(lane: Lane, root: string, argv: readonly string[]): void {
    if (!this.#guardOf(lane) || root === lane.repoRoot) return;
    const forbid: Forbidden = { live: realOf(lane.repoRoot), ...this.#forbid(lane, lane.id) };
    for (const arg of argv) {
      const why = pointsOutside(arg, '', forbid) ?? (arg.includes(lane.repoRoot) ? 'names the project’s own folder by its full path' : undefined);
      if (why) throw new Error(`Its command ${why}, so it would run something outside the approved project. Make the path relative to the project.`);
    }
  }

  /** What a copy's files and commands may never name: Avec's folder, and every other project and copy on this Mac. */
  #forbid(lane: Lane, id: Id): Omit<Forbidden, 'live'> {
    const own = this.copyOf(id);
    const others = this.#lanes().filter((l) => l.id !== lane.id && !nests(l.repoRoot, lane.repoRoot) && !nests(lane.repoRoot, l.repoRoot)).map((l) => realOf(l.repoRoot));
    return { avec: realOf(this.store.dir), others: [...others, ...this.#copies().filter((c) => c !== own)], home: realOf(homedir()) };
  }
  /**
   * Removes a copy and everything Avec keeps beside it (its hash, approvals, base, outputs) and the builds made from it
   * (`derived/<id>-guarded`). Not while anything started from it runs. Returns whether it went.
   */
  forgetCopy(id: Id): boolean {
    if (this.alive(id) > 0) return false;
    rmSync(this.copyOf(id), { recursive: true, force: true });
    for (const what of ['copy', 'hash', 'approved', 'base', 'outputs', 'outputs-hash'] as const) rmSync(this.#file(id, what), { force: true });
    rmSync(join(this.store.dir, 'derived', `${id}-guarded`), { recursive: true, force: true });
    for (const map of [this.#current, this.#ran]) map.delete(id);
    this.#ownServer.delete(id);
    return true;
  }

  /**
   * Copies nothing needs any more: a lane's once it is retired, or back to normal for more than a day (or not guarded
   * with no day kept at all); a take's once
   * its take is gone (or its iteration over); and any copy of an id Avec no longer knows. Run with the git tidy.
   */
  tidyCopies(now = Date.now()): Id[] {
    const state = this.store.state;
    const ids = new Set<Id>();
    const dir = this.#dir();
    try {
      for (const name of readdirSync(dir)) {
        // A file half-written by a write that never finished (a crash, a daemon stopped mid-write): gone after an hour.
        if (name.endsWith('.tmp')) {
          try { if (now - statSync(join(dir, name)).mtimeMs > 3_600_000) rmSync(join(dir, name), { force: true }); } catch { /* Gone already. */ }
          continue;
        }
        ids.add(name.replace(/\.(copy|hash|approved|base|outputs|outputs-hash)\.json$/, ''));
      }
    } catch { return []; }
    const gone: Id[] = [];
    for (const id of ids) {
      const lane = own(state.lanes, id);
      const take = laneOfTake(state, id);
      let drop: boolean;
      if (lane) {
        const since = Number(this.store.meta(`normal-since:${id}`));
        // Not guarded and never put back to normal (a copy from before Avec kept the day, or one left behind): not needed.
        drop = !!lane.retiredAt || (!this.#guardOf(lane) && (!(since > 0) || now - since > 86_400_000));
      } else if (take) {
        const it = state.iterations[state.takeOf[id] ?? ''];
        drop = !it || !['planning', 'running', 'ready'].includes(it.status);
      } else drop = true;
      if (drop && this.forgetCopy(id)) gone.push(id);
    }
    return gone;
  }

  #copies(): string[] {
    return [...this.#ownerOf.keys(), ...this.#lanes().map((l) => l.id)].map((id) => this.copyOf(id));
  }

  // What runs from a project's folders: every process `exec` started, until it exits.
  #alive = new Map<Id, Set<ChildProcess>>();
  #startedIn = new WeakMap<ChildProcess, string>();
  /** The lane a take (or lane) id belongs to. */
  #ownerOf = new Map<Id, Id>();
  /** Process groups started from each copy or folder, by their leader's pid: a build's helpers outlive the leader. */
  #groups = new Map<number, Id>();
  #keep(id: Id, laneId: Id, root: string): (child: ChildProcess) => void {
    return (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      this.#ownerOf.set(id, laneId);
      const set = this.#alive.get(id) ?? new Set();
      this.#alive.set(id, set.add(child));
      this.#startedIn.set(child, root);
      if (child.pid) this.#groups.set(child.pid, id);
      const done = () => {
        set.delete(child);
        if (set.size || this.#alive.get(id) !== set) return;
        this.#alive.delete(id);
        this.#ownerOf.delete(id);
        // The last process from the copy is gone: what its output folders hold now is what it left.
        if (root === this.copyOf(id)) {
          const saving = outputsHash(root, this.#outputsKept(id)).then((h) => writeFile(this.#file(id, 'outputs-hash'), h.hash, { mode: 0o600 })).catch(() => undefined);
          this.#outputsSaving.set(id, saving);
          void saving.finally(() => { if (this.#outputsSaving.get(id) === saving) this.#outputsSaving.delete(id); });
        }
      };
      child.once('exit', done);
      child.once('error', done);
    };
  }
  /** Kills, at once, every process started from the lane's (or take's) folders, with their process groups. */
  #kill(id: Id): void {
    for (const child of this.#alive.get(id) ?? []) {
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* not a group of its own */ }
      try { child.kill('SIGKILL'); } catch { /* gone */ }
    }
  }
  /** Resolves once none of them is alive, nor anything in their process groups; refuses to go on after 15 s. */
  async #gone(id: Id): Promise<void> {
    const deadline = Date.now() + 15_000;
    const groupAlive = () => [...this.#groups].some(([pid, of]) => {
      if (of !== id) return false;
      try { process.kill(-pid, 0); return true; } catch { this.#groups.delete(pid); return false; }
    });
    while (this.#alive.get(id)?.size || groupAlive()) {
      for (const [pid, of] of this.#groups) if (of === id) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
      if (Date.now() > deadline) throw new CopyRefused('A process started from this project is still running, so Avec does not change its copy under it.');
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  /**
   * The version a guarded lane's running preview serves: the one its copy was read at when it started. Stills taken of
   * it carry this version, not a newer one the live folder has since. Undefined when not guarded or nothing runs.
   */
  /** The version the copy was last read at (`prepare`), whether or not what it holds may run. */
  readAt(id: Id): Id | undefined {
    return this.#current.get(id)?.version;
  }

    servedVersion(lane: Lane): Id | undefined {
    if (!this.#guardOf(lane) || this.alive(lane.id) === 0) return undefined;
    return this.#ran.get(lane.id)?.version;
  }

  /** How many processes started from the lane's (or take's) folders are alive now: for tests. */
  alive(id: Id): number { return this.#alive.get(id)?.size ?? 0; }

  /** Stops what runs the lane's code, remembering to start its preview again with what an answer lets through. */
  #stop(lane: Lane): void {
    if (this.#options.stopPreview(lane) && !this.#wantsPreview(lane.id)) this.store.setMeta(`guard-preview:${lane.id}`, '1');
  }
  #wantsPreview(id: Id): boolean { return this.store.meta(`guard-preview:${id}`) === '1'; }

  /** Everyone whose words guard the project, while what is in it now waits for a yes; empty otherwise. */
  heldFor(lane: Lane): Who[] {
    const guard = this.#guardOf(lane);
    const cur = this.#current.get(lane.id);
    return guard && !(cur?.hash && this.#approved(lane.id).includes(cur.hash)) ? guard.people : [];
  }

  /** The versions a card names: their files are kept (lanes.ts `tidyRepos`). */
  keptVersions(): Set<Id> {
    const ids = new Set<Id>();
    for (const card of Object.values(this.store.state.runs ?? {})) {
      ids.add(card.versionId);
      for (const also of card.also ?? []) ids.add(also.versionId);
    }
    return ids;
  }

  /**
   * The lane's card, when it needs one and the canvas does not show it yet: guarded, with a tree not approved that
   * changed since the last approved one, or (`always`) one something asked to run. Updated in place as the tree
   * changes. A new worktree's first build is asked on its own card, or on this one.
   */
  ask(lane: Lane, always = false): void {
    if (this.#pending.has(lane.id)) return;
    const guard = this.#guardOf(lane);
    if (!guard) return this.#askFirst(lane);
    const cur = this.#current.get(lane.id);
    if (!cur) { void this.#refresh(lane); return; }
    const state = this.store.state;
    const card = state.runs?.[lane.id];
    const ownServer = this.#ownServer.has(lane.id);
    if (cur.hash && this.#approved(lane.id).includes(cur.hash) && !ownServer) {
      // Back to a tree the owner approved: its card goes.
      if (card?.guarded && (runOpen(card) || runDeclined(card))) this.store.append(system, { type: 'run.closed', laneId: lane.id });
      return this.#askFirst(lane);
    }
    const changed = cur.files ? changedPaths(this.#baseline(lane.id), cur.files) : [];
    if (!always && !cur.unread && !changed.length && !(card?.guarded && (runOpen(card) || runDeclined(card)))) return;
    const versionId = state.laneVersions[lane.id]?.at(-1) ?? card?.versionId;
    if (!versionId) return;
    const first = this.lanes.newCheckout(lane.id) !== undefined;
    const no = this.store.meta(`guard-no:${lane.id}`);
    if (card?.guarded && card.tree === cur.hash && card.unread === cur.unread && names(card, guard.people) && card.since === guard.since && !!card.wide === !!guard.wide && !!card.ownServer === ownServer && !!card.firstBuild === first && (no ? runDeclined(card) : runOpen(card))) return;
    this.store.append(system, {
      type: 'run.waiting', laneId: lane.id, versionId, ...named(guard.people), since: guard.since, guarded: true, ...(guard.wide ? { wide: true as const } : {}), ...(ownServer ? { ownServer: true as const } : {}),
      // Every change for the owner's yes (`changes`, grouped on the card); `changed` for canvases before it.
      ...(cur.hash ? { tree: cur.hash } : {}), ...(changed.length ? { changed: changed.slice(0, 30).map((c) => c.path), ...(changed.length > 30 ? { changedMore: changed.length - 30 } : {}), changes: changed.slice(0, MAX_CHANGES), changeCount: changed.length } : {}),
      ...(first ? { firstBuild: true as const } : {}), ...(no ? { declined: no } : {}), ...(cur.unread ? { unread: cur.unread } : {}), closes: true,
    });
  }

  /** A new worktree's first build, on a card of its own, when nothing else is asked there. */
  #askFirst(lane: Lane): void {
    const newest = this.store.state.laneVersions[lane.id]?.at(-1);
    if (!newest || this.lanes.newCheckout(lane.id) === undefined) return;
    const card = this.store.state.runs?.[lane.id];
    if (runOpen(card) && card.versionId === newest && card.by.id === NEW_CHECKOUT_BY) return;
    if (runOpen(card) && card.guarded) return;
    this.store.append(system, { type: 'run.waiting', laneId: lane.id, versionId: newest, by: { id: NEW_CHECKOUT_BY, name: lane.title } });
  }

  /** A new worktree's first build was asked for: the card for it. */
  askCheckout(lane: Lane): void {
    this.ask(lane);
  }

  // Takes

  /**
   * Whether a take's build waits: its project is guarded and the take's tree (its own copy, prepared first) is not
   * approved, or the takes were asked for by someone below level 3, or it is the project's first build. Then the card
   * names them and `build` runs on the owner's yes.
   */
  holdTake(lane: Lane, take: Take, build: () => Promise<unknown>): boolean {
    const state = this.store.state;
    const it = state.iterations[state.takeOf[take.id] ?? ''];
    const people: Who[] = [];
    if (it?.author.kind === 'person' && this.restricted(lane, it.author.id)) people.push({ id: it.author.id, name: it.author.name });
    const first = this.lanes.newCheckout(lane.id, true) !== undefined;
    const guard = this.#guardOf(lane);
    const cur = this.#current.get(take.id);
    const approved = !!cur?.hash && this.#approved(take.id).includes(cur.hash);
    people.push(...(guard?.people ?? []));
    const versionId = take.versionId ?? it?.takes.find((t) => t.id === take.id)?.versionId;
    if ((!people.length && !first) || (guard && approved && !first) || !versionId) return false;
    this.#takes.set(take.id, { build });
    const card = state.runs?.[take.id];
    if (runOpen(card) && card.tree === cur?.hash && names(card, unique(people))) return true;
    // What the take changes, against the project as its owner last approved it (or as it was when the guard began).
    const changed = cur?.files ? changedPaths(this.#baseline(lane.id), cur.files) : [];
    const changes = changed.length ? { changed: changed.slice(0, 30).map((c) => c.path), ...(changed.length > 30 ? { changedMore: changed.length - 30 } : {}), changes: changed.slice(0, MAX_CHANGES), changeCount: changed.length } : {};
    this.store.append(system, { type: 'run.waiting', laneId: take.id, versionId, ...named(people.length ? unique(people) : [{ id: NEW_CHECKOUT_BY, name: lane.title }]), ...(first ? { firstBuild: true as const } : {}), ...(guard ? { guarded: true as const, since: guard.since, ...(cur?.hash ? { tree: cur.hash } : {}), ...(cur?.unread ? { unread: cur.unread } : {}), ...changes } : {}) });
    return true;
  }

  /** Whether this Mac's owner said yes to the take's own card. */
  takeAllowed(lane: Lane, takeId: Id): boolean {
    const card = this.store.state.runs?.[takeId];
    return card?.allowedAt !== undefined && ownsLane(lane, card.allowedBy ?? '', this.lanes.here);
  }

  /** A take whose card the owner said yes to builds once its project's first build is allowed. */
  #runTake(lane: Lane, takeId: Id): void {
    const take = this.#takes.get(takeId);
    if (!take) return void console.log(`${new Date().toISOString()} a take’s build was allowed, but this Mac restarted since: its stills stay as they are`);
    if (this.lanes.newCheckout(lane.id, true) !== undefined) { take.queued = true; return; }
    this.#takes.delete(takeId);
    void take.build().catch((error) => console.error(`${new Date().toISOString()} a take’s build failed: ${error instanceof Error ? error.message : error}`));
  }

  /**
   * Someone picks a take: its change comes into the project as a version of its own. Asked for or picked by someone
   * below level 3, the project is guarded in their name.
   */
  picking(lane: Lane, person: Id, takeId: Id): void {
    const state = this.store.state;
    const it = state.iterations[state.takeOf[takeId] ?? ''];
    const people: Who[] = [];
    if (it?.author.kind === 'person' && this.restricted(lane, it.author.id)) people.push({ id: it.author.id, name: it.author.name });
    if (this.restricted(lane, person)) people.push({ id: person, name: this.#nameOf(person) });
    if (people.length) this.hold(lane.id, unique(people));
  }

  #nameOf(person: Id): string {
    const state = this.store.state;
    for (const author of [...Object.values(state.iterations).map((i) => i.author), ...Object.values(state.comments).map((c) => c.author)]) {
      if (author.kind === 'person' && judgedAs(author) === person) return author.name;
    }
    return 'Someone';
  }

  // What the log says

  #onEntry(entry: LogEntry): void {
    const { op } = entry;
    // Only this Mac's own word on what its agents did; the room's copies of those are left out before they get here.
    // Answers and requests for takes come from the room.
    if (entry.room !== undefined && op.type !== 'run.allowed' && op.type !== 'run.declined' && op.type !== 'iteration.asked') return;
    switch (op.type) {
      case 'comment.delivered': {
        const comment = own(this.store.state.comments, op.commentId);
        const laneId = own(this.store.state.threads, comment?.threadId ?? '')?.anchor.laneId;
        if (laneId && comment) this.handed(laneId, op.sessionId, [comment]);
        return;
      }
      case 'iteration.asked': {
        // Takes are words delivered to agents working on the project.
        const lane = this.#local(op.iteration.laneId);
        const author = entry.actor.kind === 'person' ? entry.actor : undefined;
        const id = author ? judgedAs(author) ?? author.id : '';
        if (lane && author && this.restricted(lane, id)) this.hold(lane.id, { id, name: author.name });
        return;
      }
      case 'turn.started': {
        const lane = this.#local(op.laneId);
        if (lane) this.see(op.sessionId, lane);
        return;
      }
      case 'version.created':
      case 'turn.ended': {
        // A new tree, or the end of a turn that wrote one: a guarded project's card says so.
        const lane = this.#local(op.type === 'version.created' ? op.version.laneId : op.laneId);
        if (op.type === 'version.created' && op.version.sessionId && lane) this.see(op.version.sessionId, lane);
        if (lane && this.#guardOf(lane)) void this.#refresh(lane);
        if (op.type === 'turn.ended') this.#syncWatch();
        return;
      }
      case 'run.allowed':
        return this.#yes(entry, op.laneId, op.versionId, op.firstBuild === true, op.back === true);
      case 'run.declined': {
        const lane = this.#local(op.laneId);
        return lane ? this.#answer(lane, () => this.#no(entry, op.laneId, op.versionId)) : undefined;
      }
      default:
        return;
    }
  }

  /** Answers are carried out one at a time, in the order they came. */
  #answer(lane: Lane, decide: () => void | Promise<void>): void {
    this.#pending.add(lane.id);
    const next = (this.#answering ?? Promise.resolve()).then(async () => {
      this.#pending.delete(lane.id);
      if (!this.#closed) await decide();
    }).catch((error) => console.error(`${new Date().toISOString()} an answer on a card failed: ${error instanceof Error ? error.message : error}`)).finally(() => this.#pending.delete(lane.id));
    const tail = next.finally(() => { if (this.#answering === tail) this.#answering = undefined; });
    this.#answering = tail;
  }
  #answering: Promise<void> | undefined;
  /** Lanes with an answer being carried out: their card is not replaced meanwhile. */
  #pending = new Set<Id>();
  /** Resolves once every answer given so far is carried out. */
  async answered(): Promise<void> {
    while (this.#answering) await this.#answering;
  }

  /** The owner's yes on a card, as the log took it (state.ts checks who and the signature; devices.ts the room's copies). */
  #yes(entry: LogEntry, laneId: Id, versionId: Id, firstOnly: boolean, back: boolean): void {
    const lane = this.#local(laneId);
    const card = this.store.state.runs?.[laneId];
    if (!lane || entry.actor.kind !== 'person' || !ownsLane(lane, entry.actor.id, this.lanes.here)) return;
    const by = entry.actor.id;
    if (!card || card.versionId !== versionId) return;
    if (firstOnly && card.firstAllowedAt === entry.at) {
      if (this.lanes.newCheckout(lane.id) !== undefined) this.lanes.checkoutAllowed(lane.id);
      return this.ask(lane);
    }
    if (card.allowedAt !== entry.at || card.allowedBy !== by) return;
    if ((card.firstBuild === true || card.by.id === NEW_CHECKOUT_BY) && this.lanes.newCheckout(lane.id) !== undefined) this.lanes.checkoutAllowed(lane.id);
    const name = entry.actor.name;
    // Back to normal: the guard ends for the whole project, whatever is in it now.
    if (back) return this.#answer(lane, () => this.#backToNormal(lane, name));
    // A take: its tree, as its card showed it.
    if (laneId !== lane.id) {
      return this.#answer(lane, async () => {
        if (card.tree) await this.#approve(laneId, card.tree);
        this.#runTake(lane, laneId);
      });
    }
    // A first build's own card: it runs, unless the project is guarded, whose card then shows.
    if (card.by.id === NEW_CHECKOUT_BY) return this.#guardOf(lane) ? this.ask(lane, true) : this.#run(lane);
    this.#answer(lane, async () => {
      // A copy being brought up to date finishes first: what it holds is then what the card is checked against.
      await this.#lock(lane.id, async () => undefined);
      // Exactly the tree on the card is approved. What builds next is the live folder brought up again: the same tree
      // builds at once; one that moved on since asks again.
      if (card.tree) await this.#approve(lane.id, card.tree);
      const said = this.store.meta(`guard-no:${lane.id}`) !== undefined;
      if (said) this.store.deleteMeta(`guard-no:${lane.id}`);
      if (said) this.#tell(lane, `${name} said yes after all, so this change is being built.`, 'done');
      this.#taken(lane);
      this.#run(lane);
    });
  }

  /** Back to normal: the owner looked at it. The project and everything its guard covered run as before. */
  #backToNormal(lane: Lane, _name: string): void {
    const all = this.#covered(lane);
    const repos = new Set(all.map((l) => this.lanes.repoOf(l)));
    for (const [key, guard] of this.#guards()) {
      if (repos.has(key) || this.#roots(key, guard).some((root) => all.some((l) => nests(root, l.repoRoot)))) this.store.deleteMeta(`guard:${key}`);
    }
    // The chats that carried words here carry them no more into these projects: only new words guard them again.
    const at = Date.now();
    for (const [key, value] of this.store.metaPrefixed('held-source:')) {
      const source = read<Source>(value);
      if (!source?.repos) continue;
      const hit = Object.keys(source.repos).filter((r) => repos.has(r));
      if (!hit.length) continue;
      const repos2 = { ...source.repos };
      for (const r of hit) delete repos2[r];
      this.store.setMeta(key, JSON.stringify({ ...source, repos: repos2, cleared: { ...source.cleared, ...Object.fromEntries(hit.map((r) => [r, at])) } } satisfies Source));
    }
    // A guard that still covers one of them (an outer project guarded on its own) stays.
    for (const each of all) {
      this.store.deleteMeta(`guard-no:${each.id}`);
      // A wide guard begun before this no longer covers it: the owner put it back to normal since.
      this.store.setMeta(`normal-since:${each.id}`, String(at));
      this.#writeOld(each, this.#guardOf(each));
      if (!this.#guardOf(each)) this.#options.guardChanged?.(each, false);
    }
    this.#syncWatch();
    for (const each of all) {
      const card = this.store.state.runs?.[each.id];
      if (card && card.by.id !== NEW_CHECKOUT_BY && (card.allowedAt !== undefined || runDeclined(card) || runOpen(card))) this.store.append(system, { type: 'run.closed', laneId: each.id });
    }
    for (const each of all) if (!this.#guardOf(each)) this.#run(each);
  }

  /** The owner's no: nothing builds and the project stays guarded; whoever asked is told. */
  #no(entry: LogEntry, laneId: Id, versionId: Id): void {
    const lane = this.#local(laneId);
    const card = this.store.state.runs?.[laneId];
    if (!lane || lane.id !== laneId || entry.actor.kind !== 'person' || !ownsLane(lane, entry.actor.id, this.lanes.here)) return;
    const by = entry.actor.id;
    if (!card || card.versionId !== versionId || card.declinedAt !== entry.at || card.declinedBy !== by) return;
    if (!this.#guardOf(lane)) return;
    this.store.setMeta(`guard-no:${lane.id}`, by);
    this.#stop(lane);
    this.#tell(lane, `${entry.actor.name} said no to building this change, so it stays unbuilt.`, 'not_done');
  }

  /**
   * The owner's Try again on a card Avec could not read: the copy is brought up again and the card asked for what is
   * there now. Never a yes: nothing builds from it.
   */
  recheck(lane: Lane): void {
    this.#answer(lane, async () => { await this.prepare(lane).catch(() => undefined); this.ask(lane, true); });
  }

  /** The lane's answered card goes once its answer is carried out. */
  #taken(lane: Lane): void {
    const card = this.store.state.runs?.[lane.id];
    if (card && card.by.id !== NEW_CHECKOUT_BY && card.allowedAt !== undefined) this.store.append(system, { type: 'run.closed', laneId: lane.id });
  }

  /** Runs the lane as after any turn, starting its preview again if the guard stopped it. */
  #run(lane: Lane): void {
    const preview = this.#wantsPreview(lane.id);
    if (this.mayRun(lane, preview)) return;
    if (preview) this.store.deleteMeta(`guard-preview:${lane.id}`);
    this.#options.run(lane, preview);
  }

  /** One line from the agent in every thread on this project whose words guard it. */
  #tell(lane: Lane, text: string, status: 'done' | 'not_done'): void {
    const guard = this.#guardOf(lane);
    const ids = new Set((guard?.people ?? []).map((p) => p.id));
    const since = (guard?.since ?? Date.now()) - 60_000;
    const repo = new Set(this.#covered(lane).map((l) => l.id));
    const state = this.store.state;
    const threads = new Set<Id>();
    for (const [commentId, delivered] of Object.entries(state.delivered)) {
      const comment = own(state.comments, commentId);
      if (!comment || comment.author.kind !== 'person' || !ids.has(judgedAs(comment.author)!) || delivered.at < since) continue;
      if (repo.has(own(state.threads, comment.threadId)?.anchor.laneId ?? '')) threads.add(comment.threadId);
    }
    for (const threadId of threads) {
      const there = this.#local(own(state.threads, threadId)?.anchor.laneId);
      if (!there) continue;
      const agent = Object.keys(state.deliveredByAgent).some((k) => k.endsWith(':codex') && own(state.comments, k.slice(0, -':codex'.length))?.threadId === threadId) ? 'codex' : 'claude';
      const actor: Actor = { kind: 'agent', agent, laneId: there.id };
      this.store.append(actor, { type: 'comment.added', comment: { id: newId('c'), threadId, author: actor, text, mentions: [], createdAt: Date.now(), reply: { status, commentIds: [] } } });
    }
  }

  /** This Mac's own lanes. */
  #lanes(): Lane[] {
    return Object.values(this.store.state.lanes).filter((lane) => this.#local(lane.id)?.id === lane.id && !lane.retiredAt);
  }

  /** This Mac's own lane (or a take of one), when `laneId` is one. */
  #local(laneId: Id | undefined): Lane | undefined {
    const state = this.store.state;
    const lane = own(state.lanes, laneId ?? '') ?? own(state.lanes, laneOfTake(state, laneId ?? '') ?? '');
    return this.lanes.isLocal(lane) ? lane : undefined;
  }
}

/** Whether one folder holds the other, or they are the same. */
function nests(a: string, b: string): boolean {
  const x = a.replace(/\/+$/, ''), y = b.replace(/\/+$/, '');
  return x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`);
}

/** An id as a file name. */
const safe = (id: Id) => id.replace(/[^A-Za-z0-9_-]/g, '_');

function readText(path: string): string | undefined {
  try { return readFileSync(path, 'utf8'); } catch { return undefined; }
}

async function saveJson(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, path);
}

function read<T>(text: string | undefined): T | undefined {
  try {
    return (JSON.parse(text ?? 'null') as T | null) ?? undefined;
  } catch {
    return undefined;
  }
}

function realOf(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

/** The copy's path taken out of what a process said (an error, a build's output): the project's own paths instead. */
function scrubbed<T>(value: T, copy: string): T {
  const real = realOf(copy);
  const clean = (text: string) => text.split(`${real}/`).join('').split(`${copy}/`).join('').split(real).join('.').split(copy).join('.');
  if (value instanceof Error) { value.message = clean(value.message); if (value.stack) value.stack = clean(value.stack); return value; }
  if (value && typeof value === 'object' && typeof (value as { errors?: unknown }).errors === 'string') return { ...value, errors: clean((value as unknown as { errors: string }).errors) };
  return value;
}
