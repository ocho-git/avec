// Running a change asked for by someone who may not start processes on this Mac.
//
// Level 2 lets someone prompt this Mac's agent; level 3 lets them start processes here. A change the agent made for
// someone below level 3 runs as soon as anything builds or serves it: a web dev server reloads it, a Swift macro or
// build plugin runs at build time, the built app runs in the simulator. So running it counts as starting a process.
//
// The rule holds a repository from a moment in time, not a chat:
//
// - When such a person's words are handed to an agent here (delivered to a chat, a woken turn, a Codex chat, takes,
//   or shown to it as a thread's context), their repository is marked: "requests waiting since <time>, from <who>".
//   The repository is every lane that shares its git folder, worktrees inside and outside its folder, now and later.
//   The mark is stored at that moment (`mark:<repo>`).
// - While it is marked, the whole repository is held once anything may have changed in it: a version of any of its
//   worktrees made since, or a tool that may change files (anything but a short list of reading tools) run by a chat
//   that was handed the words. Nothing serves it live either (a preview would reload the next edit). Anything that
//   asks to run makes a version of every worktree first; one Avec cannot read is held, and the card says why.
// - One card per repository, on one of its worktrees: who asked and since when, the owner's own edits if any, and
//   every other worktree changed since, each at its newest version. Yes: exactly those versions build and the mark is
//   cleared; a worktree that changed after the card was asked makes it ask again instead. No: it stays unbuilt and
//   marked, with "Build it after all" and "Back to normal" (the owner fixed it by hand).
// - The chat that was handed the words carries the mark into another repository only when it is seen working there
//   (`held-source:<session>`); that repository is marked the same way from that moment.
// - While a turn of that chat runs there, a yes is recorded and nothing builds until it ends; a turn that goes quiet
//   for a few minutes is taken as ended, so the card shows, and counted as having changed files.
//
// Everything is in the store's meta: a restart reads it back exactly. `mayRun` is the one gate every build, capture,
// preview start, live screen and take asks. Only the Mac's owner answers (`run.allowed`, `run.declined`).
import { own, judgedAs, laneOfTake, levelOn, ownsLane, runDeclined, runOpen, type Actor, type Comment, type Id, type Lane, type LogEntry, type RunWait, type Take } from '@avec/protocol';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newId } from './ids.ts';
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';
import { guarded } from './guard.ts';

const system = { kind: 'system' } as const;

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
const named = (people: Who[]) => ({ by: people[0]!, ...(people.length > 1 ? { others: people.slice(1) } : {}) });
const unique = (people: Who[]): Who[] => people.filter((p, i) => people.findIndex((q) => q.id === p.id) === i);
const names = (card: RunWait, people: Who[]) => people.length === 1 + (card.others?.length ?? 0) && people.every((p) => p.id === card.by.id || card.others?.some((o) => o.id === p.id));

/**
 * Tools that only read: running one changes nothing a build would pick up. Every other tool counts as one that may
 * change files, unknown ones and other servers' tools included. Avec's own tools are matched by their exact names, as
 * the plugin's server (`plugin_avec_avec`) or a server added by hand as `avec`: never another server that has `avec`
 * in its name.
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

/** A chat that was handed such words: whose, and the repositories it has carried them into, with when. */
interface Source { people: Who[]; repos: Record<string, number> }

/** A repository's mark, as kept in `mark:<repo>`. */
/**
 * One hand-over of someone's words to an agent: its own number on this Mac (`id`, also `at`: a sequence that never
 * goes back, near the clock), whose words, the chat that has them, and how far that chat is with them. `handed`: no
 * turn of that chat has had them yet, so nothing it wrote can hold them. `started`: a turn (or a tool) of that chat
 * has run since. `ended`: that turn ended; what it wrote is in the working copies. A hand-over with no chat known is
 * `ended` from the start. Kept by an older Avec without `id` or `state`: read as `ended`.
 */
interface Ask { at: number; who: Who; id?: number; session?: string; state?: 'handed' | 'started' | 'ended' }

interface Mark {
  /** Each hand-over. */
  asks: Ask[];
  /** Requests up to this time are answered: the owner's yes, or Back to normal. */
  cleared?: number;
  /** The owner said no: it stays until they build it after all or go back to normal. */
  no?: { by: Id; at: number };
  /**
   * The owner's yes, for every worktree's version on the card, waiting for a running turn to end. It covers exactly
   * the hand-overs the card listed (`ids`), and only while nothing wrote after that card (`seq`). One kept without
   * them (an older Avec) covers nothing, and the card asks again.
   */
  yes?: { versions: Record<Id, Id>; by: Id; at: number; ids?: number[]; seq?: number };
  /** The worktree the repository's card is on, once it showed. */
  card?: Id;
  /** The card as this Mac last showed it: its time in the log, the sequence when it was decided, and the hand-overs it lists. */
  shown?: { at: number; seq: number; ids: number[] };
  /** A yes was taken back after its card closed (the files changed before the build): the next card says it asks again. */
  again?: true;
  /** A chat that was handed the words ran a tool that may change files since: the whole repository is held. */
  wrote?: { at: number; tool: string };
  /** Worktrees Avec could not read while requests waited, and why: held, whatever their newest version says. */
  unread?: Record<Id, string>;
  /** Per worktree: its web preview was stopped for the mark, and starts again with what an answer lets through. */
  lanes: Record<Id, { preview?: true }>;
}

/** A yes being carried out (`Runs.#pins`). */
interface Pins { seq: number; at: number; mark: Mark; builds: Record<Id, Id>; nested: Record<Id, Id>; spent: Id[] }

/** What the repository's card should say now: its worktree, each changed worktree's version, whose requests, why. */
interface Want {
  card: Lane;
  versions: Record<Id, Id>;
  people: Who[];
  since: number;
  /** The hand-overs whose words may be in the working copies now: what a yes to this card covers. */
  ids: number[];
  mine: boolean;
  unread?: string;
  /** A tool that may change files still runs there. */
  working?: true;
}

/** Why the gate says no. */
export type Wait =
  | { kind: 'first'; people: Who[] }
  | { kind: 'working'; people: Who[]; agent: 'claude' | 'codex' }
  | { kind: 'held'; people: Who[]; answer: 'waiting' | 'no' };

/** What the owner is told when the gate stops their own build, capture or preview. */
export function waitLine(wait: Exclude<Wait, { kind: 'first' }>): string {
  const names = namesOf(wait.people);
  if (wait.kind === 'working') return `${wait.agent === 'codex' ? 'Codex' : 'Claude'} is still working on a change asked for by ${names}. Nothing builds until it finishes and you say yes on the canvas, in your own browser.`;
  if (wait.answer === 'no') return `You said no to building ${names}’s change. On the canvas, in your own browser, choose Build it after all, or Back to normal once you have fixed it by hand.`;
  return `${names} asked for a change here, which waits for your yes on the canvas, in your own browser.`;
}

/** What the agent is told when the gate stops its build or capture. */
export function agentWaitLine(wait: Exclude<Wait, { kind: 'first' }>): string {
  const names = namesOf(wait.people);
  if (wait.kind === 'held' && wait.answer === 'no') return `The owner said no to building this change, asked for by ${names}. Reply without building.`;
  return `This change was asked for by ${names}, who may not start processes on this Mac. The build waits for its owner to say yes on the canvas. Finish the change and reply without building.`;
}

export interface RunsOptions {
  /** Stops whatever runs the lane's code now: its web preview (starting or running) and any build. Says whether a preview was. */
  stopPreview(lane: Lane): boolean;
  /** Builds the lane and takes its stills as after any turn, and starts its web preview again if `preview`. */
  run(lane: Lane, preview: boolean): void;
}

export class Runs {
  readonly store: Store;
  readonly lanes: Lanes;
  /** How long a held turn may show no sign of life before it counts as ended. */
  quietMs = 3 * 60_000;
  /** How long a tool that may change files, begun and never reported ended, counts as still writing. */
  openToolMs = 600_000;
  /** How long a yes's clearing is kept for a held chat's write to put the mark back (until a new turn starts). */
  clearedByYesMs = 600_000;
  #options: RunsOptions;
  /** Takes whose build waits, by take id: the build to run on a yes. Kept in memory only (docs/OPEN.md). */
  #takes = new Map<Id, { build: () => Promise<unknown>; queued?: true }>();

