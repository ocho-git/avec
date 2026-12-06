// Running a change asked for by someone who may not start processes on this Mac.
//
// Level 2 lets someone prompt this Mac's agent; level 3 lets them start processes here. A change the agent made for
// someone below level 3 runs as soon as anything builds or serves it: a web dev server reloads it, a Swift macro or
// build plugin runs at build time, the built app runs in the simulator. So running it counts as starting a process.
//
// One small state machine, kept in the store's meta so a restart reads it back exactly:
//
// - A held source is a chat session that was handed words from someone below level 3 here (`held-source:<session>`).
//   It stays held: the chat still has the words. Wherever it works, it is seen on that project.
// - Per project (`hold:<lane>`): the held sources seen there since the last yes, each from when it counts; and, once a
//   version there is held, the hold itself: everyone whose request is in it, whether the owner's own edits are in it
//   too, and the answer so far (waiting or no).
// - A version is held when its session is a held source, or when it has no session (the periodic refresh, a hand
//   edit, a commit) and a held source was seen on the project before it was made, or when a held turn marked it (an
//   edit git cannot see), or when an earlier version since the last yes was held: whoever makes the next version, it
//   carries everything in the last one. Nothing is inferred from trees, and nothing lets go by itself: only the
//   owner's yes on the newest version does. A no stays a no on later versions until the owner builds it after all.
// - `mayRun` is the one gate every build, capture, preview start, live screen and take asks. It says no while a held
//   source's turn is running there, and while the project is held.
//
// The log says the build waits (`run.waiting`); the Mac's owner alone says yes (`run.allowed`) or no (`run.declined`),
// checked on this Mac. A new worktree's first build is a question of its own on the same card.
import { judgedAs, laneOfTake, levelOn, ownsLane, runDeclined, runOpen, type Actor, type Comment, type Id, type Lane, type LogEntry, type RunWait, type Take, type Version } from '@avec/protocol';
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
/** A card's fields for those people. */
const named = (people: Who[]) => ({ by: people[0]!, ...(people.length > 1 ? { others: people.slice(1) } : {}) });
const unique = (people: Who[]): Who[] => people.filter((p, i) => people.findIndex((q) => q.id === p.id) === i);
/** Whether a card names exactly these people. */
const names = (card: RunWait, people: Who[]) => people.length === 1 + (card.others?.length ?? 0) && people.every((p) => p.id === card.by.id || card.others?.some((o) => o.id === p.id));

/** A held source as this Mac keeps it: whose words, and since when. */
interface Source { people: Who[]; since: number }

/** A project's hold, from its first held version until the owner's yes. */
interface Held {
  /** Everyone whose request is in the newest version. */
  people: Who[];
  /** A version since the first held one was made by no held chat: the owner's own edits are in it too. */
  mine?: true;
  answer: 'waiting' | 'no';
  /** Who said no. */
  by?: Id;
}

/** One project, as kept in `hold:<lane>`. */
interface Project {
  /** Held sources seen here since the last yes: versions with no session made after `since` are theirs. */
  sources: Record<string, Source>;
  held?: Held;
  /** The newest version looked at so far. */
  upTo?: Id;
  /** When the last yes was given. */
  settledAt?: number;
  /** A yes waits for a running turn to end before it builds. */
  run?: true;
  /** The web preview was stopped for the hold: it starts again with the build a yes lets through. */
  preview?: true;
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
  if (wait.answer === 'no') return `You said no to building ${names}’s change. To build it, choose Build it after all on the canvas, in your own browser.`;
  return `This change was asked for by ${names}, and waits for your yes on the canvas, in your own browser.`;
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
  #options: RunsOptions;
  /** Takes whose build waits, by take id: the build to run on a yes. Kept in memory only (docs/OPEN.md). */
  #takes = new Map<Id, { build: () => Promise<unknown>; queued?: true }>();

