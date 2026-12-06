// Running a change asked for by someone who may not start processes on this Mac.
//
// Level 2 lets someone prompt this Mac's agent; level 3 lets them start processes here. A change the agent made for
// someone below level 3 runs as soon as anything builds or serves it: a web dev server reloads it, a Swift macro or
// build plugin runs at build time, the built app runs in the simulator. So running it counts as starting a process.
//
// The rule holds a project from a moment in time, not a chat:
//
// - When such a person's words are delivered here (to a chat, a woken turn, a Codex chat, takes), their project is
//   marked: "requests waiting since <time>, from <who>". The project is the repository: every lane that shares its git
//   folder, worktrees inside and outside its folder, now and later. The mark is stored at delivery (`mark:<repo>`).
// - While a project is marked, every version made after that time is held, whoever or whatever made it. A version
//   from before is not held and still builds, but nothing serves the project live (a preview would reload the next
//   edit). Anything that asks to build makes a version of the working copy first, so there is always one to answer.
// - One card per lane: the newest version, who asked and since when, and that the owner's own edits are in it too.
//   Yes: that exact version builds and the mark is cleared; the project is normal until the next such delivery.
//   No: it stays unbuilt and marked, with "Build it after all" and "Back to normal" (the owner fixed it by hand).
// - The chat that was handed the words carries the mark into another repository only when it is seen working there
//   (`held-source:<session>`); that project is marked the same way from that moment. No other tracking of chats.
// - While a turn of that chat runs there, a yes is recorded and nothing builds until it ends; a turn that goes quiet
//   for a few minutes is taken as ended, so the card shows.
//
// Everything is in the store's meta: a restart reads it back exactly. `mayRun` is the one gate every build, capture,
// preview start, live screen and take asks. Only the Mac's owner answers (`run.allowed`, `run.declined`).
import { judgedAs, laneOfTake, levelOn, ownsLane, runDeclined, runOpen, type Actor, type Comment, type Id, type Lane, type LogEntry, type RunWait, type Take } from '@avec/protocol';
import { newId } from './ids.ts';
import type { Lanes } from './lanes.ts';
import type { Store } from './store.ts';

const system = { kind: 'system' } as const;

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

/** A chat that was handed such words: whose, and the repositories it has carried them into, with when. */
interface Source { people: Who[]; repos: Record<string, number> }

/** One lane's answers while its repository is marked. */
interface LaneHold {
  /** Requests up to this time are answered for this lane (its yes, or Back to normal). */
  cleared?: number;
  /** The owner said no: it stays until they build it after all or go back to normal. */
  no?: { by: Id; at: number };
  /** The owner's yes, waiting for a running turn to end. */
  yes?: { versionId: Id; by: Id; at: number };
  /** A version made before the mark that is held all the same: a held turn changed what git does not show. */
  marked?: Id;
  /** Its web preview was stopped for the mark: it starts again with the build an answer lets through. */
  preview?: true;
}

/** A repository's mark, as kept in `mark:<repo>`. */
interface Mark {
  /** Each delivery: when, and whose words. */
  asks: { at: number; who: Who }[];
  lanes: Record<Id, LaneHold>;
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
  #options: RunsOptions;
  /** Takes whose build waits, by take id: the build to run on a yes. Kept in memory only (docs/OPEN.md). */
  #takes = new Map<Id, { build: () => Promise<unknown>; queued?: true }>();