  constructor(store: Store, lanes: Lanes, options: RunsOptions) {
    this.store = store;
    this.lanes = lanes;
    this.#options = options;
    for (const [repo, kept] of Object.entries(read<Record<string, Record<string, { n: number; at: number }>>>(store.meta('open-tools')) ?? {})) this.#open.set(repo, new Map(Object.entries(kept)));
    // A lane never leaves a marked repository because where its git folder points changed (lanes.ts `repoOf`).
    lanes.keepsRepo = (key) => {
      const kept = read<Partial<Mark>>(store.meta(`mark:${key}`));
      return !!kept && this.#asks({ asks: kept.asks ?? [], ...(kept.cleared !== undefined ? { cleared: kept.cleared } : {}), lanes: {} }).length > 0;
    };
    this.#migrate();
    store.subscribe((entry) => this.#onEntry(entry));
    lanes.onSeen = (sessionId, lane) => this.see(sessionId, lane);
    lanes.onTool = (sessionId, tool, where, phase) => this.tool(sessionId, tool, where, phase);
    lanes.freshFor = (lane) => this.#marked(lane);
    // The plugin's tool hooks skip Avec while no project is paused only once this Mac's daemon says it keeps the
    // `watching` file: an older daemon never writes it and relies on every tool call (`watches`, with its process id).
    // And which Node to start the plugin's hooks with, so nothing on a project's PATH decides it.
    try {
      writeFileSync(join(this.store.dir, 'watches'), String(process.pid));
      writeFileSync(join(this.store.dir, 'node'), process.execPath);
    } catch { /* The hooks send every call and find Node themselves. */ }
    rmSync(join(this.store.dir, 'watching'), { force: true });
    this.#syncWatch();
    lanes.onHanded = (laneId, sessionId, comments) => this.handed(laneId, sessionId, comments);
    // A yes that waited for a turn when this Mac stopped builds once nothing holds it; a quiet held turn ends.
    this.#timer = setInterval(guarded('the build check', () => this.tick()), 20_000);
    this.#timer.unref();
    setImmediate(() => { if (!this.#closed) void this.tick(); });
  }

  #timer: ReturnType<typeof setInterval>;
  #closed = false;
  /** Stops the clock that looks at held turns, before the store closes. */
  close(): void {
    this.#closed = true;
    clearInterval(this.#timer);
    // An Avec started after this one may be an older one, which relies on every tool call.
    try { if (readFileSync(join(this.store.dir, 'watches'), 'utf8') === String(process.pid)) rmSync(join(this.store.dir, 'watches'), { force: true }); } catch { /* Gone already. */ }
    // Nothing is watched once this Avec stops; the next one writes it again while something is marked.
    if (this.#watchStamp !== undefined) rmSync(join(this.store.dir, 'watching'), { force: true });
  }

  /**
   * Ends held turns gone quiet, so their cards show, and builds what a yes let through once nothing holds it. Each
   * marked repository's worktrees are read off the event loop first, then decided on.
   */
  async tick(): Promise<void> {
    if (this.#closed || this.#ticking) return;
    this.#ticking = true;
    try {
      // A tool that may change files, begun long ago and never reported ended, is over: its chat died with it.
      let expired = false;
      for (const open of this.#open.values()) for (const [sessionId, o] of open) if (Date.now() - o.at >= this.openToolMs) { open.delete(sessionId); expired = true; }
      if (expired) this.#saveOpen();
      const seen = new Set<string>();
      for (const lane of this.#lanes()) {
        const repo = this.lanes.repoOf(lane);
        if (seen.has(repo) || !this.#marked(lane)) continue;
        seen.add(repo);
        // A card that says a chat is working, once nothing does any more (a tool whose chat died never says it ended):
        // asked again, so the owner can answer it.
        const card = this.store.state.runs?.[this.#mark(lane).card ?? lane.id];
        if (card?.working && (runOpen(card) || runDeclined(card)) && !this.#want(lane, true)?.working) { this.#afterTools(lane); continue; }
        if (!this.#mark(lane).yes && !this.#stale(lane)) continue;
        await this.prepare(lane).catch(() => undefined);
        if (this.#closed) return;
        this.#working(lane);
        if (this.#mark(lane).yes) this.#tryRun(lane);
      }
    } finally {
      this.#ticking = false;
    }
  }
  #ticking = false;

  /** Whether a held turn in the lane's repository has gone quiet, so the sweep will end it. */
  #stale(lane: Lane): boolean {
    const repo = this.lanes.repoOf(lane);
    return this.#running().some((turn) => this.#source(turn.sessionId)?.repos[repo] !== undefined && Date.now() - this.lanes.lastSign(turn.sessionId) > this.quietMs);
  }

  // Who may

  /** Whether the person may not start processes on the lane's Mac. */
  restricted(lane: Lane, person: Id): boolean {
    return !ownsLane(lane, person, this.lanes.here) && levelOn(this.store.state, lane, person, this.lanes.here) < 3;
  }

  /** Every author among these comments who may not start processes there, once each. */
  restrictedAuthors(lane: Lane, comments: readonly Comment[]): Who[] {
    return unique(comments.flatMap((c) => (c.author.kind === 'person' && this.restricted(lane, judgedAs(c.author)!) ? [{ id: judgedAs(c.author)!, name: c.author.name }] : [])));
  }

  // What is kept

  #source(sessionId: string | undefined): Source | undefined {
    const kept = sessionId ? read<Partial<Source> & { people: Who[] }>(this.store.meta(`held-source:${sessionId}`)) : undefined;
    // Kept by the Avec before (c637ada) as `{ people, since }`: carried nowhere yet, until it is seen working somewhere.
    return kept ? { people: kept.people, repos: kept.repos ?? {} } : undefined;
  }

  /** The lane's repository's mark. One kept by the Avec before this one (c985a3d), per lane, is read as one mark. */
  #mark(lane: Lane): Mark {
    const kept = read<Mark & { lanes: Record<Id, { cleared?: number; no?: { by: Id; at: number }; yes?: unknown; marked?: Id; preview?: true }> }>(this.store.meta(`mark:${this.lanes.repoOf(lane)}`));
    if (!kept) return { asks: [], lanes: {} };
    // A request kept by an older Avec has no number: one made from where it sits, the same on every read, and far
    // from this Mac's sequence. Its words may be in the working copies (no `state`: `ended`).
    (kept.asks ?? []).forEach((a, i) => { a.id ??= a.at * 1000 + i; });
    const old = Object.values(kept.lanes ?? {}).some((h) => h.cleared !== undefined || h.no || h.yes || h.marked);
    if (!old) return { ...kept, lanes: kept.lanes ?? {} };
    // Answered for the repository only as far as every one of its lanes was; a no on any is a no; a yes that waited
    // asks again; a lane held for a change git does not show holds the whole repository.
    const cleared = Math.min(...this.#repo(lane).map((l) => kept.lanes[l.id]?.cleared ?? -1));
    const no = Object.values(kept.lanes).find((h) => h.no)?.no;
    const marked = Object.values(kept.lanes).some((h) => h.marked);
    return {
      asks: kept.asks ?? [], ...(cleared >= 0 ? { cleared } : {}), ...(no ? { no } : {}), ...(marked ? { wrote: { at: Date.now(), tool: 'an edit git does not show' } } : {}),
      lanes: Object.fromEntries(Object.entries(kept.lanes).flatMap(([id, h]) => (h.preview ? [[id, { preview: true as const }]] : []))),
    };
  }

  /** Saves a repository's mark, and the older Avec's key for each of its lanes, so going back keeps the hold. */
  #save(lane: Lane, mark: Mark): void {
    this.store.setMeta(`mark:${this.lanes.repoOf(lane)}`, JSON.stringify(mark));
    this.#syncWatch();
    const asks = this.#asks(mark);
    for (const at of this.#repo(lane)) {
      const old = this.store.meta(`run-hold:${at.id}`);
      // With the whole mark beside what the older Avec reads: a mark found only here is restored exactly (`#migrate`).
      if (asks.length) this.store.setMeta(`run-hold:${at.id}`, JSON.stringify({ by: asks[0]!.who, preview: mark.lanes[at.id]?.preview === true, since: asks[0]!.at, mark }));
      else if (old !== undefined && old !== 'null') this.store.setMeta(`run-hold:${at.id}`, 'null');
    }
  }

  /**
   * The marker file the plugin's tool hooks look for before they start at all (`watching` in the daemon's folder):
   * there while any repository on this Mac is marked, so tool calls cost next to nothing otherwise.
   */
  #syncWatch(): void {
    const on = this.#lanes().some((lane) => this.#marked(lane));
    const file = join(this.store.dir, 'watching');
    const stamp = () => { try { const s = statSync(file); return `${s.ino}:${s.mtimeMs}`; } catch { return undefined; } };
    try {
      // The file Avec wrote, untouched: one removed (or removed and made again) in the meantime let tool hooks skip
      // Avec, so every turn running since counts as unseen (lanes.ts `unproven`).
      if (on && this.#watchStamp !== undefined && stamp() !== this.#watchStamp) {
        console.error(`${new Date().toISOString()} ${file} was removed or replaced while a project was paused: running turns count as unseen`);
        this.lanes.setWatching(false);
        this.#watchStamp = undefined;
        rmSync(file, { force: true });
      }
      if (on && !existsSync(file)) { writeFileSync(file, ''); this.#watchStamp = stamp(); }
      if (!on) { this.#watchStamp = undefined; if (existsSync(file)) rmSync(file, { force: true }); }
    } catch (error) {
      console.error(`${new Date().toISOString()} could not ${on ? 'write' : 'remove'} ${file}: ${error instanceof Error ? error.message : error}`);
    }
    this.lanes.setWatching(on && existsSync(file));
  }
  #watchStamp: string | undefined;

  #change(lane: Lane, change: (mark: Mark) => void): Mark {
    const mark = this.#mark(lane);
    change(mark);
    this.#save(lane, mark);
    return mark;
  }

  /** Holds kept by the Avecs before this one (6c32fcb, c637ada), read once: each marks its repository from when it began. */
  #migrate(): void {
    const answered = new Map<string, boolean>();
    for (const lane of this.#lanes()) {
      const mark = this.#mark(lane);
      const waiting = this.#asks(mark).length > 0;
      const raw = this.store.meta(`run-hold:${lane.id}`);
      // This Avec writes the older key for every lane of a repository whose requests wait. Cleared on all of them while
      // they still wait: the older Avec ran in between and its owner said yes there. Cleared on some only: it asks again.
      if (waiting && raw !== undefined) {
        const repo = this.lanes.repoOf(lane);
        answered.set(repo, (answered.get(repo) ?? true) && raw === 'null');
        continue;
      }
      const at = Date.now();
      // The hold of the Avec from 6c32fcb: whoever asked, from when it began.
      const old = read<{ by?: Who; also?: Who[]; since?: number; preview?: boolean; mark?: Mark }>(raw);
      if (old?.mark && !waiting) {
        // This Avec's own, found only beside the older key: restored as it was, `wrote` and all.
        Object.assign(mark, old.mark, { lanes: { ...old.mark.lanes } });
      } else if (old?.by && !waiting) {
        for (const who of unique([old.by, ...(old.also ?? [])])) mark.asks.push({ at: old.since ?? 0, who });
        if (old.preview) (mark.lanes[lane.id] ??= {}).preview = true;
        // What the chat did since is not known: held as if it wrote, never weaker than the hold it was.
        mark.wrote ??= { at, tool: 'an edit the Avec before this one did not keep' };
      }
      // The hold of the Avec from c637ada: its held version and its no, and the chats seen there.
      const kept = read<{ sources?: Record<string, { people: Who[]; since: number }>; held?: { people: Who[]; answer: 'waiting' | 'no'; by?: Id }; preview?: true }>(this.store.meta(`hold:${lane.id}`));
      if (kept && !waiting && !old?.by) {
        const sources = Object.entries(kept.sources ?? {});
        const people = unique([...(kept.held?.people ?? []), ...sources.flatMap(([, s]) => s.people)]);
        // A held version is held from before it was made; requests with no version yet, from when they came.
        const since = kept.held ? 0 : Math.min(...sources.map(([, s]) => s.since));
        for (const who of people) mark.asks.push({ at: since, who });
        if (people.length && kept.held?.answer === 'no') mark.no = { by: kept.held.by ?? '', at };
        if (kept.preview) (mark.lanes[lane.id] ??= {}).preview = true;
        for (const [sessionId] of sources) {
          const source = this.#source(sessionId);
          if (source) this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ ...source, repos: { ...source.repos, [this.lanes.repoOf(lane)]: since } } satisfies Source));
        }
      }
      if (kept) this.store.deleteMeta(`hold:${lane.id}`);
      if (((old?.by || old?.mark) && !waiting) || kept) this.#save(lane, mark);
    }
    for (const [repo, yes] of answered) {
      const lane = this.#lanes().find((l) => this.lanes.repoOf(l) === repo);
      // Answered by the Avec before this one, which kept no time: everything up to now.
      if (yes && lane) this.#clear(lane, 'all');
    }
  }

  // Marks

  /** The requests not yet answered, oldest first. */
  #asks(mark: Mark): Ask[] {
    const cleared = mark.cleared ?? -1;
    return mark.asks.filter((a) => a.at > cleared).sort((a, b) => a.at - b.at);
  }

  /** Whether the lane's repository has requests waiting. */
  #marked(lane: Lane): boolean {
    return this.#asks(this.#mark(lane)).length > 0;
  }

  /**
   * Words from someone below level 3 are handed to an agent on this project (a chat, a woken turn, a Codex chat,
   * takes): from now on its repository is held once anything changes, and nothing serves it live. The chat, if one,
   * carries them on.
   */
  hold(laneId: Id, who: Who | Who[], sessionId?: string): void {
    const lane = this.#local(laneId);
    if (!lane) return;
    const people = Array.isArray(who) ? who : [who];
    if (sessionId) {
      const known = this.#source(sessionId);
      const repo = this.lanes.repoOf(lane);
      this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ people: unique([...(known?.people ?? []), ...people]), repos: { ...known?.repos, [repo]: known?.repos[repo] ?? Date.now() } } satisfies Source));
    }
    // A chat in a turn has them now; one between turns (a woken turn still waiting its turn, a chat handed them as it
    // stopped) has them once its next turn or tool runs. With no chat known, they may be anywhere already.
    const running = sessionId !== undefined && this.store.state.running[sessionId] !== undefined;
    this.#markRepo(lane, people, sessionId, !sessionId ? 'ended' : running ? 'started' : 'handed');
  }

  /**
   * The one place that decides whether text handed to an agent marks its project: comments delivered to a chat, the
   * thread read as context, the comment that started a thread given along with a follow-up. Whoever wrote any of it
   * below level 3 marks the repository now.
   */
  handed(laneId: Id, sessionId: string | undefined, comments: readonly Comment[]): void {
    const lane = this.#local(laneId);
    if (!lane) return;
    const by = this.restrictedAuthors(lane, comments);
    if (by.length) this.hold(lane.id, by, sessionId || undefined);
  }

  #markRepo(lane: Lane, people: Who[], session: string | undefined, state: NonNullable<Ask['state']>): void {
    const mark = this.#mark(lane);
    const waiting = this.#asks(mark);
    // Each hand-over is a request of its own, which only a yes that lists it answers. The same person's words to the
    // same chat, handed again before it ran, are one request: nothing has had either yet.
    let added = false;
    for (const who of people) {
      if (state === 'handed' && waiting.some((a) => a.who.id === who.id && a.session === session && a.state === 'handed')) continue;
      const id = this.#seq();
      mark.asks.push({ at: id, id, who, ...(session ? { session } : {}), state });
      added = true;
    }
    // Someone whose request already waits: the card is not asked again for it here; a yes covers only what it listed.
    const fresh = people.filter((who) => !waiting.some((a) => a.who.id === who.id));
    if (!fresh.length) {
      if (added) this.#save(lane, mark);
      return;
    }
    // The card goes where the words came in, unless the repository's card already shows elsewhere.
    mark.card ??= lane.id;
    this.#save(lane, mark);
    this.#stopRepo(lane);
    this.ask(lane);
  }

  /**
   * Something of a chat shows in a project's folder (a hook, a tool call, a build request): a chat handed such words
   * carries them into that repository the first time it is seen working there, and marks it from that moment.
   */
  see(sessionId: string, lane: Lane): void {
    const source = this.#source(sessionId);
    if (!source || !this.#local(lane.id)) return;
    const repo = this.lanes.repoOf(lane);
    if (source.repos[repo] !== undefined) {
      // Already carried here: while its requests wait, it stops whatever serves the project. (Its hooks include its
      // Stop: how far it is comes from its turns and tools, `#progress`.)
      if (this.#marked(lane)) this.#stop(lane);
      return;
    }
    this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ ...source, repos: { ...source.repos, [repo]: Date.now() } } satisfies Source));
    this.#markRepo(lane, source.people, sessionId, 'started');
  }