  constructor(store: Store, lanes: Lanes, options: RunsOptions) {
    this.store = store;
    this.lanes = lanes;
    this.#options = options;
    this.#migrate();
    store.subscribe((entry) => this.#onEntry(entry));
    // Any sign of a chat in a project's folder (a hook, a tool call, an edit of its files) makes it seen there.
    lanes.onSeen = (sessionId, lane) => this.see(sessionId, lane);
    // A yes that waited for a turn when this Mac stopped: it builds once nothing holds it.
    setImmediate(() => { for (const lane of this.#lanes()) if (this.#project(lane.id).run) this.#tryRun(lane); });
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
    if (!sessionId) return undefined;
    return read<Source>(this.store.meta(`held-source:${sessionId}`));
  }

  #project(laneId: Id): Project {
    return read<Project>(this.store.meta(`hold:${laneId}`)) ?? { sources: {} };
  }

  #save(laneId: Id, project: Project): void {
    this.store.setMeta(`hold:${laneId}`, JSON.stringify(project));
  }

  /**
   * Holds kept by the Avec before this one, read once: each becomes a held source seen on its project, which is held
   * for its people. The old keys stay readable, for going back, until the owner's yes clears them.
   */
  #migrate(): void {
    for (const lane of Object.values(this.store.state.lanes)) {
      const old = read<{ by?: Who; also?: Who[]; sessions?: string[]; carried?: string; since?: number; preview?: boolean }>(this.store.meta(`run-hold:${lane.id}`));
      const project = this.#project(lane.id);
      if (!old?.by || project.sources[`hold:${lane.id}`]) continue;
      const people = unique([old.by, ...(old.also ?? [])]);
      for (const session of [...(old.sessions ?? []), ...(old.carried ? [old.carried] : [])]) this.#markSource(session, people, old.since ?? 0);
      project.sources[`hold:${lane.id}`] = { people, since: old.since ?? 0 };
      project.held = { ...project.held, people: unique([...(project.held?.people ?? []), ...people]), answer: project.held?.answer ?? 'waiting' };
      project.upTo = this.store.state.laneVersions[lane.id]?.at(-1) ?? project.upTo;
      if (old.preview) project.preview = true;
      this.#save(lane.id, project);
    }
    for (const [key, value] of this.store.metaPrefixed('run-source:')) {
      const session = key.slice('run-source:'.length);
      const old = read<{ by?: Who; also?: Who[] }>(value);
      if (old?.by && !this.#source(session)) this.#markSource(session, [old.by, ...(old.also ?? [])], 0);
    }
  }

  // Sources

  /** The session was handed words from these people: from now on it is a held source, wherever it works. */
  #markSource(sessionId: string, people: Who[], since = Date.now()): void {
    const known = this.#source(sessionId);
    this.store.setMeta(`held-source:${sessionId}`, JSON.stringify({ people: unique([...(known?.people ?? []), ...people]), since: known?.since ?? since } satisfies Source));
  }

  /**
   * A held source is seen on a project (and on the worktrees inside its folder, which its writes reach): from now on
   * a version there with no session is theirs, and whatever runs the project's code there stops.
   */
  see(sessionId: string, lane: Lane): void {
    const source = this.#source(sessionId);
    if (!source || !this.#local(lane.id)) return;
    for (const at of [lane, ...this.#inside(lane)]) {
      const project = this.#project(at.id);
      const known = project.sources[sessionId];
      const people = unique([...(known?.people ?? []), ...source.people]);
      const since = known?.since ?? Math.max(source.since, project.settledAt ?? 0);
      if (known && known.since === since && known.people.length === people.length) { this.#stop(at); continue; }
      project.sources[sessionId] = { people, since };
      this.#save(at.id, project);
      this.#stop(at);
      // First seen here after the project's newest version was made, but after it had the words: that version may
      // hold its writes already (a shell command, before Avec could know), so it is theirs too.
      const newest = this.store.state.versions[this.store.state.laneVersions[at.id]?.at(-1) ?? ''];
      if (!known && newest && !newest.sessionId && newest.createdAt > (project.settledAt ?? 0) && since <= newest.createdAt) this.#mark(at, people);
      else this.ask(at);
    }
  }

  /**
   * Words from someone below level 3 reach a chat, or a turn is woken for them, or they picked a take: the session is
   * a held source and is seen on this project. With no session, the project itself stands in for one until a yes.
   */
  hold(laneId: Id, who: Who | Who[], sessionId?: string): void {
    const lane = this.#local(laneId);
    if (!lane) return;
    const key = sessionId || `lane:${lane.id}`;
    this.#markSource(key, Array.isArray(who) ? who : [who]);
    this.see(key, lane);
  }

  /** A chat that names its session builds, captures or asks something in a project: if it is a held source, it is seen there. */
  carry(sessionId: string, lane: Lane): void {
    if (sessionId) this.see(sessionId, lane);
  }

  /** The local lanes whose folders are inside this one's. */
  #inside(lane: Lane): Lane[] {
    return this.#lanes().filter((other) => other.id !== lane.id && other.repoRoot.startsWith(`${lane.repoRoot}/`));
  }

  /** This Mac's own lanes. */
  #lanes(): Lane[] {
    return Object.values(this.store.state.lanes).filter((lane) => this.#local(lane.id)?.id === lane.id);
  }

  // Which version is held

  /** Whose requests a version holds by itself: its own held session's, or those of the sources seen before it. */
  #theirs(project: Project, version: Version): Who[] {
    if (version.sessionId) {
      const source = this.#source(version.sessionId);
      return source && source.since <= version.createdAt ? source.people : [];
    }
    return Object.values(project.sources).flatMap((s) => (s.since <= version.createdAt ? s.people : []));
  }

  /** The project with every version made since it was last looked at folded into its hold. */
  #fold(lane: Lane): Project {
    const project = this.#project(lane.id);
    const versions = this.store.state.laneVersions[lane.id] ?? [];
    const newest = versions.at(-1);
    if (!newest || newest === project.upTo) return project;
    for (const id of versions.slice(versions.indexOf(project.upTo ?? '') + 1)) {
      const version = this.store.state.versions[id];
      if (!version || version.createdAt <= (project.settledAt ?? 0)) continue;
      const theirs = this.#theirs(project, version);
      if (!theirs.length && !project.held) continue;
      // Held, or after a held one: it carries everything before it since the last yes.
      const held: Held = project.held ?? { people: [], answer: 'waiting' };
      project.held = { ...held, people: unique([...held.people, ...theirs]), ...(project.held && !theirs.length ? { mine: true as const } : {}) };
    }
    project.upTo = newest;
    this.#save(lane.id, project);
    return project;
  }

  /** People a held turn's edit git cannot see, or a pick, made the newest version theirs. */
  #mark(lane: Lane, people: Who[]): void {
    const project = this.#fold(lane);
    const held: Held = project.held ?? { people: [], answer: 'waiting' };
    project.held = { ...held, people: unique([...held.people, ...people]) };
    this.#save(lane.id, project);
    this.#stop(lane);
    this.ask(lane);
  }

