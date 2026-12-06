// Running a change asked for by someone who may not start processes on this Mac.
//
// Level 2 lets someone prompt this Mac's agent; level 3 lets them start processes here. A change the agent made for
// someone below level 3 runs as soon as anything builds or serves it: a web dev server reloads it, a Swift macro or
// build plugin in the app's own code runs at build time, the built app runs in the simulator. So running it counts as
// starting a process. While a lane holds such a change (from a woken turn, or any turn that was handed their words),
// its web preview is stopped and nothing builds it: not the build and stills after a turn, not a take's build, not
// the agent's own `build_app`. The log says the build waits (`run.waiting`); the Mac's owner, or someone at level 3
// here, says yes (`run.allowed`), checked on this Mac, and it builds, takes its stills and restarts the preview as usual.
import { judgedAs, laneOfTake, levelOn, ownsLane, runDeclined, runOpen, type Actor, type Comment, type Id, type Lane, type LogEntry, type Take, type Version } from '@avec/protocol';
import { git, snapshot } from './git.ts';
import { newId } from './ids.ts';
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';

const system = { kind: 'system' } as const;

export type Who = { id: Id; name: string };

/** Who a new worktree's first build waits for, in its `run.waiting`: no person, the checkout itself. */
export const NEW_CHECKOUT_BY = 'new-checkout';