  constructor(store: Store, lanes: Lanes, options: RunsOptions) {
    this.store = store;
    this.lanes = lanes;
    this.#options = options;
    this.#migrate();
    store.subscribe((entry) => this.#onEntry(entry));
    lanes.onSeen = (sessionId, lane) => this.see(sessionId, lane);
    // A yes that waited for a turn when this Mac stopped builds once nothing holds it; a quiet held turn ends.
    this.#timer = setInterval(() => this.tick(), 20_000);
    this.#timer.unref();
    setImmediate(() => { if (!this.#closed) this.tick(); });
  }

  #timer: ReturnType<typeof setInterval>;
  #closed = false;
  /** Stops the clock that looks at held turns, before the store closes. */
  close(): void { this.#closed = true; clearInterval(this.#timer); }

  /** Ends held turns gone quiet, so their cards show, and builds what a yes let through once nothing holds it. */
  tick(): void {
    for (const lane of this.#lanes()) {
      if (!this.#marked(lane)) continue;
      this.#working(lane);
      if (this.#lane(lane).yes) this.#tryRun(lane);
    }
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

  #mark(lane: Lane): Mark {
    return read<Mark>(this.store.meta(`mark:${this.lanes.repoOf(lane)}`)) ?? { asks: [], lanes: {} };
  }

  #lane(lane: Lane): LaneHold {
    return this.#mark(lane).lanes[lane.id] ?? {};
  }

  /** Saves a repository's mark, and the older Avec's key for each of its lanes, so going back keeps the hold. */
  #save(lane: Lane, mark: Mark): void {
    this.store.setMeta(`mark:${this.lanes.repoOf(lane)}`, JSON.stringify(mark));
    for (const at of this.#repo(lane)) {
      const asks = this.#asks(mark, at);
      const old = this.store.meta(`run-hold:${at.id}`);
      if (asks.length) this.store.setMeta(`run-hold:${at.id}`, JSON.stringify({ by: asks[0]!.who, preview: mark.lanes[at.id]?.preview === true, since: asks[0]!.at }));
      else if (old !== undefined && old !== 'null') this.store.setMeta(`run-hold:${at.id}`, 'null');
    }
  }

  #changeLane(lane: Lane, change: (hold: LaneHold) => void): void {
    const mark = this.#mark(lane);
    change(mark.lanes[lane.id] ??= {});
    this.#save(lane, mark);
  }

  /** Holds kept by the Avec before this one, read once: each marks its project from when it began. */
  #migrate(): void {
    for (const lane of this.#lanes()) {
      const mark = this.#mark(lane);
      const waiting = this.#asks(mark, lane).length > 0;
      const raw = this.store.meta(`run-hold:${lane.id}`);
      // This Avec writes the older key whenever a lane has requests waiting. Cleared while they still wait: the older
      // Avec ran in between and its owner said yes there.
      if (raw === 'null' && waiting) {
        const preview = mark.lanes[lane.id]?.preview;
        mark.lanes[lane.id] = { cleared: Date.now(), ...(preview ? { preview } : {}) };
        this.#save(lane, mark);
        continue;
      }
      const at = Date.now();
      // The hold of the Avec from 6c32fcb: whoever asked, from when it began.
      const old = read<{ by?: Who; also?: Who[]; since?: number; preview?: boolean }>(raw);
      if (old?.by && !waiting) {
        for (const who of unique([old.by, ...(old.also ?? [])])) mark.asks.push({ at: old.since ?? 0, who });
        if (old.preview) (mark.lanes[lane.id] ??= {}).preview = true;
      }
      // The hold of the Avec from c637ada: its held version and its no, and the chats seen there.
      const kept = read<{ sources?: Record<string, { people: Who[]; since: number }>; held?: { people: Who[]; answer: 'waiting' | 'no'; by?: Id }; preview?: true }>(this.store.meta(`hold:${lane.id}`));
      if (kept && !waiting && !old?.by) {
        const sources = Object.entries(kept.sources ?? {});
        const people = unique([...(kept.held?.people ?? []), ...sources.flatMap(([, s]) => s.people)]);
        // A held version is held from before it was made; requests with no version yet, from when they came.
        const since = kept.held ? 0 : Math.min(...sources.map(([, s]) => s.since));
        for (const who of people) mark.asks.push({ at: since, who });
        if (people.length && kept.held?.answer === 'no') (mark.lanes[lane.id] ??= {}).no = { by: kept.held.by ?? '', at };
        if (kept.preview) (mark.lanes[lane.id] ??= {}).preview = true;
        for (const [sessionId] of sources) {
          const source = this.#source(sessionId);
          if (source) this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ ...source, repos: { ...source.repos, [this.lanes.repoOf(lane)]: since } } satisfies Source));
        }
      }
      if (kept) this.store.deleteMeta(`hold:${lane.id}`);
      if ((old?.by && !waiting) || kept) this.#save(lane, mark);
    }
  }