  /** Everyone whose request is in the project's newest version; empty when it is not held. */
  heldFor(lane: Lane): Who[] {
    return this.#fold(lane).held?.people ?? [];
  }

  /** This Mac's own running turns. Turn ops for its lanes come only from itself (devices.ts leaves out the room's). */
  #running(): { sessionId: string; turnId: Id; laneId: Id; agent: 'claude' | 'codex' }[] {
    const state = this.store.state;
    return Object.entries(state.running).flatMap(([sessionId, turnId]) => {
      const turn = state.turns[turnId];
      return turn && turn.endedAt === undefined && this.#local(turn.laneId)?.id === turn.laneId ? [{ sessionId, turnId, laneId: turn.laneId, agent: turn.agent === 'codex' || sessionId.startsWith('codex:') ? 'codex' as const : 'claude' as const }] : [];
    });
  }

  /** A held source's turn that is running on this project, or one seen here that is running anywhere. */
  #working(lane: Lane): { people: Who[]; agent: 'claude' | 'codex'; turnId: Id } | undefined {
    const project = this.#project(lane.id);
    let found: { people: Who[]; agent: 'claude' | 'codex'; turnId: Id } | undefined;
    for (const turn of this.#running()) {
      const seen = project.sources[turn.sessionId]?.people ?? (turn.laneId === lane.id ? this.#source(turn.sessionId)?.people : undefined);
      if (seen?.length) found = { people: unique([...(found?.people ?? []), ...seen]), agent: found?.agent ?? turn.agent, turnId: found?.turnId ?? turn.turnId };
    }
    return found;
  }

  // The gate

  /**
   * Whether the lane's code may run now: build, capture, start or reload its preview, show it live. Undefined when it
   * may; else why not, with the card on the canvas made sure of and what runs there stopped. Every path that runs
   * project code asks this.
   */
  mayRun(lane: Lane): Wait | undefined {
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
    const held = this.#fold(lane).held;
    if (!held) return undefined;
    this.#stop(lane);
    this.ask(lane);
    return { kind: 'held', people: held.people, answer: held.answer };
  }

  /** Stops what runs the lane's code for the hold, remembering to start its preview again with the build a yes lets through. */
  #stop(lane: Lane): void {
    if (!this.#options.stopPreview(lane)) return;
    const project = this.#project(lane.id);
    project.preview = true;
    this.#save(lane.id, project);
  }

  /** The card for the lane's newest version, when it needs one and the canvas does not show it yet. */
  ask(lane: Lane): void {
    const state = this.store.state;
    const newest = state.laneVersions[lane.id]?.at(-1);
    if (!newest) return;
    const held = this.#fold(lane).held;
    const first = this.lanes.newCheckout(lane.id) !== undefined;
    const card = state.runs?.[lane.id];
    if (!held) {
      if (!first || (runOpen(card) && card.versionId === newest && (card.by.id === NEW_CHECKOUT_BY || card.firstBuild))) return;
      this.store.append(system, { type: 'run.waiting', laneId: lane.id, versionId: newest, by: { id: NEW_CHECKOUT_BY, name: lane.title } });
      return;
    }
    const no = held.answer === 'no';
    const shows = card && card.versionId === newest && card.by.id !== NEW_CHECKOUT_BY && names(card, held.people) && !!card.mine === !!held.mine && !!card.firstBuild === first && (no ? runDeclined(card) : runOpen(card));
    if (shows) return;
    this.store.append(system, {
      type: 'run.waiting', laneId: lane.id, versionId: newest, ...named(held.people),
      ...(first ? { firstBuild: true as const } : {}), ...(held.mine ? { mine: true as const } : {}), ...(no ? { declined: held.by ?? lane.owner } : {}),
    });
  }

  /** A new worktree's first build was asked for: the card for it, with a hold in it on the same card. */
  askCheckout(lane: Lane): void {
    this.ask(lane);
  }

  // Takes

  /**
   * Whether a take's build waits: the takes were asked for by someone below level 3, or the gate stops its project
   * (a first build, a held turn running, a hold). Then the card names them all and `build` runs on the owner's yes.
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
   * Someone picks a take: its change comes into the project as a version of its own. Picked by someone below level 3,
   * that version is held in their name, unless the owner said yes to that take's card.
   */
  picking(lane: Lane, person: Id, takeId: Id): void {
    if (!this.restricted(lane, person)) return;
    const card = this.store.state.runs?.[takeId];
    if (card?.allowedAt !== undefined && ownsLane(lane, card.allowedBy ?? '', this.lanes.here)) return;
    this.hold(lane.id, { id: person, name: this.#nameOf(person) });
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
    if (entry.room !== undefined && op.type !== 'run.allowed' && op.type !== 'run.declined') return;
    switch (op.type) {
      case 'comment.delivered': {
        const comment = this.store.state.comments[op.commentId];
        const lane = this.#local(this.store.state.threads[comment?.threadId ?? '']?.anchor.laneId);
        const by = lane && comment ? this.restrictedAuthors(lane, [comment]) : [];
        if (lane && by.length) this.hold(lane.id, by, op.sessionId);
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
        if (this.#fold(lane).held) { this.#stop(lane); this.ask(lane); }
        return;
      }
      case 'turn.ended': {
        const lane = this.#local(op.laneId);
        if (!lane) return;
        // A held turn that reported edits and left no version changed something git does not show (an ignored file, a
        // stash, another branch): the newest version is marked theirs and asks again.
        const source = this.#source(op.sessionId);
        const turn = Object.values(this.store.state.turns).findLast((t) => t.sessionId === op.sessionId && t.laneId === lane.id);
        if (source && !op.versionId && this.store.state.laneVersions[lane.id]?.length && (turn?.touched.length ?? 0) > 0) this.#mark(lane, source.people);
        // What the held turn left in the working copy that it did not make itself (a shell write it found there) is a
        // version now, so its card shows at once rather than at the next build.
        else if (source && !op.versionId) try { this.lanes.syncVersion(lane); } catch { /* Made at the next build. */ }
        // A yes that waited for a turn builds now, if nothing else holds it; so does a take's.
        for (const other of this.#lanes()) if (this.#project(other.id).run) this.#tryRun(other);
        for (const [takeId, take] of this.#takes) {
          const of = this.#local(takeId);
          if (take.queued && of) this.#runTake(of, takeId);
        }
        return;
      }
      case 'run.allowed':
        return this.#yes(entry, op.laneId, op.versionId, op.firstBuild === true);
      case 'run.declined':
        return this.#no(entry, op.laneId, op.versionId);
      default:
        return;
    }
  }

  /** The owner's yes on a card, as the log took it (state.ts checks who and the signature; devices.ts the room's copies). */
  #yes(entry: LogEntry, laneId: Id, versionId: Id, firstOnly: boolean): void {
    const lane = this.#local(laneId);
    const card = this.store.state.runs?.[laneId];
    if (!lane || entry.actor.kind !== 'person' || !ownsLane(lane, entry.actor.id, this.lanes.here)) return;
    if (!card || card.versionId !== versionId) return;
    // The first build alone: the change's own question stays as it was.
    if (firstOnly && card.firstAllowedAt === entry.at) {
      if (this.lanes.newCheckout(lane.id) !== undefined) this.lanes.checkoutAllowed(lane.id);
      return this.ask(lane);
    }
    if (card.allowedAt !== entry.at || card.allowedBy !== entry.actor.id) return;
    const showedFirst = card.firstBuild === true || card.by.id === NEW_CHECKOUT_BY;
    if (showedFirst && this.lanes.newCheckout(lane.id) !== undefined) this.lanes.checkoutAllowed(lane.id);
    if (laneId !== lane.id) return this.#runTake(lane, laneId);
    // A yes builds the version it named: the working copy as it is now is made a version first, and a newer one asks.
    try { this.lanes.syncVersion(lane); } catch { /* Judged on the newest version known. */ }
    if (versionId !== this.store.state.laneVersions[lane.id]?.at(-1)) return this.ask(lane);
    const project = this.#fold(lane);
    if (project.held) {
      if (project.held.answer === 'no') this.#tell(lane, project.held.people, project, `${entry.actor.name} said yes after all, so this change is being built.`, 'done');
      // Settled: everything in it is answered. A source running now is still at work: it counts from now.
      const running = new Set(this.#running().map((t) => t.sessionId));
      project.sources = Object.fromEntries(Object.entries(project.sources).filter(([session]) => running.has(session)).map(([session, source]) => [session, { ...source, since: entry.at }]));
      delete project.held;
      project.settledAt = entry.at;
      // The hold the older Avec kept is answered too.
      if (this.store.meta(`run-hold:${lane.id}`) !== undefined) this.store.setMeta(`run-hold:${lane.id}`, 'null');
    }
    project.run = true;
    this.#save(lane.id, project);
    this.#tryRun(lane);
  }

  /** The owner's no: the change stays unbuilt, on this version and every later one, and whoever asked is told. */
  #no(entry: LogEntry, laneId: Id, versionId: Id): void {
    const lane = this.#local(laneId);
    const card = this.store.state.runs?.[laneId];
    if (!lane || lane.id !== laneId || entry.actor.kind !== 'person' || !ownsLane(lane, entry.actor.id, this.lanes.here)) return;
    if (!card || card.versionId !== versionId || card.declinedAt !== entry.at || card.declinedBy !== entry.actor.id) return;
    try { this.lanes.syncVersion(lane); } catch { /* Judged on the newest version known. */ }
    if (versionId !== this.store.state.laneVersions[lane.id]?.at(-1)) return this.ask(lane);
    const project = this.#fold(lane);
    if (!project.held) return;
    project.held = { ...project.held, answer: 'no', by: entry.actor.id };
    delete project.run;
    this.#save(lane.id, project);
    this.#stop(lane);
    this.#tell(lane, project.held.people, project, `${entry.actor.name} said no to building this change, so it stays unbuilt.`, 'not_done');
  }

  /** Builds what a yes let through, once the gate allows it; a newer held version keeps it waiting for its own yes. */
  #tryRun(lane: Lane): void {
    if (!this.#project(lane.id).run) return;
    const wait = this.mayRun(lane);
    if (wait?.kind === 'working') {
      // The card says so while that very turn runs: "Building when Claude finishes".
      const turn = this.#working(lane);
      const card = this.store.state.runs?.[lane.id];
      if (turn && card?.allowedAt !== undefined && card.queuedTurn !== turn.turnId) this.store.append(system, { type: 'run.queued', laneId: lane.id, versionId: card.versionId, turnId: turn.turnId });
      return;
    }
    const project = this.#project(lane.id);
    const preview = project.preview === true;
    delete project.run;
    if (!wait) delete project.preview;
    this.#save(lane.id, project);
    if (!wait) this.#options.run(lane, preview);
  }

  /** One line from the agent in every thread on this Mac whose words the held change was made from. */
  #tell(lane: Lane, people: Who[], project: Project, text: string, status: 'done' | 'not_done'): void {
    const ids = new Set(people.map((p) => p.id));
    const state = this.store.state;
    const sessions = new Set(Object.keys(project.sources));
    const since = Math.min(...Object.values(project.sources).map((s) => s.since), project.settledAt ?? Date.now(), Date.now()) - 60_000;
    const threads = new Set<Id>();
    for (const [commentId, delivered] of Object.entries(state.delivered)) {
      const comment = state.comments[commentId];
      if (!comment || comment.author.kind !== 'person' || !ids.has(judgedAs(comment.author)!) || delivered.at < since) continue;
      if (sessions.has(delivered.sessionId) || state.threads[comment.threadId]?.anchor.laneId === lane.id) threads.add(comment.threadId);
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

function read<T>(text: string | undefined): T | undefined {
  try {
    return (JSON.parse(text ?? 'null') as T | null) ?? undefined;
  } catch {
    return undefined;
  }
}