/** Everyone whose request is in a held change, the first first. */
export const heldPeople = (hold: { by: Who; also?: Who[] }): Who[] => [hold.by, ...(hold.also ?? [])];
/** Their names, as said in a sentence: "Anna", "Anna and Bo", "Anna, Bo and Cy". */
export function heldNames(hold: { by: Who; also?: Who[] }): string {
  const names = heldPeople(hold).map((p) => p.name);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
/** A card's fields for those people. */
const named = (people: Who[]) => ({ by: people[0]!, ...(people.length > 1 ? { others: people.slice(1) } : {}) });
const unique = (people: Who[]): Who[] => people.filter((p, i) => people.findIndex((q) => q.id === p.id) === i);

interface Hold {
  by: Who;
  /** Everyone else whose request is in the held change. */
  also?: Who[];
  /** The web preview was running when the hold began: it is started again on a yes. */
  preview: boolean;
  /**
   * The sessions handed those words. A turn of one that ends with no change leaves nothing to say yes to: the hold
   * ends with it. Absent on holds from before this was kept: those end only with a yes.
   */
  sessions?: string[];
  /** The working copy's git tree when the hold began: it lets go only while the checkout is still exactly that. */
  tree?: string;
  /** When the hold began. */
  since?: number;
  /**
   * Where the checkout's commit and stash stood when the hold began. A stash or a switch to another branch can take
   * the held change out of sight and bring it back later: the hold follows the checkout, not the tree alone.
   */
  head?: string;
  stash?: string;
  /** Carried here by this session from where it was handed the words: whose threads hear a no. */
  carried?: string;
}

export interface RunsOptions {
  /** Stops the lane's web preview. Says whether it was running. */
  stopPreview(lane: Lane): boolean;
  /** Builds the lane and takes its stills as after any turn, and starts its web preview again if `preview`. */
  run(lane: Lane, preview: boolean): void;
}

export class Runs {
  readonly store: Store;
  readonly lanes: Lanes;
  #options: RunsOptions;
  /** Takes whose build waits, by take id: the build to run on a yes. Kept in memory only. */
  #takes = new Map<Id, () => Promise<unknown>>();
  /** `run.allowed` entries this Mac appended for its owner's own action: nothing more to do for them. */
  #quiet = new Set<string>();

  constructor(store: Store, lanes: Lanes, options: RunsOptions) {
    this.store = store;
    this.lanes = lanes;
    this.#options = options;
    store.subscribe((entry) => this.#onEntry(entry));
  }

  /** Whether the person may not start processes on the lane's Mac. */
  restricted(lane: Lane, person: Id): boolean {
    return !ownsLane(lane, person, this.lanes.here) && levelOn(this.store.state, lane, person, this.lanes.here) < 3;
  }

  /** The first author among these comments who may not start processes there. */
  restrictedAuthor(lane: Lane, comments: readonly Comment[]): Who | undefined {
    return this.restrictedAuthors(lane, comments)[0];
  }

  /** Every author among these comments who may not start processes there, once each. */
  restrictedAuthors(lane: Lane, comments: readonly Comment[]): Who[] {
    return unique(comments.flatMap((c) => (c.author.kind === 'person' && this.restricted(lane, judgedAs(c.author)!) ? [{ id: judgedAs(c.author)!, name: c.author.name }] : [])));
  }

  #hold(laneId: Id): Hold | undefined {
    try {
      return JSON.parse(this.store.meta(`run-hold:${laneId}`) ?? 'null') ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether the lane holds a change nobody who may start processes here has said yes to: its own, or one held on a
   * lane whose folder holds this one's (a worktree inside the checkout a restricted turn could write into).
   */
  held(laneId: Id): Hold | undefined {
    const holder = this.#holderOf(laneId);
    return holder ? this.#hold(holder) : undefined;
  }

  /** The lane whose hold applies to `laneId`: its own, or the one whose folder holds it. */
  #holderOf(laneId: Id): Id | undefined {
    if (this.#hold(laneId)) return laneId;
    const lane = this.store.state.lanes[laneId];
    if (!lane) return undefined;
    for (const outer of Object.values(this.store.state.lanes)) {
      if (outer.id === laneId || !lane.repoRoot.startsWith(`${outer.repoRoot}/`)) continue;
      // Said yes to on its own card, as it is now: the outer hold no longer covers it.
      if (this.#hold(outer.id) && !this.#settled(lane)) return outer.id;
    }
    return undefined;
  }

  /**
   * The card for a held lane, when it has none open: so the owner always has something to answer. Called whenever a
   * held lane makes a version, and whenever a build, capture or preview meets the hold.
   */
  askHeld(lane: Lane): void {
    // A change said no to and then undone: what waited behind it asks on its own.
    if (this.#gone(lane) && this.lanes.newCheckout(lane.id) !== undefined) return this.askCheckout(lane);
    const hold = this.held(lane.id);
    if (!hold) return;
    // The card is for the change as it is now: an edit not yet a version becomes one, and its version asks.
    try { if (this.lanes.syncVersion(lane) !== undefined) return; } catch { /* Asked about the newest version known. */ }
    const versionId = this.store.state.laneVersions[lane.id]?.at(-1);
    if (!hold || !versionId) return;
    const waiting = this.store.state.runs?.[lane.id];
    const first = this.lanes.newCheckout(lane.id) !== undefined;
    // An open card that already shows all of it is enough; a first-build card that does not name the hold is not.
    const people = heldPeople(hold);
    const shows = (w: NonNullable<typeof waiting>) => w.by.id !== NEW_CHECKOUT_BY && people.every((p) => p.id === w.by.id || w.others?.some((o) => o.id === p.id));
    if (runOpen(waiting) && shows(waiting) && (!first || waiting.firstBuild)) return;
    // Said no to as it is: the quiet card stays, for its owner to build it after all, and nothing asks again.
    if (runDeclined(waiting) && waiting.versionId === versionId) return;
    this.store.append(system, { type: 'run.waiting', laneId: lane.id, versionId, ...named(people), ...(first ? { firstBuild: true as const } : {}) });
  }

  /**
   * A session handed words from someone below level 3 carries their hold to any lane it builds or captures in, until
   * the owner answers. The carried hold names no session, so a turn that ends with no change does not end it: only the
   * owner's yes on its card does. A lane exactly as it was at the owner's last yes there is not held again: one yes
   * settles that state for good. The lane the words were delivered in shows its card at once, if it changed.
   */
  carry(sessionId: string, lane: Lane): void {
    if (!sessionId) return;
    const origins = Object.values(this.store.state.lanes).filter((other) => this.#local(other.id) && this.#hold(other.id)?.sessions?.includes(sessionId));
    const by = origins.length ? unique(origins.flatMap((o) => heldPeople(this.#hold(o.id)!))) : this.#source(sessionId);
    if (!by?.length) return;
    for (const origin of origins) {
      if (origin.id === lane.id) continue;
      const hold = this.#hold(origin.id)!;
      if (hold.tree && treeOf(origin.repoRoot) !== hold.tree && this.lanes.syncVersion(origin) === undefined) this.askHeld(origin);
    }
    if (this.held(lane.id) || this.#settled(lane)) return;
    // Nothing of theirs in it: its own code builds, whatever was answered where the words came in.
    if (!this.#changedBy(lane, sessionId)) return;
    this.hold(lane.id, by);
    this.store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ ...this.#hold(lane.id)!, carried: sessionId }));
  }

  /**
   * Whose words a session was handed, once a yes has let go of the hold they began: the session still has them, so
   * every change it makes after that yes asks again.
   */
  #source(sessionId: string | undefined): Who[] | undefined {
    if (!sessionId) return undefined;
    try {
      const saved = JSON.parse(this.store.meta(`run-source:${sessionId}`) ?? 'null') as { by?: Who; also?: Who[] } | null;
      return saved?.by ? heldPeople({ by: saved.by, ...(saved.also ? { also: saved.also } : {}) }) : undefined;
    } catch { return undefined; }
  }

  /**
   * A change said no to that is gone from the working copy: it is exactly as it was when the hold began, on the same
   * commit and stash, so nothing of that person's is left to build. The hold ends, and what waited behind it (a first
   * build) asks on its own. Not for a carried hold: it began after its change. Says whether it ended one.
   */
  #gone(lane: Lane): boolean {
    const hold = this.#hold(lane.id);
    if (!hold || hold.carried !== undefined || !hold.tree || !runDeclined(this.store.state.runs?.[lane.id])) return false;
    if (treeOf(lane.repoRoot) !== hold.tree) return false;
    const now = placeOf(lane.repoRoot);
    if (hold.head === undefined || now.head !== hold.head || now.stash !== hold.stash) return false;
    this.store.setMeta(`run-hold:${lane.id}`, 'null');
    return true;
  }

  /**
   * Whether a chat changed the lane since it was handed someone's words: an edit not yet a version, or a version it
   * made since then. A project it only builds or captures in, exactly as it was, has no change of that person's in it.
   */
  #changedBy(lane: Lane, sessionId: string): boolean {
    const state = this.store.state;
    const versions = state.laneVersions[lane.id] ?? [];
    const last = state.versions[versions.at(-1) ?? '']?.tree;
    if (!last || treeOf(lane.repoRoot) !== last) return true;
    const handed = Object.values(state.delivered).filter((d) => d.sessionId === sessionId).map((d) => d.at);
    const since = handed.length ? Math.min(...handed) : 0;
    return versions.some((id) => state.versions[id]?.sessionId === sessionId && (state.versions[id]?.createdAt ?? 0) >= since);
  }

  /** Whether the lane is exactly as it was when someone who may start processes here last said yes to it. */
  #settled(lane: Lane): boolean {
    const ok = this.store.meta(`run-ok:${lane.id}`);
    return !!ok && ok === treeOf(lane.repoRoot);
  }

  /** From now on the lane holds `by`'s change: its preview stops and nothing builds it. */
  hold(laneId: Id, who: Who | Who[], sessionId?: string): void {
    const lane = this.store.state.lanes[laneId];
    if (!lane) return;
    const known = this.#hold(laneId);
    const people = unique([...(known ? heldPeople(known) : []), ...(Array.isArray(who) ? who : [who])]);
    if (!people.length) return;
    const [by, ...also] = people as [Who, ...Who[]];
    const stopped = this.#options.stopPreview(lane);
    const sessions = [...new Set([...(known?.sessions ?? []), ...(sessionId ? [sessionId] : [])])];
    const tree = known ? known.tree : treeOf(lane.repoRoot);
    const where = known ? { head: known.head, stash: known.stash } : placeOf(lane.repoRoot);
    this.store.setMeta(`run-hold:${laneId}`, JSON.stringify({ by, ...(also.length ? { also } : {}), preview: (known?.preview ?? false) || stopped, ...(sessions.length ? { sessions } : {}), ...(tree ? { tree } : {}), since: known?.since ?? Date.now(), ...(where.head !== undefined ? { head: where.head } : {}), ...(where.stash !== undefined ? { stash: where.stash } : {}), ...(known?.carried !== undefined ? { carried: known.carried } : {}) } satisfies Hold));
  }

  /**
   * A new version of a lane. Returns true when it holds such a change: then the log says the build waits, and the
   * caller builds nothing. Looks at whose words reached the session that made it, and at a take that was picked.
   */
  afterVersion(lane: Lane, version: Version): boolean {
    // A change said no to and then undone: a first build that waited behind it asks on its own.
    if (this.#gone(lane) && this.lanes.newCheckout(lane.id) !== undefined) { this.askCheckout(lane); return true; }
    const made = this.#madeFor(lane, version);
    const known = this.held(lane.id);
    if (!known && !made.length) return false;
    this.hold(lane.id, made.length ? made : known!.by);
    const first = this.lanes.newCheckout(lane.id) !== undefined;
    // Everyone whose request is in it: the lane's own hold, and that of a folder holding it.
    const people = unique([...heldPeople(this.held(lane.id)!), ...(known ? heldPeople(known) : [])]);
    this.store.append(system, { type: 'run.waiting', laneId: lane.id, versionId: version.id, ...named(people), ...(first ? { firstBuild: true as const } : {}) });
    return true;
  }

  /** Everyone below level 3 whose words this version was made from. */
  #madeFor(lane: Lane, version: Version): Who[] {
    const state = this.store.state;
    const versions = state.laneVersions[lane.id] ?? [];
    const before = state.versions[versions[versions.indexOf(version.id) - 1] ?? '']?.createdAt ?? 0;
    const found: Who[] = [...(this.#source(version.sessionId) ?? [])];
    if (version.sessionId) {
      const handed = Object.entries(state.delivered).filter(([, d]) => d.sessionId === version.sessionId && d.at > before).map(([id]) => state.comments[id]).filter((c): c is Comment => !!c);
      found.push(...this.restrictedAuthors(lane, handed));
    }
    // A take brought in: asked for, or picked, by someone below level 3, and never run here with a yes.
    const picked = Object.values(state.iterations).find((it) => it.versionId === version.id);
    if (picked && !state.runs?.[picked.picked ?? '']?.allowedAt) {
      if (picked.author.kind === 'person' && this.restricted(lane, picked.author.id)) found.push({ id: picked.author.id, name: picked.author.name });
      if (picked.pickingBy && this.restricted(lane, picked.pickingBy)) found.push({ id: picked.pickingBy, name: nameOf(this.store, picked.pickingBy) });
    }
    return unique(found);
  }

  /**
   * Whether a take's build waits: its lane holds such a change, or the takes were asked for by someone below level 3.
   * Then the log says so and `build` runs on a yes.
   */
  holdTake(lane: Lane, take: Take, build: () => Promise<unknown>): boolean {
    const it = this.store.state.iterations[this.store.state.takeOf[take.id] ?? ''];
    const author = it?.author.kind === 'person' && this.restricted(lane, it.author.id) ? { id: it.author.id, name: it.author.name } : undefined;
    const by = this.#hold(lane.id)?.by ?? author;
    const versionId = take.versionId ?? this.store.state.iterations[it?.id ?? '']?.takes.find((t) => t.id === take.id)?.versionId;
    if (!by || !versionId) return false;
    this.#takes.set(take.id, build);
    this.store.append(system, { type: 'run.waiting', laneId: take.id, versionId, by });
    return true;
  }

  /**
   * A new worktree lane's first build was asked for: its map's commands have not run here yet. The canvas asks
   * whoever may start processes here, as for any change that waits (`run.waiting`, by `NEW_CHECKOUT_BY`).
   */
  askCheckout(lane: Lane): void {
    const versionId = this.store.state.laneVersions[lane.id]?.at(-1);
    if (!versionId) return;
    // A held change in it too: one card that says both, so a yes never lets go of a hold it did not show.
    if (this.held(lane.id)) return this.askHeld(lane);
    const waiting = this.store.state.runs?.[lane.id];
    if (runOpen(waiting) && waiting.versionId === versionId) return;
    this.store.append(system, { type: 'run.waiting', laneId: lane.id, versionId, by: { id: NEW_CHECKOUT_BY, name: lane.title } });
  }

  #onEntry(entry: LogEntry): void {
    const { op } = entry;
    if (op.type === 'comment.delivered') {
      // Words of someone below level 3 reached the lane's agent: from now on its change is held.
      const comment = this.store.state.comments[op.commentId];
      const lane = this.#local(this.store.state.threads[comment?.threadId ?? '']?.anchor.laneId);
      const by = lane && comment ? this.restrictedAuthors(lane, [comment]) : [];
      if (lane && by.length) this.hold(lane.id, by, op.sessionId);
      return;
    }
    if (op.type === 'turn.ended') {
      // A turn handed someone's words ended with no change: there is nothing to say yes to, and the hold ends,
      // rather than wait on a card that never comes and hold the owner's own next change in their name.
      // Only this Mac's own agent saying it stopped, never an end copied down from the room or made by the sweeper,
      // and only while the checkout is exactly as it was when the hold began: "no version" is not "no change".
      const lane = this.#local(op.laneId);
      const hold = lane ? this.#hold(lane.id) : undefined;
      if (!lane || !hold?.sessions?.includes(op.sessionId) || op.versionId) return;
      if (entry.room !== undefined || entry.actor.kind !== 'agent' || entry.actor.laneId !== lane.id) return;
      if (!hold.tree || treeOf(lane.repoRoot) !== hold.tree) return;
      // Stashed, committed or on another branch since: the change may be out of sight, not gone.
      const now = placeOf(lane.repoRoot);
      if (hold.head === undefined || now.head !== hold.head || now.stash !== hold.stash) return;
      // A turn that reported an edit changed something, even where git does not look (an ignored file, a package
      // folder): it keeps the hold until someone says yes.
      if (Object.values(this.store.state.turns).some((t) => t.sessionId === op.sessionId && t.laneId === lane.id && t.touched.length > 0 && (t.endedAt ?? 0) >= (hold.since ?? 0))) return;
      const sessions = hold.sessions.filter((s) => s !== op.sessionId);
      const waiting = this.store.state.runs?.[lane.id];
      if (sessions.length || runOpen(waiting)) {
        this.store.setMeta(`run-hold:${lane.id}`, JSON.stringify({ ...hold, sessions }));
        return;
      }
      this.store.setMeta(`run-hold:${lane.id}`, 'null');
      // The preview it stopped starts again; the working copy is as it was before the turn.
      if (hold.preview) this.#options.run(lane, true);
      return;
    }
    if (op.type === 'run.declined') return this.#declined(entry, op.laneId, op.versionId);
    if (op.type !== 'run.allowed') return;
    if (this.#quiet.delete(`${op.laneId}:${op.versionId}`)) return;
    const lane = this.#local(op.laneId);
    // On this Mac, from someone who may start processes here, for the version that waits. Copied down from the room,
    // it was checked for a trusted browser's signature already (devices.ts).
    if (!lane || entry.actor.kind !== 'person' || this.restricted(lane, entry.actor.id)) return;
    const waiting = this.store.state.runs?.[op.laneId];
    // Taken by the log as this very answer: not one to a card already answered. After a no, only the owner's yes,
    // which the log took (state.ts).
    if (!waiting || waiting.versionId !== op.versionId) return;
    const afterNo = waiting.declinedAt !== undefined;
    if (afterNo && (waiting.allowedAt !== entry.at || !ownsLane(lane, entry.actor.id, this.lanes.here))) return;
    if (waiting.allowedAt !== undefined && (waiting.allowedAt !== entry.at || waiting.allowedBy !== entry.actor.id)) return;
    if (op.laneId !== lane.id) {
      const build = this.#takes.get(op.laneId);
      this.#takes.delete(op.laneId);
      if (build) void build().catch((error) => console.error(`${new Date().toISOString()} a take’s build failed: ${error instanceof Error ? error.message : error}`));
      else console.log(`${new Date().toISOString()} a take’s build was allowed, but this Mac restarted since: its stills stay as they are`);
      return;
    }
    // The yes covers what its card showed, and nothing more: a hold it did not name stays, and so does a first build.
    const showedHold = waiting.by.id !== NEW_CHECKOUT_BY;
    const showedFirst = waiting.firstBuild === true || waiting.by.id === NEW_CHECKOUT_BY;
    // Each card releases its own lane only: a worktree's yes leaves the hold of the checkout around it alone.
    const holder = showedHold && this.#hold(lane.id) ? lane.id : undefined;
    const hold = holder ? this.#hold(holder) : undefined;
    // The yes is to the card's version. Changed since: that change is a version of its own and gets its own card.
    const shown = this.store.state.versions[waiting.versionId]?.tree;
    const now = treeOf(lane.repoRoot);
    // While the chat's turn still runs, the card stays open for the version known: the turn's end makes the change a
    // version, and that card is answered. Never built on this yes: what changed after it nobody has seen.
    if (showedHold && shown && now && now !== shown) {
      try { if (this.lanes.syncVersion(lane) === undefined) this.askHeld(lane); } catch { this.askHeld(lane); }
      return;
    }
    // Whoever was told it stays unbuilt is told it builds after all.
    if (afterNo && hold) this.#tell(lane, hold, `${entry.actor.name} said yes after all, so this change is being built.`, 'done');
    if (holder) this.store.setMeta(`run-hold:${holder}`, 'null');
    // The sessions handed those words keep them: what they change after this yes asks again.
    // A carried hold's chat too: it names no session of this lane, but it is the chat that has the words.
    for (const session of new Set([...(hold?.sessions ?? []), ...(hold?.carried ? [hold.carried] : [])])) this.store.setMeta(`run-source:${session}`, JSON.stringify({ by: hold!.by, ...(hold!.also ? { also: hold!.also } : {}) }));
    // The yes to a new checkout's first build, from its owner only: someone at level 3 may run a change, not say yes
    // to a checkout's own build commands.
    if (this.lanes.newCheckout(lane.id) && showedFirst) {
      if (!ownsLane(lane, entry.actor.id, this.lanes.here)) return;
      this.lanes.checkoutAllowed(lane.id);
    }
    // Anything still waiting gets its own card, and nothing builds until it is answered.
    if (this.lanes.newCheckout(lane.id)) return this.askCheckout(lane);
    // What was said yes to, when the card showed a hold: the same state is never asked about again.
    if (showedHold && now) this.store.setMeta(`run-ok:${lane.id}`, now);
    if (this.held(lane.id)) return this.askHeld(lane);
    this.#options.run(lane, hold?.preview ?? false);
  }

  /**
   * The owner, or someone at level 3 here, said no on the card: the change stays unbuilt and held, and everyone whose
   * request it was is told in their thread, in one line.
   */
  #declined(entry: LogEntry, laneId: Id, versionId: Id): void {
    const lane = this.#local(laneId);
    const run = this.store.state.runs?.[laneId];
    // Taken by the log as this very answer: on this Mac, by someone who may, for the version that waited.
    if (!lane || lane.id !== laneId || entry.actor.kind !== 'person' || !run || run.versionId !== versionId || run.declinedAt !== entry.at || run.declinedBy !== entry.actor.id) return;
    const hold = this.held(lane.id);
    if (!hold) return;
    this.#tell(lane, hold, `${entry.actor.name} said no to building this change, so it stays unbuilt.`, 'not_done');
  }

  /** One line from the agent in every thread whose words the held change was made from. */
  #tell(lane: Lane, hold: Hold, text: string, status: 'done' | 'not_done'): void {
    const people = new Set(heldPeople(hold).map((p) => p.id));
    const state = this.store.state;
    const threads = new Set<Id>();
    for (const [commentId, delivered] of Object.entries(state.delivered)) {
      const comment = state.comments[commentId];
      if (!comment || comment.author.kind !== 'person' || !people.has(judgedAs(comment.author)!)) continue;
      // The words the held change was made from: handed to the chat it was carried by, or here since the hold began.
      const carried = hold.carried !== undefined && delivered.sessionId === hold.carried;
      const here = delivered.at >= (hold.since ?? 0) - 60_000 && (hold.sessions?.includes(delivered.sessionId) || state.threads[comment.threadId]?.anchor.laneId === lane.id);
      if (carried || here) threads.add(comment.threadId);
    }
    for (const threadId of threads) {
      const thread = state.threads[threadId];
      const there = this.#local(thread?.anchor.laneId);
      if (!thread || !there || there.id !== thread.anchor.laneId) continue;
      const agent = Object.keys(state.deliveredByAgent).some((k) => k.endsWith(':codex') && state.comments[k.slice(0, -':codex'.length)]?.threadId === threadId) ? 'codex' : 'claude';
      const actor: Actor = { kind: 'agent', agent, laneId: there.id };
      this.store.append(actor, { type: 'comment.added', comment: { id: newId('c'), threadId, author: actor, text, mentions: [], createdAt: Date.now(), reply: { status, commentIds: [] } } });
    }
  }

  /** This Mac's own lane (or a take of one), when `laneId` is one. */
  #local(laneId: Id | undefined): Lane | undefined {
    const state = this.store.state;
    const lane = state.lanes[laneId ?? ''] ?? state.lanes[laneOfTake(state, laneId ?? '') ?? ''];
    return lane && (lane.host === undefined || lane.host === this.lanes.here.host) ? lane : undefined;
  }
}

function nameOf(store: Store, person: Id): string {
  const c = Object.values(store.state.comments).findLast((c) => c.author.kind === 'person' && c.author.id === person);
  return c?.author.kind === 'person' ? c.author.name : 'Someone';
}

/** The working copy's git tree, or undefined when it cannot be read. */
function treeOf(root: string): string | undefined {
  try {
    return snapshot(root);
  } catch {
    return undefined;
  }
}

/** The checkout's commit and the top of its stash, as git says ('' for no stash). */
function placeOf(root: string): { head?: string; stash?: string } {
  const ask = (args: string[]): string | undefined => {
    try {
      return git(root, args);
    } catch {
      return undefined;
    }
  };
  return { head: ask(['rev-parse', 'HEAD']), stash: ask(['rev-parse', '-q', '--verify', 'refs/stash']) ?? '' };
}