  // Marks

  /** The requests not yet answered for this lane, oldest first. */
  #asks(mark: Mark, lane: Lane): { at: number; who: Who }[] {
    const cleared = mark.lanes[lane.id]?.cleared ?? -1;
    return mark.asks.filter((a) => a.at > cleared).sort((a, b) => a.at - b.at);
  }

  /** Whether the lane's repository has requests waiting for it. */
  #marked(lane: Lane): boolean {
    return this.#asks(this.#mark(lane), lane).length > 0;
  }

  /**
   * Words from someone below level 3 are delivered on this project (to a chat, a woken turn, a Codex chat, takes):
   * from now on every version of it is held, and nothing serves it live. The chat, if one, carries them on.
   */
  hold(laneId: Id, who: Who | Who[], sessionId?: string): void {
    const lane = this.#local(laneId);
    if (!lane) return;
    const people = Array.isArray(who) ? who : [who];
    const at = Date.now();
    if (sessionId) {
      const known = this.#source(sessionId);
      this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ people: unique([...(known?.people ?? []), ...people]), repos: { ...known?.repos, [this.lanes.repoOf(lane)]: at } } satisfies Source));
    }
    this.#markRepo(lane, people, at);
  }

  #markRepo(lane: Lane, people: Who[], at: number): void {
    const mark = this.#mark(lane);
    for (const who of people) mark.asks.push({ at, who });
    this.#save(lane, mark);
    for (const each of this.#repo(lane)) {
      this.#stop(each);
      this.ask(each);
    }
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
      // Already carried here: while its requests wait, it stops whatever serves the project.
      if (this.#marked(lane)) this.#stop(lane);
      return;
    }
    const at = Date.now();
    this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ ...source, repos: { ...source.repos, [repo]: at } } satisfies Source));
    this.#markRepo(lane, source.people, at);
  }

  /** A chat that names its session builds, captures or asks something in a project. */
  carry(sessionId: string, lane: Lane): void {
    if (sessionId) this.see(sessionId, lane);
  }

  /** This Mac's lanes in the same repository as `lane`, itself included. */
  #repo(lane: Lane): Lane[] {
    const repo = this.lanes.repoOf(lane);
    return this.#lanes().filter((other) => other.id === lane.id || this.lanes.repoOf(other) === repo);
  }

  /** This Mac's own lanes. */
  #lanes(): Lane[] {
    return Object.values(this.store.state.lanes).filter((lane) => this.#local(lane.id)?.id === lane.id && !lane.retiredAt);
  }

  // Which version is held

  /** Whether the lane's newest version is held, and for whom; with whether the owner's own edits are in it. */
  #held(lane: Lane): { people: Who[]; since: number; mine: boolean } | undefined {
    const mark = this.#mark(lane);
    const asks = this.#asks(mark, lane);
    if (!asks.length) return undefined;
    const since = asks[0]!.at;
    const versions = (this.store.state.laneVersions[lane.id] ?? []).map((id) => this.store.state.versions[id]!).filter(Boolean);
    const newest = versions.at(-1);
    if (!newest || (newest.createdAt < since && mark.lanes[lane.id]?.marked !== newest.id)) return undefined;
    // The owner's own edits: a version since then made by a chat nobody handed such words.
    const mine = versions.some((v) => v.createdAt >= since && v.sessionId !== undefined && !this.#source(v.sessionId));
    return { people: unique(asks.map((a) => a.who)), since, mine };
  }

  /** Everyone whose request is in the project's newest version; empty when it is not held. */
  heldFor(lane: Lane): Who[] {
    return this.#held(lane)?.people ?? [];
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
  #working(lane: Lane): { people: Who[]; agent: 'claude' | 'codex'; turnId: Id } | undefined {
    const repo = this.lanes.repoOf(lane);
    let found: { people: Who[]; agent: 'claude' | 'codex'; turnId: Id } | undefined;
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
   * stopped. Every path that runs project code asks this.
   */
  mayRun(lane: Lane, serve = false): Wait | undefined {
    if (this.lanes.newCheckout(lane.id, true) !== undefined) {
      this.ask(lane);
      return { kind: 'first', people: this.heldFor(lane) };
    }
    // The working copy as it is now is what would run: an edit not yet a version becomes one first.
    try { this.lanes.syncVersion(lane); } catch { /* Judged on the newest version known. */ }
    const working = this.#working(lane);
    if (working) {
      this.#stop(lane);
      this.ask(lane);
      return { kind: 'working', people: working.people, agent: working.agent };
    }
    const held = this.#held(lane);
    if (!held && !(serve && this.#marked(lane))) return undefined;
    this.#stop(lane);
    this.ask(lane, true);
    return { kind: 'held', people: held?.people ?? unique(this.#asks(this.#mark(lane), lane).map((a) => a.who)), answer: this.#lane(lane).no ? 'no' : 'waiting' };
  }

  /** Stops what runs the lane's code for the mark, remembering to start its preview again with what an answer lets through. */
  #stop(lane: Lane): void {
    if (this.#options.stopPreview(lane) && !this.#lane(lane).preview) this.#changeLane(lane, (h) => { h.preview = true; });
  }

  /**
   * The card for the lane's newest version, when it needs one and the canvas does not show it yet: when that version
   * is held, or (`always`) whenever requests wait for the lane, as when its preview is refused or a held turn ended.
   */
  ask(lane: Lane, always = false): void {
    const state = this.store.state;
    const newest = state.laneVersions[lane.id]?.at(-1);
    if (!newest) return;
    const first = this.lanes.newCheckout(lane.id) !== undefined;
    const card = state.runs?.[lane.id];
    const asks = this.#asks(this.#mark(lane), lane);
    const want = this.#held(lane) ?? (always && asks.length ? { people: unique(asks.map((a) => a.who)), since: asks[0]!.at, mine: false } : undefined);
    if (!want) {
      if (!first || (runOpen(card) && card.versionId === newest && (card.by.id === NEW_CHECKOUT_BY || card.firstBuild))) return;
      this.store.append(system, { type: 'run.waiting', laneId: lane.id, versionId: newest, by: { id: NEW_CHECKOUT_BY, name: lane.title } });
      return;
    }
    // Said yes to this very version, waiting for a turn to end: the card says so as it is.
    if (card && card.versionId === newest && card.allowedAt !== undefined && this.#lane(lane).yes?.versionId === newest) return;
    const no = this.#lane(lane).no;
    const shows = card && card.versionId === newest && card.by.id !== NEW_CHECKOUT_BY && names(card, want.people) && !!card.mine === want.mine && !!card.firstBuild === first && card.since === want.since && (no ? runDeclined(card) : runOpen(card));
    if (shows) return;
    this.store.append(system, {
      type: 'run.waiting', laneId: lane.id, versionId: newest, ...named(want.people), since: want.since,
      ...(first ? { firstBuild: true as const } : {}), ...(want.mine ? { mine: true as const } : {}), ...(no ? { declined: no.by } : {}),
    });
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

  /** A take whose card the owner said yes to builds once its project's first build is allowed and no held turn runs there. */
  #runTake(lane: Lane, takeId: Id): void {
    const take = this.#takes.get(takeId);
    if (!take) return void console.log(`${new Date().toISOString()} a take’s build was allowed, but this Mac restarted since: its stills stay as they are`);
    const wait = this.mayRun(lane);
    if (wait?.kind === 'first' || wait?.kind === 'working') {
      take.queued = true;
      const turn = this.#working(lane);
      const card = this.store.state.runs?.[takeId];
      if (turn && card && card.queuedTurn !== turn.turnId) this.store.append(system, { type: 'run.queued', laneId: takeId, versionId: card.versionId, turnId: turn.turnId });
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
        const comment = this.store.state.comments[op.commentId];
        const lane = this.#local(this.store.state.threads[comment?.threadId ?? '']?.anchor.laneId);
        const by = lane && comment ? this.restrictedAuthors(lane, [comment]) : [];
        if (lane && by.length) this.hold(lane.id, by, op.sessionId);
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
      case 'version.created': {
        const lane = this.#local(op.version.laneId);
        if (!lane || lane.id !== op.version.laneId) return;
        if (op.version.sessionId) this.see(op.version.sessionId, lane);
        if (this.#held(lane)) { this.#stop(lane); this.ask(lane); }
        return;
      }
      case 'turn.ended': {
        const lane = this.#local(op.laneId);
        if (!lane) return;
        const source = this.#source(op.sessionId);
        if (source && this.#marked(lane)) {
          // A held turn that reported edits and left no version changed something git does not show (an ignored file,
          // a stash, another branch): its newest version is held all the same.
          const turn = Object.values(this.store.state.turns).findLast((t) => t.sessionId === op.sessionId && t.laneId === lane.id);
          const newest = this.store.state.laneVersions[lane.id]?.at(-1);
          if (!op.versionId && newest && (turn?.touched.length ?? 0) > 0) this.#changeLane(lane, (h) => { h.marked = newest; });
          // What it left in the working copy is a version now, and the card shows: there is always one to answer.
          else if (!op.versionId) try { this.lanes.syncVersion(lane); } catch { /* Made at the next build. */ }
          this.ask(lane, true);
        }
        // A yes that waited for a turn builds now, if nothing else holds it; so does a take's.
        for (const other of this.#lanes()) if (this.#lane(other).yes) this.#tryRun(other);
        for (const [takeId, take] of this.#takes) {
          const of = this.#local(takeId);
          if (take.queued && of) this.#runTake(of, takeId);
        }
        return;
      }
      case 'run.allowed':
        return this.#yes(entry, op.laneId, op.versionId, op.firstBuild === true, op.back === true);
      case 'run.declined':
        return this.#no(entry, op.laneId, op.versionId);
      default:
        return;
    }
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
    if (laneId !== lane.id) return this.#runTake(lane, laneId);
    // Back to normal: the owner fixed or reverted it by hand. What is there now is theirs: the mark is cleared.
    if (back) {
      try { this.lanes.syncVersion(lane); } catch { /* Judged on the newest version known. */ }
      this.#settle(lane);
      return this.#run(lane);
    }
    // A yes builds the version it named: the working copy as it is now is made a version first, and a newer one asks.
    try { this.lanes.syncVersion(lane); } catch { /* Judged on the newest version known. */ }
    if (versionId !== this.store.state.laneVersions[lane.id]?.at(-1)) return this.ask(lane, true);
    if (this.#lane(lane).no) this.#tell(lane, `${entry.actor.name} said yes after all, so this change is being built.`, 'done');
    this.#changeLane(lane, (h) => { h.yes = { versionId, by, at: entry.at }; delete h.no; });
    this.#tryRun(lane);
  }

  /** The owner's no: the version stays unbuilt and the project marked; whoever asked is told. */
  #no(entry: LogEntry, laneId: Id, versionId: Id): void {
    const lane = this.#local(laneId);
    const card = this.store.state.runs?.[laneId];
    if (!lane || lane.id !== laneId || entry.actor.kind !== 'person' || !ownsLane(lane, entry.actor.id, this.lanes.here)) return;
    const by = entry.actor.id;
    if (!card || card.versionId !== versionId || card.declinedAt !== entry.at || card.declinedBy !== by) return;
    try { this.lanes.syncVersion(lane); } catch { /* Judged on the newest version known. */ }
    if (versionId !== this.store.state.laneVersions[lane.id]?.at(-1)) return this.ask(lane, true);
    if (!this.#marked(lane)) return;
    this.#changeLane(lane, (h) => { h.no = { by, at: entry.at }; delete h.yes; });
    this.#stop(lane);
    this.#tell(lane, `${entry.actor.name} said no to building this change, so it stays unbuilt.`, 'not_done');
  }

  /** Builds what a yes let through once no held turn runs: that exact version, or the newer one asks. */
  #tryRun(lane: Lane): void {
    const yes = this.#lane(lane).yes;
    if (!yes) return;
    const working = this.#working(lane);
    if (working) {
      // The card says so while that very turn runs: "Building when Claude finishes".
      const card = this.store.state.runs?.[lane.id];
      if (card?.allowedAt !== undefined && card.queuedTurn !== working.turnId) this.store.append(system, { type: 'run.queued', laneId: lane.id, versionId: card.versionId, turnId: working.turnId });
      return;
    }
    try { this.lanes.syncVersion(lane); } catch { /* Judged on the newest version known. */ }
    if (yes.versionId !== this.store.state.laneVersions[lane.id]?.at(-1)) {
      this.#changeLane(lane, (h) => { delete h.yes; });
      return this.ask(lane, true);
    }
    this.#settle(lane);
    this.#run(lane);
  }

  /** The lane's requests are answered. When no lane of the repository is still held, its mark is cleared. */
  #settle(lane: Lane): void {
    const mark = this.#mark(lane);
    const preview = mark.lanes[lane.id]?.preview;
    mark.lanes[lane.id] = { cleared: Date.now(), ...(preview ? { preview } : {}) };
    this.#save(lane, mark);
    if (this.#repo(lane).some((other) => other.id !== lane.id && this.#held(other))) return;
    this.#save(lane, { asks: [], lanes: Object.fromEntries(Object.entries(mark.lanes).flatMap(([id, h]) => (h.preview ? [[id, { preview: true as const }]] : []))) });
  }

  /** Runs the lane as after any turn, starting its preview again if the mark stopped it. */
  #run(lane: Lane): void {
    const preview = this.#lane(lane).preview === true;
    this.#changeLane(lane, (h) => { delete h.preview; });
    if (this.mayRun(lane, preview)) return;
    this.#options.run(lane, preview);
  }

  /** One line from the agent in every thread on this repository whose words wait. */
  #tell(lane: Lane, text: string, status: 'done' | 'not_done'): void {
    const asks = this.#asks(this.#mark(lane), lane);
    const ids = new Set(asks.map((a) => a.who.id));
    const since = (asks[0]?.at ?? Date.now()) - 60_000;
    const repo = new Set(this.#repo(lane).map((l) => l.id));
    const state = this.store.state;
    const threads = new Set<Id>();
    for (const [commentId, delivered] of Object.entries(state.delivered)) {
      const comment = state.comments[commentId];
      if (!comment || comment.author.kind !== 'person' || !ids.has(judgedAs(comment.author)!) || delivered.at < since) continue;
      if (repo.has(state.threads[comment.threadId]?.anchor.laneId ?? '')) threads.add(comment.threadId);
    }
    for (const threadId of threads) {
      const there = this.#local(state.threads[threadId]?.anchor.laneId);
      if (!there) continue;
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

function read<T>(text: string | undefined): T | undefined {
  try {
    return (JSON.parse(text ?? 'null') as T | null) ?? undefined;
  } catch {
    return undefined;
  }
}