  /** A chat that names its session builds, captures or asks something in a project. */
  carry(sessionId: string, lane: Lane): void {
    if (sessionId) this.see(sessionId, lane);
  }

  /**
   * A chat runs a tool. Anything but a reading tool may have changed files, seen by git or not (an ignored file, a
   * submodule, another repository's folder): every repository it works in whose requests still wait is held as a whole
   * from now on, whichever chat ran it (a fork or a reopened chat has a new id), and so is every repository a chat that
   * was handed the words carried them into.
   */
  tool(sessionId: string, tool: string, where: Lane[] = [], phase?: 'before' | 'after'): void {
    if (readsOnly(tool) && !(tool.startsWith('mcp__') && where.some((lane) => definesAvecServer(lane.repoRoot)))) return;
    const repos = new Map<string, Lane>();
    for (const lane of where) { const local = this.#local(lane.id); if (local) repos.set(this.lanes.repoOf(local), local); }
    for (const repo of Object.keys(this.#source(sessionId)?.repos ?? {})) {
      const lane = this.#lanes().find((l) => this.lanes.repoOf(l) === repo);
      if (lane && !repos.has(repo)) repos.set(repo, lane);
    }
    const now = Date.now();
    for (const [repo, lane] of repos) {
      // A tool's before hook comes before it writes: until its after hook, it may still be writing.
      const open = this.#open.get(repo) ?? new Map<string, { n: number; at: number }>();
      // Its after hook too: it was writing until then, so a read that began meanwhile may hold half of it.
      if (phase === 'after') { const n = (open.get(sessionId)?.n ?? 1) - 1; if (n > 0) open.set(sessionId, { n, at: now }); else open.delete(sessionId); }
      else if (phase === 'before') open.set(sessionId, { n: (open.get(sessionId)?.n ?? 0) + 1, at: now });
      this.#touch(repo, this.#source(sessionId)?.repos[repo] !== undefined);
      this.#open.set(repo, open);
      this.#saveOpen();
      // The chat acts: words handed to it may be in what it writes from now on.
      this.#rewrote(sessionId, lane);
      this.#progress(sessionId, 'started', lane);
      this.#wrote(lane, tool);
      // The last such tool there ended: its card no longer says a chat is working.
      if (phase === 'after' && !open.size) this.#afterTools(lane);
    }
  }

  /**
   * A chat's turn ended (its Stop hook), whether or not it is one of this Mac's lanes: a tool it began and never
   * reported ending is over.
   */
  chatStopped(sessionId: string): void {
    this.#progress(sessionId, 'ended');
    for (const [repo, open] of this.#open) {
      if (!open.delete(sessionId)) continue;
      this.#saveOpen();
      const lane = this.#lanes().find((l) => this.lanes.repoOf(l) === repo);
      if (lane && !open.size) this.#afterTools(lane);
    }
  }
  /**
   * The last tool that may change files in a repository ended: an open card asks again, without "a chat is working",
   * and, when no turn runs there to make its version as it ends (a tool after a chat's stop), once the worktrees are
   * read (off the event loop) again for what the tool left, if that is newer than it names: a yes on a card that named that older version would find the files changed and ask again, with nothing
   * on the card to say why.
   */
  #afterTools(lane: Lane): void {
    const shown: RunWait | undefined = this.store.state.runs?.[this.#mark(lane).card ?? lane.id];
    const saidNoWhileWorking = !!shown?.working && runDeclined(shown);
    // An open card; or one said no to while a chat worked, which says so until it is asked again.
    if (!runOpen(shown) && !saidNoWhileWorking) return;
    this.ask(lane, true);
    this.#answer(lane, () => {
      const card = this.store.state.runs?.[this.#mark(lane).card ?? lane.id];
      // A turn still running there makes its version as it ends, with its chat named: left to it.
      const running = new Set(Object.values(this.store.state.running).map((t) => this.store.state.turns[t]?.laneId));
      if (!runOpen(card) || this.#repo(lane).some((l) => running.has(l.id))) return;
      this.#syncRepo(lane);
      if (!this.#current(card, this.#want(lane, true))) this.ask(lane, true);
    });
  }
  /**
   * A chat moves on with the words it was handed, in every repository they wait in: a turn or a tool of it ran
   * (`started`: from now on what it writes may hold them, so what serves the project stops and the card shows when
   * anything is held), or its turn ended (`ended`).
   */
  #progress(sessionId: string, to: 'started' | 'ended', _lane?: Lane): void {
    if (!sessionId) return;
    const seen = new Set<string>();
    for (const lane of this.#lanes()) {
      const repo = this.lanes.repoOf(lane);
      if (seen.has(repo)) continue;
      seen.add(repo);
      const mark = this.#mark(lane);
      const from = to === 'started' ? 'handed' : 'started';
      const moving = this.#asks(mark).filter((a) => a.session === sessionId && a.state === from);
      if (!moving.length) continue;
      for (const a of moving) a.state = to;
      this.#save(lane, mark);
      if (to === 'started') { this.#stopRepo(lane); this.ask(lane); }
    }
  }

  /** Tools that may change files, begun and not yet ended, per repository and chat: kept across a restart. */
  #open = new Map<string, Map<string, { n: number; at: number }>>();
  #saveOpen(): void {
    const kept = Object.fromEntries([...this.#open].filter(([, m]) => m.size).map(([repo, m]) => [repo, Object.fromEntries(m)]));
    this.store.setMeta('open-tools', JSON.stringify(kept));
  }
  /** Whether a tool that may change files may be writing in the lane's repository now (begun in the last ten minutes, not ended), or wrote after `seq`. */
  #writing(lane: Lane, seq: number): boolean {
    const repo = this.lanes.repoOf(lane);
    const recent = [...(this.#open.get(repo)?.values() ?? [])].some((o) => Date.now() - o.at < this.openToolMs);
    return this.#activity(repo).any > seq || recent;
  }

  /**
   * This Mac's sequence: every hand-over, card, write and yes gets the next number. It never goes back (a clock set
   * back, two in one millisecond) and stays near the clock, so it orders with times kept by an older Avec. Kept.
   */
  #seq(): number {
    const next = Math.max(Number(this.store.meta('runs-seq') ?? 0) + 1, Date.now());
    this.store.setMeta('runs-seq', String(next));
    return next;
  }

  /**
   * When something that may change files last happened in each repository, in the sequence: a tool of any chat
   * (`any`); a tool of a chat that carried someone's words there (`held`). Kept across a restart.
   */
  #activity(repo: string): { any: number; held: number } {
    return read<Record<string, { any: number; held: number }>>(this.store.meta('runs-activity'))?.[repo] ?? { any: 0, held: 0 };
  }
  #touch(repo: string, held: boolean): void {
    const all = read<Record<string, { any: number; held: number }>>(this.store.meta('runs-activity')) ?? {};
    const seq = this.#seq();
    all[repo] = { any: seq, held: held ? seq : all[repo]?.held ?? 0 };
    this.store.setMeta('runs-activity', JSON.stringify(all));
  }

  /**
   * A yes being carried out in a repository, kept until every build it let through has started (or it lapses):
   * `builds`, each worktree it named with the version it read (its next build starts only on exactly that); `nested`,
   * worktrees inside another that it did not name, as they were (the outer build compiles them too); `spent`, the
   * worktrees whose build started; `seq`, the card's sequence (a held chat's write after it puts the mark back);
   * `mark`, the mark as it was before the yes cleared it. Kept across a restart.
   */
  /**
   * Per repository, the chats whose requests a yes covered, with those requests: until the chat's next turn starts
   * (its owner's prompt, or new words with a hand-over of their own), what it writes there is held again in their
   * names. Kept across a restart; never lapses.
   */
  #coveredChats(repo: string): Record<string, Ask[]> {
    return read<Record<string, Ask[]>>(this.store.meta(`yes-chats:${repo}`)) ?? {};
  }
  #setCoveredChats(repo: string, chats: Record<string, Ask[]>): void {
    if (Object.keys(chats).length) this.store.setMeta(`yes-chats:${repo}`, JSON.stringify(chats));
    else if (this.store.meta(`yes-chats:${repo}`) !== undefined) this.store.deleteMeta(`yes-chats:${repo}`);
  }
  /** A chat a yes covered writes again before its next turn: its requests are back, beside any that came since. */
  #rewrote(sessionId: string, lane: Lane): void {
    const repo = this.lanes.repoOf(lane);
    const chats = this.#coveredChats(repo);
    const back = chats[sessionId];
    if (!back) return;
    delete chats[sessionId];
    this.#setCoveredChats(repo, chats);
    const mark = this.#mark(lane);
    const have = new Set(mark.asks.map((a) => a.id));
    mark.asks = [...mark.asks, ...back.filter((a) => !have.has(a.id))];
    mark.card ??= lane.id;
    this.#save(lane, mark);
  }
  /** A chat's next turn starts: what it writes from now on is judged by what it is handed then. */
  #newTurn(sessionId: string): void {
    for (const lane of this.#lanes()) {
      const repo = this.lanes.repoOf(lane);
      const chats = this.#coveredChats(repo);
      if (!chats[sessionId]) continue;
      delete chats[sessionId];
      this.#setCoveredChats(repo, chats);
    }
  }

  #pins(repo: string): Pins | undefined {
    return read<Pins>(this.store.meta(`yes-pins:${repo}`));
  }
  #setPins(repo: string, pins: Pins | undefined): void {
    if (pins) this.store.setMeta(`yes-pins:${repo}`, JSON.stringify(pins));
    else if (this.store.meta(`yes-pins:${repo}`) !== undefined) this.store.deleteMeta(`yes-pins:${repo}`);
  }

  /** The repository, if its requests wait, is held as a whole from now on: something may have changed files in it. */
  #wrote(lane: Lane, why: string): void {
    const mark = this.#mark(lane);
    if (!this.#asks(mark).length) return;
    // A yes given before this, waiting for a turn to end, no longer covers what is there: it asks again.
    const revoked = !!mark.yes;
    if (mark.wrote && !revoked) return;
    delete mark.yes;
    mark.wrote ??= { at: Date.now(), tool: why.slice(0, 120) };
    this.#save(lane, mark);
    this.#stopRepo(lane);
    this.ask(lane, revoked);
  }

  /** A yes waiting for a turn covers only what it was given for: a new version anywhere in the repository asks again. */
  #revokeYes(lane: Lane): void {
    const mark = this.#mark(lane);
    if (!mark.yes) return;
    delete mark.yes;
    this.#save(lane, mark);
    this.ask(lane, true);
  }

  /** This Mac's lanes in the same repository as `lane`, itself included. */
  #repo(lane: Lane): Lane[] {
    const repo = this.lanes.repoOf(lane);
    const all = this.#lanes().filter((other) => other.id === lane.id || this.lanes.repoOf(other) === repo);
    return all.some((l) => l.id === lane.id) ? all : [lane, ...all];
  }

  /** This Mac's own lanes. */
  #lanes(): Lane[] {
    return Object.values(this.store.state.lanes).filter((lane) => this.#local(lane.id)?.id === lane.id && !lane.retiredAt);
  }

  // What is held

  #newest(lane: Lane): Id | undefined {
    return this.store.state.laneVersions[lane.id]?.at(-1);
  }

  /**
   * Makes a version of every worktree of the repository as it is now. While its requests wait, one Avec cannot read
   * is noted with why (and so held); a read that works again takes the note away.
   */
  #syncRepo(lane: Lane): void {
    this.lanes.forgetRepos();
    const marked = this.#marked(lane);
    const unread: Record<Id, string> = {};
    for (const each of this.#repo(lane)) {
      if (marked && this.lanes.gitMoved(each)) { unread[each.id] = 'The project’s git folder changed.'; continue; }
      try {
        // While marked, a worktree is read even while a chat works there; the end of a held chat's own turn makes its
        // version instead (and holds everything until then).
        this.lanes.syncVersion(each, marked && !this.#heldTurnIn(each));
      } catch (error) {
        if (!marked) continue;
        const raw = error instanceof Error ? error.message : String(error);
        unread[each.id] = whyUnread(raw, each.repoRoot);
        console.error(`${new Date().toISOString()} ${each.title}: Avec could not read the working copy, so it stays held: ${raw.split('\n').find((l) => l.trim())?.trim().slice(0, 500) ?? 'git did not answer'}`);
      }
    }
    if (!marked) return;
    const mark = this.#mark(lane);
    if (JSON.stringify(mark.unread ?? {}) === JSON.stringify(unread)) return;
    if (Object.keys(unread).length) mark.unread = unread;
    else delete mark.unread;
    this.#save(lane, mark);
  }

  /** Whether a chat that carried requests into this lane's repository is running a turn in the lane now. */
  #heldTurnIn(lane: Lane): boolean {
    const repo = this.lanes.repoOf(lane);
    return this.#running().some((t) => t.laneId === lane.id && this.#source(t.sessionId)?.repos[repo] !== undefined);
  }

  /**
   * Whether the repository is held, and what its card says: every worktree with a version since the first waiting
   * request, or all of them when a chat ran a tool that may change files or a worktree could not be read.
   */
  #want(lane: Lane, always = false): Want | undefined {
    const mark = this.#mark(lane);
    // Only words a turn of their chat has had can be in the working copies: a hand-over no turn has run yet holds no
    // build (it stops what serves the project, and is held once its chat acts, `#progress`). The card names, and a yes
    // covers, only the ones whose words may be in what it shows.
    // A write after one was handed that no turn of its chat is known to have made (another chat's tool, which may be
    // its chat reopened with a new id; a change git shows that no handed chat made; a working copy Avec could not read)
    // may hold it too: it is listed, and stays after a yes until its own turn has run and ended (`#clear`).
    const waiting = this.#asks(mark);
    const repo = this.#repo(lane);
    const state = this.store.state;
    const tools = mark.wrote ? this.#activity(this.lanes.repoOf(lane)).any : 0;
    const unreadAny = Object.keys(mark.unread ?? {}).length > 0;
    const strange = (at: number) => repo.some((l) => (state.laneVersions[l.id] ?? []).some((id) => {
      const v = own(state.versions, id);
      return v && v.createdAt >= at && (v.sessionId === undefined || !this.#source(v.sessionId));
    }));
    const asks = waiting.filter((a) => inFiles(a) || unreadAny || tools > a.id! || strange(a.at));
    if (!asks.length) return undefined;
    const since = asks[0]!.at;
    const unread = Object.entries(mark.unread ?? {}).find(([id]) => repo.some((l) => l.id === id));
    const all = !!mark.wrote || !!unread;
    const changed = repo.filter((l) => {
      const newest = own(state.versions, this.#newest(l) ?? '');
      return newest && (all || newest.createdAt >= since);
    });
    if (!changed.length && !always) return undefined;
    // The owner's own edits: a version since then made by a chat nobody handed such words.
    const mine = repo.some((l) => (state.laneVersions[l.id] ?? []).some((id) => {
      const v = own(state.versions, id);
      return v && v.createdAt >= since && v.sessionId !== undefined && !this.#source(v.sessionId);
    }));
    const card = repo.find((l) => l.id === mark.card) ?? changed[0] ?? lane;
    const versions: Record<Id, Id> = {};
    for (const l of [card, ...changed]) { const v = this.#newest(l); if (v) versions[l.id] = v; }
    const why = unread ? `${repo.find((l) => l.id === unread[0])?.title ?? 'a worktree'}: ${unread[1]}` : undefined;
    // A chat is working: a tool that may change files is open there, or a turn of a chat that carried the requests here
    // runs (and has been heard from lately), which may start another.
    const working = [...(this.#open.get(this.lanes.repoOf(lane))?.values() ?? [])].some((o) => Date.now() - o.at < this.openToolMs)
      || this.#running().some((turn) => this.#source(turn.sessionId)?.repos[this.lanes.repoOf(lane)] !== undefined && Date.now() - this.lanes.lastSign(turn.sessionId) <= this.quietMs);
    return { card, versions, people: unique(asks.map((a) => a.who)), since, ids: asks.map((a) => a.id!), mine, ...(why ? { unread: why } : {}), ...(working ? { working: true as const } : {}) };
  }

  /** The versions a card or a yes names: their files are kept (lanes.ts `tidyRepos`). */
  keptVersions(): Set<Id> {
    const ids = new Set<Id>();
    for (const card of Object.values(this.store.state.runs ?? {})) {
      ids.add(card.versionId);
      for (const also of card.also ?? []) ids.add(also.versionId);
    }
    for (const lane of this.#lanes()) for (const id of Object.values(this.#mark(lane).yes?.versions ?? {})) ids.add(id);
    return ids;
  }

  /** Everyone whose request is in the project's newest change; empty when it is not held. */
  heldFor(lane: Lane): Who[] {
    return this.#want(lane)?.people ?? [];
  }

  /** This Mac's own running turns. Turn ops for its lanes come only from itself (devices.ts leaves out the room's). */
  #running(): { sessionId: string; turnId: Id; laneId: Id; agent: 'claude' | 'codex' }[] {
    const state = this.store.state;
    return Object.entries(state.running).flatMap(([sessionId, turnId]) => {
      const turn = state.turns[turnId];
      return turn && turn.endedAt === undefined && this.#local(turn.laneId)?.id === turn.laneId ? [{ sessionId, turnId, laneId: turn.laneId, agent: turn.agent === 'codex' || sessionId.startsWith('codex:') ? 'codex' as const : 'claude' as const }] : [];
    });
  }

  /**
   * A turn of a chat that carried requests into this repository, running now. One quiet for longer than `quietMs` is
   * taken as ended (its end is logged, so its change becomes a version and its card shows).
   */
  #working(lane: Lane): { people: Who[]; agent: 'claude' | 'codex'; turnId?: Id } | undefined {
    const repo = this.lanes.repoOf(lane);
    let found: { people: Who[]; agent: 'claude' | 'codex'; turnId?: Id } | undefined;
    // A hand-over its chat has not started on: handed lately and not yet run (a woken turn waiting its turn, a chat
    // handed it as it stopped). Nothing is said yes to until it has run and ended; one left as long as a turn may be
    // quiet is not waited for: it holds nothing until its chat acts (`#progress`). One that ran is working while its
    // chat's turn runs (below) or a tool of it is open.
    const open = new Set([...this.#open.values()].flatMap((m) => [...m.keys()]));
    for (const a of this.#asks(this.#mark(lane))) {
      if (!a.session) continue;
      const working = a.state === 'handed' ? Date.now() - Math.max(this.lanes.lastSign(a.session), a.at) <= this.quietMs : a.state === 'started' && open.has(a.session);
      if (!working) continue;
      found = { people: unique([...(found?.people ?? []), a.who]), agent: found?.agent ?? (a.session.startsWith('codex:') ? 'codex' : 'claude') };
    }
    for (const turn of this.#running()) {
      const source = this.#source(turn.sessionId);
      if (!source || source.repos[repo] === undefined) continue;
      if (Date.now() - this.lanes.lastSign(turn.sessionId) > this.quietMs) {
        this.lanes.endStaleTurns(this.quietMs, Date.now(), (s) => s === turn.sessionId);
        continue;
      }
      found = { people: unique([...(found?.people ?? []), ...source.people]), agent: found?.agent ?? turn.agent, turnId: found?.turnId ?? turn.turnId };
    }
    return found;
  }

  // The gate

  /**
   * Whether the lane's code may run now: build, capture, show it live, or (with `serve`) start its preview, which
   * reloads every later edit. Undefined when it may; else why not, with the card made sure of and what runs there
   * stopped. Every path that runs project code asks this, and asks again just before the process starts.
   */
  /** The same, with a marked repository's working copies read off the event loop first: what every route asks. */
  async mayRunNow(lane: Lane, serve = false, starting = false): Promise<Wait | undefined> {
    await this.prepare(lane);
    return this.mayRun(lane, serve, starting);
  }

  /** Reads a marked repository's worktrees off the event loop, for the decision that follows (lanes.ts `prepare`). */
  async prepare(lane: Lane): Promise<void> {
    if (this.#marked(lane)) await this.lanes.prepare(this.#repo(lane));
  }

  /** `starting`: asked just before the process starts, so a yes's pinned version is spent once it passes. */
  mayRun(lane: Lane, serve = false, starting = false): Wait | undefined {
    // A yes cleared the repository, but a chat that carried someone's words wrote there before the build started:
    // the mark is back, as written, and asks again.
    const repo = this.lanes.repoOf(lane);
    const pins = this.#pins(repo);
    // Kept ten minutes at most, unless a held chat wrote there since the card: then it is never let lapse into a build.
    if (pins && Date.now() - pins.at > this.clearedByYesMs && this.#activity(repo).held <= pins.seq) this.#setPins(repo, undefined);
    else if (pins) {
      // What a yes builds is what it read, to the byte: the build's own snapshot now must be that version, and so must
      // every other worktree the yes named, and every worktree inside this one's folder, which its build compiles too.
      const spent = new Set(pins.spent);
      const read = spent.has(lane.id) ? undefined : pins.builds[lane.id];
      const inside = (l: Lane) => l.id !== lane.id && l.repoRoot.startsWith(`${lane.repoRoot.replace(/\/+$/, '')}/`);
      let moved = false;
      for (const each of this.#repo(lane)) {
        const pinned = inside(each) ? pins.builds[each.id] ?? pins.nested[each.id] : spent.has(each.id) ? undefined : pins.builds[each.id];
        if (pinned === undefined) continue;
        try { this.lanes.syncVersion(each); } catch { moved = true; }
        moved ||= this.#newest(each) !== pinned;
        if (moved) break;
      }
      if (moved || this.#activity(repo).held > pins.seq) {
        // The yes no longer covers what would run: its requests wait again, beside any that came since, and ask again.
        this.#setPins(repo, undefined);
        const now = this.#mark(lane);
        const { yes: _, shown: __, ...before } = pins.mark;
        const ids = new Set(now.asks.map((a) => a.id));
        this.#save(lane, { ...before, asks: [...before.asks.filter((a) => !ids.has(a.id)), ...now.asks], again: true, lanes: { ...before.lanes, ...now.lanes }, wrote: { at: Date.now(), tool: moved ? 'a change after the yes was read' : 'a write before the build started' } });
      } else if (read !== undefined && starting) {
        spent.add(lane.id);
        // Every build the yes let through has started: what comes next is judged as any change is.
        const done = Object.keys(pins.builds).every((id) => spent.has(id));
        this.#setPins(repo, done ? undefined : { ...pins, spent: [...spent] });
      }
    }
    if (this.lanes.newCheckout(lane.id, true) !== undefined) {
      this.ask(lane);
      return { kind: 'first', people: this.heldFor(lane) };
    }
    // The working copies as they are now are what would run: an edit not yet a version becomes one first, in every
    // worktree of a marked repository. One that cannot be read is held.
    if (this.#marked(lane)) this.#syncRepo(lane);
    else try { this.lanes.syncVersion(lane); } catch { /* Nothing waits here: judged on the newest version known. */ }
    const working = this.#working(lane);
    if (working) {
      this.#stopRepo(lane);
      this.ask(lane, serve);
      return { kind: 'working', people: working.people, agent: working.agent };
    }
    const want = this.#want(lane, serve);
    if (!want) return undefined;
    this.#stopRepo(lane);
    this.ask(lane, true);
    return { kind: 'held', people: want.people, answer: this.#mark(lane).no ? 'no' : 'waiting' };
  }

  /** Stops what runs the lane's code for the mark, remembering to start its preview again with what an answer lets through. */
  #stop(lane: Lane): void {
    if (this.#options.stopPreview(lane) && !this.#mark(lane).lanes[lane.id]?.preview) this.#change(lane, (m) => { (m.lanes[lane.id] ??= {}).preview = true; });
  }

  #stopRepo(lane: Lane): void {
    for (const each of this.#repo(lane)) this.#stop(each);
  }

  /**
   * The repository's one card, when it needs one and the canvas does not show it yet: when it is held, or (`always`)
   * whenever requests wait, as when a preview is refused or a held turn ended. A new worktree's first build is asked
   * on its own card, or on the repository's when that is on it.
   */
  ask(lane: Lane, always = false): void {
    // An answer on the repository's card is being decided (`#answer`): the card stays as the owner answered it.
    if (this.#pending.has(this.lanes.repoOf(lane))) return;
    const state = this.store.state;
    const want = this.#want(lane, always);
    if (!want) {
      this.#askFirst(lane);
      return;
    }
    const mark = this.#mark(lane);
    if (mark.card !== want.card.id) this.#change(lane, (m) => { m.card = want.card.id; });
    // Every other worktree: its first build on a card of its own, or no card (the repository's is elsewhere).
    for (const other of this.#repo(lane)) {
      if (other.id === want.card.id) continue;
      const card = state.runs?.[other.id];
      if (this.lanes.newCheckout(other.id) !== undefined) this.#askFirst(other);
      else if (card && card.by.id !== NEW_CHECKOUT_BY && (runOpen(card) || runDeclined(card))) this.store.append(system, { type: 'run.closed', laneId: other.id });
    }
    const at = want.card;
    const newest = want.versions[at.id];
    if (!newest) return;
    const also = Object.entries(want.versions).filter(([id]) => id !== at.id).map(([laneId, versionId]) => ({ laneId, versionId }));
    const first = this.lanes.newCheckout(at.id) !== undefined;
    const card = state.runs?.[at.id];
    const same = card && card.versionId === newest && sameAlso(card.also, also);
    // Said yes to these very versions, waiting for a turn to end: the card says so as it is.
    if (same && card.allowedAt !== undefined && mark.yes && sameVersions(mark.yes.versions, want.versions)) return;
    const no = mark.no;
    // One card for one change: while a chat still works on it, the card is asked once, not again as each version
    // lands. It is asked again, in the same place, once the chat stops, and only then can it be said yes to, so no yes
    // is ever given to a version the chat is still changing.
    // A no given meanwhile stays the same card too: said no to, it is not asked again per version either.
    if (card && card.working && want.working && (no ? runDeclined(card) : runOpen(card)) && card.by.id !== NEW_CHECKOUT_BY && names(card, want.people) && !!card.mine === want.mine
      && !!card.firstBuild === first && card.unread === want.unread && sameLanes(card.also, also)) return;
    // Asked again after a yes: the yes no longer covers what would be built. Kept on the card until it is answered.
    const repo = this.lanes.repoOf(lane);
    const again = (!!card && card.by.id !== NEW_CHECKOUT_BY && card.allowedAt !== undefined && !card.back) || !!mark.again || (!!card?.again && runOpen(card) && !no);
    if (mark.again) this.#change(lane, (m) => { delete m.again; });
    void repo;
    const shows = same && mark.shown?.at === card.at && sameIds(mark.shown.ids, want.ids) && card.by.id !== NEW_CHECKOUT_BY && names(card, want.people) && !!card.mine === want.mine && !!card.firstBuild === first && card.since === want.since && card.unread === want.unread && !!card.working === !!want.working && !!card.again === again && (no ? runDeclined(card) : runOpen(card));
    if (shows) return;
    // What this card lists, and where in this Mac's sequence it was decided: a yes to it covers exactly that.
    const seq = this.#seq();
    const shown = this.store.append(system, {
      type: 'run.waiting', laneId: at.id, versionId: newest, ...named(want.people), since: want.since,
      ...(first ? { firstBuild: true as const } : {}), ...(want.mine ? { mine: true as const } : {}), ...(no ? { declined: no.by } : {}),
      ...(also.length ? { also } : {}), ...(want.unread ? { unread: want.unread } : {}), ...(want.working ? { working: true as const } : {}), ...(again ? { again: true as const } : {}), closes: true,
    });
    this.#change(lane, (m) => { m.shown = { at: shown.at, seq, ids: want.ids }; });
  }

  /** A new worktree's first build, on a card of its own, when nothing else is asked there. */
  #askFirst(lane: Lane): void {
    const newest = this.#newest(lane);
    if (!newest || this.lanes.newCheckout(lane.id) === undefined) return;
    const card = this.store.state.runs?.[lane.id];
    if (runOpen(card) && card.versionId === newest && card.by.id === NEW_CHECKOUT_BY) return;
    if (runOpen(card) && card.firstBuild && card.by.id !== NEW_CHECKOUT_BY && this.#want(lane, true)) return;
    this.store.append(system, { type: 'run.waiting', laneId: lane.id, versionId: newest, by: { id: NEW_CHECKOUT_BY, name: lane.title } });
  }

  /** A new worktree's first build was asked for: the card for it, with any held change on the same card. */
  askCheckout(lane: Lane): void {
    this.ask(lane);
  }

  // Takes

  /**
   * Whether a take's build waits: the takes were asked for by someone below level 3, or the gate stops its project.
   * Then the card names them all and `build` runs on the owner's yes.
   */
  holdTake(lane: Lane, take: Take, build: () => Promise<unknown>): boolean {
    const state = this.store.state;
    const it = state.iterations[state.takeOf[take.id] ?? ''];
    const wait = this.mayRun(lane);
    const people: Who[] = [];
    if (it?.author.kind === 'person' && this.restricted(lane, it.author.id)) people.push({ id: it.author.id, name: it.author.name });
    people.push(...(wait?.people ?? []));
    const versionId = take.versionId ?? it?.takes.find((t) => t.id === take.id)?.versionId;
    if ((!people.length && !wait) || !versionId) return false;
    this.#takes.set(take.id, { build });
    this.store.append(system, { type: 'run.waiting', laneId: take.id, versionId, ...named(people.length ? unique(people) : [{ id: NEW_CHECKOUT_BY, name: lane.title }]), ...(wait?.kind === 'first' ? { firstBuild: true as const } : {}) });
    return true;
  }

  /** Whether this Mac's owner said yes to the take's own card. */
  takeAllowed(lane: Lane, takeId: Id): boolean {
    const card = this.store.state.runs?.[takeId];
    return card?.allowedAt !== undefined && ownsLane(lane, card.allowedBy ?? '', this.lanes.here);
  }

  /** A take whose card the owner said yes to builds once its project's first build is allowed and no held turn runs there. */
  #runTake(lane: Lane, takeId: Id): void {
    const take = this.#takes.get(takeId);
    if (!take) return void console.log(`${new Date().toISOString()} a take’s build was allowed, but this Mac restarted since: its stills stay as they are`);
    const wait = this.mayRun(lane);
    if (wait?.kind === 'first' || wait?.kind === 'working') {
      take.queued = true;
      const turn = this.#working(lane);
      const card = this.store.state.runs?.[takeId];
      if (turn?.turnId && card && card.queuedTurn !== turn.turnId) this.store.append(system, { type: 'run.queued', laneId: takeId, versionId: card.versionId, turnId: turn.turnId });
      return;
    }
    this.#takes.delete(takeId);
    void take.build().catch((error) => console.error(`${new Date().toISOString()} a take’s build failed: ${error instanceof Error ? error.message : error}`));
  }

  /**
   * Someone picks a take: its change comes into the project as a version of its own. Asked for or picked by someone
   * below level 3, the project is marked in their name first, unless the owner said yes to that take's card.
   */
  picking(lane: Lane, person: Id, takeId: Id): void {
    const state = this.store.state;
    const card = state.runs?.[takeId];
    if (card?.allowedAt !== undefined && ownsLane(lane, card.allowedBy ?? '', this.lanes.here)) return;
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
        // A turn starts: whatever its chat was handed may be in what it writes from now on. A yes being carried out is
        // not touched: what it builds stays pinned until its builds start, whoever's turn begins meanwhile.
        if (lane) this.#newTurn(op.sessionId);
        if (lane) this.#progress(op.sessionId, 'started');
        if (lane) this.see(op.sessionId, lane);
        return;
      }
      case 'version.created': {
        const lane = this.#local(op.version.laneId);
        if (!lane || lane.id !== op.version.laneId) return;
        // (A version is what git shows of the files: a yes checks the versions it read, so it needs no activity mark.)
        // A version a chat made holds whatever that chat had been handed.
        if (op.version.sessionId) this.#progress(op.version.sessionId, 'started');
        if (op.version.sessionId) this.see(op.version.sessionId, lane);
        const yes = this.#mark(lane).yes;
        if (yes && !Object.values(yes.versions).includes(op.version.id)) this.#revokeYes(lane);
        if (this.#want(lane)) { this.#stopRepo(lane); this.ask(lane); }
        return;
      }
      case 'turn.ended': {
        if (this.#local(op.laneId)) this.#progress(op.sessionId, 'ended');
        // A tool with no after hook (it failed) is over once its turn is.
        let ended = false;
        for (const open of this.#open.values()) ended = open.delete(op.sessionId) || ended;
        if (ended) this.#saveOpen();
        const lane = this.#local(op.laneId);
        if (!lane) return;
        this.#syncWatch(); // A `watching` file removed during the turn makes it unseen.
        const source = this.#source(op.sessionId);
        // A turn Avec cannot vouch only read (it did not see every tool call before it ran, or the chat's harness does
        // not say) counts as having written, in its project and wherever its chat carried someone's words.
        const unseen = this.lanes.unproven(op.sessionId);
        if (unseen) {
          const repos = new Map<string, Lane>([[this.lanes.repoOf(lane), lane]]);
          for (const repo of Object.keys(source?.repos ?? {})) { const at = this.#lanes().find((l) => this.lanes.repoOf(l) === repo); if (at && !repos.has(repo)) repos.set(repo, at); }
          for (const at of repos.values()) this.#wrote(at, unseen);
        }
        if ((source || unseen) && this.#marked(lane)) {
          // What it left in the working copies is a version now, and the card shows if anything is held. A chat that
          // only read and answered leaves nothing to answer.
          this.#syncRepo(lane);
          this.ask(lane);
        }
        // A yes that waited for a turn builds now, if nothing else holds it; so does a take's.
        const seen = new Set<string>();
        for (const other of this.#lanes()) {
          const repo = this.lanes.repoOf(other);
          if (seen.has(repo)) continue;
          seen.add(repo);
          if (this.#mark(other).yes) this.#tryRun(other);
        }
        for (const [takeId, take] of this.#takes) {
          const of = this.#local(takeId);
          if (take.queued && of) this.#runTake(of, takeId);
        }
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

  /** Whether the card shows exactly what the repository's card should say now: else a newer card is asked. */
  #current(card: RunWait, want: Want | undefined): want is Want {
    return !!want && want.card.id === card.laneId && want.versions[card.laneId] === card.versionId && sameAlso(card.also, Object.entries(want.versions).filter(([id]) => id !== card.laneId).map(([laneId, versionId]) => ({ laneId, versionId }))) && !want.unread;
  }

  /**
   * An answer on a card is decided once a marked repository's worktrees are read off the event loop: reading them
   * here would block the daemon for seconds. Answers are decided in the order they came; the card they name is
   * checked as they are decided, so an answer to a card replaced in the meantime is refused, as it would be anyway.
   */
  #answer(lane: Lane, decide: () => void): void {
    const marked = this.#marked(lane);
    if (!marked && !this.#answering) return decide();
    const repo = this.lanes.repoOf(lane);
    this.#pending.add(repo);
    const prepared = marked ? this.prepare(lane).catch(() => undefined) : Promise.resolve();
    const next = (this.#answering ?? Promise.resolve()).then(() => prepared).then(() => {
      this.#pending.delete(repo);
      if (!this.#closed) decide();
    }).catch((error) => console.error(`${new Date().toISOString()} an answer on a card failed: ${error instanceof Error ? error.message : error}`)).finally(() => this.#pending.delete(repo));
    const tail = next.finally(() => { if (this.#answering === tail) this.#answering = undefined; });
    this.#answering = tail;
  }
  #answering: Promise<void> | undefined;
  /** Repositories with an answer being decided: their card is not replaced meanwhile. */
  #pending = new Set<string>();
  /** Resolves once every answer given so far is decided. */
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
    if (laneId !== lane.id) return this.#answer(lane, () => this.#runTake(lane, laneId));
    // A first build's own card: it runs, unless its repository is held, whose card then shows.
    if (card.by.id === NEW_CHECKOUT_BY) return this.#marked(lane) ? this.ask(lane, true) : this.#run(lane);
    // The rest reads every worktree: decided once they are read off the event loop, on the card as it is then.
    this.#answer(lane, () => {
      const now = this.store.state.runs?.[laneId];
      if (!now || now.versionId !== versionId || now.allowedAt !== entry.at || now.allowedBy !== by) return;
      // A yes answers the card this Mac showed, as it showed it: compared by this Mac's own sequence, never by the
      // time the yes carries (a room's clock, or this one set back). A tool may be writing as it is read, or wrote
      // after that card: what the card showed is not what is there. A card for what is there now.
      const shown = this.#mark(lane).shown;
      if (this.#marked(lane) && (!shown || shown.at !== now.at || this.#writing(lane, shown.seq))) { this.#syncRepo(lane); return this.ask(lane, true); }
      this.#decideYes(entry as LogEntry & { actor: { kind: 'person'; name: string } }, lane, now, by, back);
    });
  }

  #decideYes(entry: LogEntry & { actor: { kind: 'person'; name: string } }, lane: Lane, card: RunWait, by: Id, back: boolean): void {
    // Back to normal: the owner fixed or reverted it by hand. What is there now is theirs: the mark is cleared.
    if (back) {
      this.#syncRepo(lane);
      const all = this.#repo(lane);
      // What the card listed is answered; a request that came after it (or one no turn has had yet) still waits.
      this.#clear(lane, this.#mark(lane).shown?.at === card.at ? this.#mark(lane).shown!.ids : []);
      this.#taken(lane);
      for (const each of all) this.#run(each);
      return;
    }
    // A yes builds exactly what its card named: every worktree is made a version first, and one that changed since
    // (or one Avec cannot read) asks again instead.
    this.#syncRepo(lane);
    const want = this.#want(lane, true);
    if (!want) {
      this.#taken(lane);
      return this.#run(lane);
    }
    // The card lists exactly the requests whose words may be in what it shows, by number: one that came after it was
    // asked (while this answer was decided, or a woken turn's) is not covered by it, and a newer card asks.
    const shown = this.#mark(lane).shown;
    if (!shown || shown.at !== card.at || !sameIds(shown.ids, want.ids) || !this.#current(card, want) || !names(card, want.people) || card.since !== want.since) return this.ask(lane, true);
    if (this.#mark(lane).no) this.#tell(lane, `${entry.actor.name} said yes after all, so this change is being built.`, 'done');
    this.#change(lane, (m) => { m.yes = { versions: want.versions, by, at: entry.at, ids: shown.ids, seq: shown.seq }; delete m.no; });
    this.#tryRun(lane);
  }

  /** The owner's no: nothing is built and the repository stays marked; whoever asked is told. */
  #no(entry: LogEntry, laneId: Id, versionId: Id): void {
    const lane = this.#local(laneId);
    const card = this.store.state.runs?.[laneId];
    if (!lane || lane.id !== laneId || entry.actor.kind !== 'person' || !ownsLane(lane, entry.actor.id, this.lanes.here)) return;
    const by = entry.actor.id;
    if (!card || card.versionId !== versionId || card.declinedAt !== entry.at || card.declinedBy !== by) return;
    if (!this.#marked(lane)) return;
    this.#syncRepo(lane);
    this.#change(lane, (m) => { m.no = { by, at: entry.at }; delete m.yes; });
    this.#stopRepo(lane);
    // A worktree that changed since the card was asked: the no stands on the newer card.
    if (!this.#current(card, this.#want(lane, true))) this.ask(lane, true);
    this.#tell(lane, `${entry.actor.name} said no to building this change, so it stays unbuilt.`, 'not_done');
  }

  /** Builds what a yes let through once no held turn runs: exactly those versions, or a newer card asks. */
  #tryRun(lane: Lane): void {
    const yes = this.#mark(lane).yes;
    if (!yes) return;
    // Kept by an older Avec, it does not say what it covers: it covers nothing, and the card asks again.
    if (!yes.ids || yes.seq === undefined) {
      this.#change(lane, (m) => { delete m.yes; });
      return this.ask(lane, true);
    }
    const working = this.#working(lane);
    const at = this.#repo(lane).find((l) => this.store.state.runs?.[l.id]?.allowedAt !== undefined && yes.versions[l.id] === this.store.state.runs?.[l.id]?.versionId);
    if (working) {
      // The card says so while that very turn runs: "Building when Claude finishes".
      const card = at && this.store.state.runs?.[at.id];
      if (at && card && working.turnId && card.queuedTurn !== working.turnId) this.store.append(system, { type: 'run.queued', laneId: at.id, versionId: card.versionId, turnId: working.turnId });
      return;
    }
    this.#syncRepo(lane);
    const want = this.#want(lane, true);
    // Exactly what the card listed, and nothing written after it: requests that may be in the working copies now and
    // were not listed, or a write after the card (one git does not show included), ask again.
    const repo = this.lanes.repoOf(lane);
    if (!want || want.unread || !sameVersions(yes.versions, want.versions) || !sameIds(yes.ids, want.ids) || this.#activity(repo).any > yes.seq) {
      this.#change(lane, (m) => { delete m.yes; });
      return this.ask(lane, true);
    }
    const run = this.#repo(lane).filter((l) => yes.versions[l.id] !== undefined || this.#mark(lane).lanes[l.id]?.preview);
    // A worktree inside another, not named: pinned as it is now (just read above), for the outer one's build.
    const all = this.#repo(lane);
    const nested: Record<Id, Id> = {};
    for (const each of all) {
      if (yes.versions[each.id] !== undefined || !all.some((o) => o.id !== each.id && each.repoRoot.startsWith(`${o.repoRoot.replace(/\/+$/, '')}/`))) continue;
      const now = this.#newest(each);
      if (now !== undefined) nested[each.id] = now;
    }
    this.#setPins(repo, { seq: yes.seq, at: Date.now(), mark: this.#mark(lane), builds: { ...yes.versions }, nested, spent: [] });
    // The chats whose requests the yes covered still hold the words: one that writes again before its next turn puts
    // its requests back (`#rewrote`).
    const covered = new Set(yes.ids);
    const chats = this.#coveredChats(repo);
    for (const a of this.#asks(this.#mark(lane))) if (a.session && covered.has(a.id!) && a.state !== 'handed') (chats[a.session] ??= []).push({ ...a, state: 'started' });
    this.#setCoveredChats(repo, chats);
    this.#clear(lane, yes.ids);
    this.#taken(lane);
    for (const each of run) this.#run(each);
  }

  /**
   * The owner's Try again on a card Avec could not read: the worktrees are read again (off the event loop) and the card
   * asked for what is there now. Never a yes: nothing builds from it.
   */
  recheck(lane: Lane): void {
    this.#answer(lane, () => { this.#syncRepo(lane); this.ask(lane, true); });
  }

  /**
   * The requests a card listed are answered (`'all'`: every one, as when an older Avec's owner said yes): they go,
   * keeping which previews to start again. Every other request stays, by its number, so the repository stays held
   * for it; never by time.
   */
  #clear(lane: Lane, ids: readonly number[] | 'all'): void {
    const mark = this.#mark(lane);
    const answered = ids === 'all' ? undefined : new Set(ids);
    // A request no turn has run yet is not answered by a yes on a card that named it (a write by another chat put it
    // there): its own turn may come later, and what that writes is held again.
    const left = this.#asks(mark).filter((a) => a.state === 'handed' || (answered !== undefined && !answered.has(a.id!)));
    this.#save(lane, { asks: left, lanes: Object.fromEntries(Object.entries(mark.lanes).flatMap(([id, h]) => (h.preview ? [[id, { preview: true as const }]] : []))) });
  }

  /**
   * The repository's answered card goes once its answer is carried out: the page tells a yes this Mac took from one
   * it never took (an older Avec there cannot read the answer), which stays on the card.
   */
  #taken(lane: Lane): void {
    for (const each of this.#repo(lane)) {
      const card = this.store.state.runs?.[each.id];
      if (card && card.by.id !== NEW_CHECKOUT_BY && card.allowedAt !== undefined) this.store.append(system, { type: 'run.closed', laneId: each.id });
    }
  }

  /** Runs the lane as after any turn, starting its preview again if the mark stopped it. */
  #run(lane: Lane): void {
    const preview = this.#mark(lane).lanes[lane.id]?.preview === true;
    // Refused (a request still waits): its preview starts again with the answer that lets it run, so it stays noted.
    if (this.mayRun(lane, preview)) return;
    if (preview) this.#change(lane, (m) => { delete m.lanes[lane.id]; });
    this.#options.run(lane, preview);
  }

  /** One line from the agent in every thread on this repository whose words wait. */
  #tell(lane: Lane, text: string, status: 'done' | 'not_done'): void {
    const asks = this.#asks(this.#mark(lane));
    const ids = new Set(asks.map((a) => a.who.id));
    const since = (asks[0]?.at ?? Date.now()) - 60_000;
    const repo = new Set(this.#repo(lane).map((l) => l.id));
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

  /** This Mac's own lane (or a take of one), when `laneId` is one. */
  #local(laneId: Id | undefined): Lane | undefined {
    const state = this.store.state;
    const lane = own(state.lanes, laneId ?? '') ?? own(state.lanes, laneOfTake(state, laneId ?? '') ?? '');
    return lane && (lane.host === undefined || lane.host === this.lanes.here.host) ? lane : undefined;
  }
}

/** Whether a hand-over's words may be in the working copies: a turn of its chat has had them, or no chat is known. */
const inFiles = (a: Ask): boolean => a.state !== 'handed';

function sameIds(a: readonly number[] | undefined, b: readonly number[]): boolean {
  const x = new Set(a ?? []);
  return x.size === new Set(b).size && b.every((id) => x.has(id));
}

function sameVersions(a: Record<Id, Id>, b: Record<Id, Id>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

function sameAlso(a: readonly { laneId: Id; versionId: Id }[] | undefined, b: readonly { laneId: Id; versionId: Id }[]): boolean {
  return sameVersions(Object.fromEntries((a ?? []).map((x) => [x.laneId, x.versionId])), Object.fromEntries(b.map((x) => [x.laneId, x.versionId])));
}

function read<T>(text: string | undefined): T | undefined {
  try {
    return (JSON.parse(text ?? 'null') as T | null) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The same worktrees, whatever versions they are at. */
function sameLanes(a: readonly { laneId: Id }[] | undefined, b: readonly { laneId: Id }[]): boolean {
  const x = new Set((a ?? []).map((e) => e.laneId));
  return x.size === b.length && b.every((e) => x.has(e.laneId));
}
