// The Mac's side of a shared canvas. The daemon dials out to the canvas's room and keeps two things going:
// its own entries go up, with the pictures they name sent first, and everyone else's come down.
//
// Nothing here makes the daemon wait. The local log is written first, as always; this follows behind it, and
// catches up after the Mac has been asleep or offline. Nothing on the Mac listens for the room: it only dials out.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Sharp } from 'sharp';
import { WebSocket } from 'ws';
import { avecVersion, forShare, framesOf, maySeeChat, own, parseServerMessage, progressOf, repoHeader, thumbnailWidths, type ClientMessage, type LogEntry } from '@avec/protocol';
import { thisInstall } from './update.ts';
import { projectOp } from './share-scope.ts';
import { headCommit, mergeBase, repoAllClaim, repoClaim } from './git.ts';
import { OWNER_CONFLICT, OWNER_FIRST, ownerProblem, type Lanes, type MacPerson, type OwnerConflict } from './lanes.ts';
import type { Chats } from './chat.ts';
import type { Conversations } from './conversations.ts';
import type { Store } from './store.ts';
import { guarded } from './guard.ts';

export interface ShareConfig {
  /** Where the rooms are, e.g. `https://avec.dev`. */
  url: string;
  canvasId: string;
  /** Only this local project is shared. Absent only in legacy configurations. */
  laneId?: string;
  paused?: boolean;
  /**
   * Whether the project's worktree lanes go to its canvas with it, as lanes of it (`sharesWorktrees`). Absent: they
   * do. `false`: only through a link of their own, from each worktree's Share pane (as before 0.5.5).
   */
  shareWorktrees?: boolean;
  /**
   * The worktree lanes its owner added one by one, through this same link and host: with `shareWorktrees` off, or ones
   * shared to another canvas before (share.ts `heldBack`).
   */
  worktrees?: string[];
  /** Projects this link carried before (a bare layout's project retired, its eldest lane the project now): their records still go up. */
  formerly?: string[];
  /** This Mac's own name in the room. */
  host: string;
  /** This Mac's secret, handed over once when its owner linked it (`avec share`). It never leaves this Mac. */
  token?: string;
  /** Development only, against `wrangler dev` on this machine. Sign-in replaces it. */
  dev?: { secret: string; owner: { id: string; name: string } };
}

/** Reads `share.json` from the daemon's folder, when this Mac shares a canvas. */
export function readShareConfig(home: string): ShareConfig | undefined {
  const file = join(home, 'share.json');
  if (!existsSync(file)) return undefined;
  try {
    const c = JSON.parse(readFileSync(file, 'utf8')) as ShareConfig;
    return typeof c.url === 'string' && typeof c.canvasId === 'string' && typeof c.host === 'string' ? c : undefined;
  } catch {
    return undefined;
  }
}

const run = promisify(execFile);

export interface ShareStatus {
  connected: boolean;
  /** This log's number of the last own entry sent up. */
  sent: number;
  /** The room's number of the last entry copied down. */
  have: number;
  /** Pictures sent since the daemon started. */
  pictures: number;
  syncing: boolean;
  problem?: string;
  /** The room named another owner for this Mac than the first room did: its owner may say it is theirs (`/owner/reset`). */
  ownerConflict?: OwnerConflict;
  /** Stopped to wait for its owner's choice: said on any page, without whom the room names. */
  ownerWaiting?: true;
  /** Asking the room whom this Mac is linked for, before it joins. */
  checking?: true;
  /** Stopped: this project is another repository than the one its canvas holds. It goes to a canvas of its own. */
  repoOther?: true;
  /** Joined before, now on a branch of another history: held until it is back, never sent to a canvas of its own. */
  repoHeld?: true;
  /** The last entry of this Mac's log the room turned down, and why. */
  refused?: { seq: number; reason: string; at: number };
}

/** Said when the room says this Mac's link no longer stands. */
export const LINK_REVOKED = 'This Mac’s link to the canvas was revoked, so it shares nothing there now. Share the project again to link it.';
/** Said when the room says this project is another repository than the one its canvas holds. */
export const REPO_OTHER = 'This project is another repository than the one this canvas holds, so it was not shared there. Share it to a canvas of its own.';

/** Said while a project's checkout is a branch of another history than its canvas holds (gh-pages, docs): held, not stopped. */
export const REPO_HELD = 'This branch has another history than the canvas’s project. Sharing carries on when the project is back on a branch of it.';

/** What `Share.fromRoom` may ask the room for. */
export const FROM_ROOM = /^(images|details)\/[0-9a-f]{32}(\?host=host_[A-Za-z0-9]{3,40})?$/;

/** The full-size copy of a picture the room keeps: what another Mac compares its own stills with (compare.ts). */
export function roomCopy(picture: Sharp, width: number): Promise<Buffer> {
  return picture.resize({ width: Math.min(width || 16383, 16383), height: 16383, fit: 'inside', withoutEnlargement: true }).webp({ quality: 90, effort: 4 }).toBuffer();
}

/** Whether a project's share carries all its worktree lanes: the one place the setting is read. On unless set off. */
/**
 * A lane moving over to a project's link from one of its own to the same canvas: `due` (its record to go up), `sent`
 * (entry `local`, waiting for the room), `parked` (turned down for a day: `reason`, until its owner tries again),
 * `done` (on this link). `tries` and `next`: the room turned it down so often, and when to try again.
 */
export type Handover = { s: 'due' | 'sent' | 'parked' | 'done'; since: number; local?: number; tries?: number; next?: number; reason?: string; from?: number; replayed?: number };

export function sharesWorktrees(config: ShareConfig): boolean {
  return !!config.laneId && config.shareWorktrees !== false;
}
/**
 * Whether a project's share carries this worktree lane of it: all of them by default, or with the setting off the ones
 * its owner added. Always through the project's one link: one host for this Mac on a canvas, never a second.
 */
export function carriesWorktree(config: ShareConfig, laneId: string): boolean {
  return sharesWorktrees(config) || (!!config.laneId && !!config.worktrees?.includes(laneId));
}

export class Share {
  readonly config: ShareConfig;
  #store: Store;
  #lanes: Lanes;
  #ws: WebSocket | undefined;
  #stopped = false;
  #sent = 0;
  #welcomed = false;
  #pumping = false;
  #again = false;
  #retry = 1000;
  #timers = new Set<NodeJS.Timeout>();
  #uploaded = new Set<string>();
  #pictures = 0;
  #problem: string | undefined;
  #refused: { seq: number; reason: string; at: number } | undefined;
  #unsubscribe: (() => void)[] = [];
  /** How many of this log's entries go up in one message. */
  batch = 50;

  #localOwner: string;
  #removed = new Map<string, string>();
  /**
   * Whether a lane is shared: the project the owner shared and the worktree lanes it carries (`#member`; all of them
   * by default, as Jip decided, or with `shareWorktrees` off the ones its owner added). With an older share that names
   * no project, every lane except worktree lanes. Levels are the same for all of them: this Mac's, under its one name
   * on the canvas (permissions.ts `hostOf`), so a worktree's chat is reached exactly as the project's is.
   */
  includes(laneId: string): boolean {
    if (this.config.laneId) return (this.config.laneId === laneId || this.#member(laneId)) && !this.#moving(laneId) || !!this.config.formerly?.includes(laneId);
    return !own(this.#store.state.lanes, laneId)?.project;
  }
  /**
   * A worktree lane this share carries with its project: one of this Mac's own, under the shared project, carried by
   * the setting or added by its owner (`carriesWorktree`), on the project's history (`#onHistory`), and not held back
   * (`heldBack`: moving over from a link of its own until the room has handed it over, or shared to another canvas
   * before until its owner adds it). Retired ones too, so their leaving goes up. Never another project's lane,
   * another Mac's, or a second clone (its own project). Kept a few seconds, and afresh after any lane or version
   * changes: asked for every entry, it reads nothing from disk then.
   */
  #member(laneId: string): boolean {
    const cached = this.#members.get(laneId);
    if (cached && Date.now() - cached.at < 5_000) return cached.is;
    const lane = own(this.#store.state.lanes, laneId);
    const added = !!this.config.worktrees?.includes(laneId);
    const held = lane ? this.heldBack(laneId) : undefined;
    const is = !!lane && !!this.config.laneId && lane.project === this.config.laneId && this.#lanes.isLocal(lane) && carriesWorktree(this.config, laneId)
      && held !== 'moving' && (held !== 'elsewhere' || added) && this.#onHistory(lane);
    this.#members.set(laneId, { is, at: Date.now() });
    return is;
  }
  #members = new Map<string, { is: boolean; at: number }>();
  /** Asks again who is carried: after the daemon changed what holds a lane back. */
  refresh(): void { this.#members.clear(); this.#movingNow.clear(); void this.#pump(); }
  /**
   * Set by the daemon: why a worktree lane is held back from its project's canvas. `moving`: it had a link of its own
   * to this canvas, closed now, and the room has not handed the lane to the project's link yet. `elsewhere`: it was
   * shared to another canvas, so it comes here only once its owner adds it, and from then on.
   */
  heldBack: (laneId: string) => 'moving' | 'elsewhere' | undefined = () => undefined;
  /**
   * Whether a carried worktree is on its project's history: one on an unrelated branch (gh-pages, an orphan) is held,
   * that lane alone, as the project itself would be (`REPO_HELD`). Its folder gone (retired), it is: its leaving goes up.
   */
  #onHistory(lane: { repoRoot: string; retiredAt?: number }): boolean {
    if (lane.retiredAt || !existsSync(lane.repoRoot)) return true;
    const project = own(this.#store.state.lanes, this.config.laneId ?? '');
    const mine = headCommit(lane.repoRoot), theirs = project ? headCommit(project.repoRoot) : undefined;
    if (!mine || !theirs || mine === theirs) return !!mine || !theirs;
    try { return !!mergeBase(lane.repoRoot, mine, theirs); } catch { return false; }
  }
  /** The worktree lanes this share carries now: not one still moving over to it (`handover`). */
  members(): string[] {
    return Object.values(this.#store.state.lanes).filter((l) => this.#member(l.id) && !this.#moving(l.id)).map((l) => l.id);
  }
  #remember(entry: LogEntry): void {
    if (entry.op.type === 'stroke.added') this.#removed.set(entry.op.stroke.id, entry.op.stroke.anchor.laneId);
    if (entry.op.type === 'media.added') this.#removed.set(entry.op.media.id, entry.op.media.laneId);
  }
  /** Lanes' conversations, for people on the shared canvas who may see them. */
  #chats: Chats | undefined;
  /** Someone on the canvas has these pictures of a lane in view (`from`: their connection). */
  onInView?: (laneId: string, from: string, keys: string[]) => void;
  /** The room's welcome was refused (another owner, or a name another canvas gives this Mac): this share stopped. */
  onRefused?: (why: string) => void;
  get stopped(): boolean { return this.#stopped; }
  #chatStops = new Map<string, () => void>();
  #conversations?: Conversations;
  #conversationStops: (() => void)[] = [];

  /** `localOwner` is the id this Mac's own page gives its owner. */
  constructor(store: Store, lanes: Lanes, config: ShareConfig, localOwner = 'p_local', chats?: Chats, conversations?: Conversations) {
    this.#store = store;
    this.#lanes = lanes;
    this.config = config;
    this.#localOwner = localOwner;
    this.#chats = chats;
    this.#conversations = conversations;
  }

  get status(): ShareStatus {
    return { syncing: this.#pumping || this.#sent < this.#store.state.seq, connected: this.#welcomed, sent: this.#sent, have: this.#store.roomHeadOf(this.config.canvasId), pictures: this.#pictures, ...(this.#problem ? { problem: this.#problem } : {}), ...(this.#conflict() ? { ownerConflict: this.#conflict() } : {}), ...(this.#conflict() || this.#ownerHeld() ? { ownerWaiting: true as const } : {}), ...(this.#checking && !this.#stopped ? { checking: true as const } : {}), ...(this.#problem === REPO_OTHER ? { repoOther: true as const } : {}), ...(this.#problem === REPO_HELD ? { repoHeld: true as const } : {}), ...(this.#refused ? { refused: this.#refused } : {}) };
  }


  /** Stopped to wait for its owner's choice. */
  #ownerHeld(): boolean {
    return this.#stopped && (this.#problem === OWNER_FIRST || this.#problem === OWNER_CONFLICT);
  }

  /**
   * Stopped to wait for its owner's choice, though nothing waits any more (the choice was made or dropped elsewhere):
   * started again, it asks the room afresh and waits again only if the room still names someone else.
   */
  get ownerStale(): boolean {
    return this.#ownerHeld() && !this.#conflict();
  }

  /** Who says this Mac is theirs, while its owner has not chosen: this share waits for that choice. */
  /** Asking the room whom this Mac is linked for, before joining: said as that, not as a connection problem. */
  #checking = false;

  #conflict(): OwnerConflict | undefined {
    return this.#lanes.ownerConflictIn(this.config.canvasId);
  }

  start(): void {
    // Two accounts say this Mac is theirs, from before a restart: nothing dials until its owner chooses.
    const conflict = this.#conflict();
    if (conflict) { this.#stopped = true; this.#problem = ownerProblem(conflict); return; }
    for (const entry of this.#store.since(0)) this.#remember(entry);
    this.#unsubscribe.push(this.#store.subscribe(entry => {
      this.#remember(entry);
      // A lane came, went, moved or has a new version (its HEAD may be on another history now): who is carried, afresh.
      if (entry.op.type === 'lane.registered' || entry.op.type === 'version.created') this.#members.clear();
      void this.#pump();
    }));
    this.#unsubscribe.push(this.#lanes.onListening((lanes) => this.#say({ t: 'listening', lanes: lanes.filter(id => this.includes(id)) })));
    this.#unsubscribe.push(this.#store.onProgress(() => this.#sayProgress()));
    // Pictures that stepped aside before a restart are tried again.
    try {
      for (const hash of JSON.parse(this.#store.meta(`share-aside:${this.config.canvasId}`) ?? '[]') as string[]) if (typeof hash === 'string') this.#stepAside.add(hash);
    } catch { /* None kept. */ }
    if (this.#stepAside.size) this.#asideLater();
    // Who the room links this Mac for, asked over plain HTTP before joining it: a Mac whose owner has not said yes to
    // that person never opens the room's socket, so nothing comes down, nothing goes up, and no member sees it online.
    if (this.config.dev) return this.#connect();
    this.#checking = true;
    void this.#gated().then((go) => { this.#checking = false; if (go) this.#connect(); });
  }

  /** How often a share looks whether its project's HEAD moved: held, to ask again; welcomed, to check it still belongs. */
  headPollMs = 2000;

  /** What the room said of this project's repository at the last ask, and whether the project is related all the same. */
  #verdict: 'same' | 'open' | 'other' | 'unproven' | undefined;
  #related = false;
  /** This Mac could not read its branches and tags in time: it cannot tell whether the project is related, so it holds. */
  #allUnknown = false;
  /** The one watch or hold loop that runs: each new one makes any older one stop at its next tick. */
  #loop = 0;
  /** Held on a branch of another history: nothing dials until the room says 'same' again. */
  #held = false;
  /** A gate in flight: the HEAD watch does not start another. */
  #gating = false;

  /** Whether the Broadcast (the simulator's stream) may run: only while the room has welcomed this share. */
  onLive?: (live: boolean) => void;
  #setWelcomed(live: boolean): void {
    if (this.#welcomed === live) return;
    this.#welcomed = live;
    this.onLive?.(live);
  }

  /** The gate says no for good: everything this share keeps running stops, and it says why. */
  #refuse(why: string): false {
    this.stop();
    this.#problem = why;
    this.onRefused?.(why);
    return false;
  }

  #head(): string | undefined {
    const lane = this.config.laneId ? own(this.#store.state.lanes, this.config.laneId) : undefined;
    return lane ? headCommit(lane.repoRoot) : undefined;
  }

  /**
   * Held on a branch of another history: the line to the room closes (nothing forwards, streams or uploads), nothing
   * dials, and the room is asked again once the project's HEAD moves or the redial wait has passed.
   */
  #holdForHistory(): void {
    this.#held = true;
    this.#problem = REPO_HELD;
    this.#setWelcomed(false);
    this.#ws?.terminate();
    const head = this.#head();
    const since = Date.now(), wait = this.#retry;
    this.#retry = Math.min(this.#retry * 2, 30_000);
    const loop = ++this.#loop;
    const look = () => {
      if (this.#stopped || !this.#held || loop !== this.#loop) return;
      if (this.#head() !== head || Date.now() - since >= wait) void this.#gated().then((go) => { if (go) this.#connect(); });
      else this.#later(this.headPollMs, look);
    };
    this.#later(this.headPollMs, look);
  }

  /** While welcomed: a HEAD that moved is asked about at once (at most once a poll), not at the next dropped line. */
  #watchHead(): void {
    let head = this.#head();
    const loop = ++this.#loop;
    const look = () => {
      if (this.#stopped || !this.#welcomed || loop !== this.#loop) return;
      const now = this.#head();
      if (now !== head && !this.#gating) {
        head = now;
        // Still welcomed and still allowed: nothing to do. Otherwise the gate has held or stopped it.
        void this.#gated();
      }
      this.#later(this.headPollMs, look);
    };
    this.#later(this.headPollMs, look);
  }

  async #gated(): Promise<boolean> {
    this.#gating = true;
    try { return await this.#gate(); } finally { this.#gating = false; }
  }

  /**
   * Asks the room before each dial (the first, and every one after a dropped line) and whenever a welcomed share's
   * HEAD moves: whether the link still stands, the canvas still holds this project's repository and its owner is still
   * the person this Mac's owner said yes to. True: dial (or stay). A room that cannot be asked (slow, offline, older),
   * or a repository git cannot prove, is no reason to stop people sharing: then it dials. A held share is the
   * exception: it stays held until the room says 'same'.
   */
  async #gate(): Promise<boolean> {
    const found = await this.askOwner();
    // Stopped meanwhile (shared no more, or the owner stopped it): it says nothing and dials nothing.
    if (this.#stopped) return false;
    // The link no longer stands: nothing to dial, and nothing to retry until the project is shared again.
    if (found === 'revoked') {
      this.#lanes.keepOwner(this.config.canvasId);
      return this.#refuse(LINK_REVOKED);
    }
    // Another repository than the one the canvas holds. The project is still this canvas's when one of its branches
    // or tags shares a root with it (a gh-pages checkout): held, and asked again. Otherwise the canvas is not this
    // project's: nothing of it goes there.
    if (this.#verdict === 'other') {
      // Not related, as proven by a claim of its branches read whole. One git could not read in time proves nothing:
      // held, and asked again.
      if (!this.#related && !this.#allUnknown) return this.#refuse(REPO_OTHER);
      this.#holdForHistory();
      return false;
    }
    if (this.#held && this.#verdict !== 'same') { this.#holdForHistory(); return false; }
    this.#held = false;
    if (this.#problem === REPO_HELD) this.#problem = undefined;
    if (found && found.id !== this.#lanes.macOwner()) {
      this.#lanes.askOwner(this.config.canvasId, found);
      this.holdForOwner();
      return false;
    }
    return true;
  }

  /**
   * Who the room says this Mac is linked for, with their checked email: 'revoked' when the link no longer stands,
   * undefined when the room cannot be asked (an older room, no network): the welcome checks again then.
   */
  async askOwner(): Promise<MacPerson | 'revoked' | undefined> {
    if (this.config.dev || !this.config.token) return undefined;
    this.#verdict = undefined;
    this.#related = false;
    this.#allUnknown = false;
    try {
      // With the project's repository: the room says whether its canvas holds that one (protocol repo.ts), and, for a
      // checkout of another history, whether any of the project's branches or tags is related to it.
      const lane = this.config.laneId ? own(this.#store.state.lanes, this.config.laneId) : undefined;
      const [claim, all] = lane ? await Promise.all([repoClaim(lane.repoRoot), repoAllClaim(lane.repoRoot)]) : [undefined, undefined];
      const headers: Record<string, string> = { authorization: `Bearer ${this.config.token}`, ...(claim ? { 'x-avec-repo': repoHeader(claim) } : {}), ...(all ? { 'x-avec-repo-all': repoHeader(all) } : {}), ...(lane ? { 'x-avec-project': encodeURIComponent(lane.title).slice(0, 240) } : {}) };
      const res = await fetch(`${new URL(this.config.url).origin}/api/host/owner`, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (res.status === 401) return 'revoked';
      if (!res.ok) return undefined;
      const body = await res.json() as { canvas?: unknown; owner?: { id?: unknown; name?: unknown; email?: unknown }; repo?: unknown; related?: unknown };
      if (body.canvas !== this.config.canvasId || typeof body.owner?.id !== 'string' || typeof body.owner.name !== 'string') return undefined;
      this.#verdict = body.repo === 'same' || body.repo === 'open' || body.repo === 'other' || body.repo === 'unproven' ? body.repo : undefined;
      this.#related = body.related === true;
      this.#allUnknown = !!lane && all?.unknown === true;
      return { id: body.owner.id, name: body.owner.name.slice(0, 80), ...(typeof body.owner.email === 'string' && body.owner.email ? { email: body.owner.email.slice(0, 200) } : {}) };
    } catch { return undefined; }
  }

  /** This Mac's owner changed and this canvas's room named someone else: stop now, until the owner chooses. */
  holdForOwner(): void {
    const conflict = this.#conflict();
    if (!conflict || this.#stopped) return;
    this.stop();
    this.#setWelcomed(false);
    this.#problem = ownerProblem(conflict);
    this.onRefused?.(this.#problem);
  }

  stop(): void {
    this.#stopped = true;
    this.#setWelcomed(false);
    for (const off of this.#unsubscribe) off();
    for (const timer of this.#timers) clearTimeout(timer);
    clearTimeout(this.#handoverTimer); this.#handoverTimer = undefined;
    for (const stop of this.#chatStops.values()) stop();
    this.#chatStops.clear();
    for (const off of this.#conversationStops) off();
    this.#conversationStops = [];
    this.#ws?.terminate();
  }

  /**
   * Something the room keeps for the canvas, as this Mac may read it: another Mac's picture (`images/<hash>?host=`) or
   * a still's details. Undefined when it is not there or the room cannot be reached; never more than `limit` bytes.
   */
  async fromRoom(path: string, limit = 12_000_000): Promise<Buffer | undefined> {
    // A picture or a still's details by hash, of one host at most: nothing else of the room's goes out with this
    // Mac's token, whatever a lane or a still in the log says.
    if (!FROM_ROOM.test(path)) return undefined;
    try {
      const response = await fetch(`${this.config.url}/c/${encodeURIComponent(this.config.canvasId)}/${path}`, { headers: this.#headers(), signal: AbortSignal.timeout(30_000), redirect: 'error' });
      if (!response.ok || !response.body) return undefined;
      if (Number(response.headers.get('content-length') ?? 0) > limit) return undefined;
      // Read up to the limit and no further, whatever the length said.
      const parts: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > limit) return undefined;
        parts.push(Buffer.from(chunk));
      }
      return Buffer.concat(parts);
    } catch {
      return undefined;
    }
  }

  #headers(): Record<string, string> {
    const { dev, host, token } = this.config;
    if (token) return { authorization: `Bearer ${token}` };
    if (!dev) return {};
    return { authorization: `Bearer ${dev.secret}`, 'x-avec-host': host, 'x-avec-owner': encodeURIComponent(JSON.stringify(dev.owner)) };
  }

  #later(ms: number, job: () => void): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      job();
    }, ms);
    timer.unref();
    this.#timers.add(timer);
  }

  #say(message: ClientMessage): void {
    if (this.#welcomed && this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
  }

  #workStatus = false;
  #connect(): void {
    if (this.#stopped) return;
    // One line at a time: two gates that both let it dial leave no orphan socket behind.
    this.#ws?.terminate();
    const { url, canvasId } = this.config;
    const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/c/${canvasId}/host`, { headers: this.#headers() });
    this.#ws = ws;
    this.#setWelcomed(false);
    let alive = true;
    const beat = setInterval(guarded('the room beat', () => {
      // The room answers "ping" without waking. No answer since the last one means the line is dead.
      if (!alive) return void ws.terminate();
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }), 30_000);
    beat.unref();
    // Between a hello and its welcome, entries are left alone: the catch-up after the welcome holds every one the
    // room had when it answered, and copying one down early would move this Mac's place past the rest.
    let hello = false;
    // With this Mac's Avec version, so its person's page can say when it is behind the newest release.
    const version = ownVersion();
    const sayHello = (have: number) => { hello = true; ws.send(JSON.stringify({ t: 'host', canvasId, have, ...(version ? { version } : {}) } satisfies ClientMessage)); };
    ws.on('open', () => sayHello(this.#store.roomHeadOf(canvasId)));
    ws.on('message', guarded('a message from the room', (raw) => {
      alive = true;
      // Stopped (refused, or waiting for its owner's yes), or an older socket: nothing of it is taken.
      if (this.#stopped || this.#ws !== ws) return;
      const text = String(raw);
      if (text === 'pong') return;
      const message = parseServerMessage(text);
      if (!message) return;
      if (message.t === 'welcome') {
        // A different room than last time: say hello again, having nothing of it yet.
        if (message.logId && this.#store.enterRoom(message.logId, canvasId)) { this.#store.forgetStillsUp(canvasId); return void sayHello(0); }
        hello = false;
        // Which Mac the room takes this for, and who its owner is there. Remembered, so the owner's own
        // comments on the shared canvas are known as theirs even after a restart with no network.
        // Who this Mac is in this room, and who owns the canvas: they may tidy this Mac's threads here too, checked by
        // the room's own rule.
        const wrong = message.you ? this.#lanes.knowRoom(canvasId, message.you, this.#localOwner) : undefined;
        if (wrong) {
          console.error(`${new Date().toISOString()} ${wrong}`);
          this.stop();
          this.#setWelcomed(false);
          this.#problem = wrong;
          this.onRefused?.(wrong);
          return;
        }
        this.#workStatus = message.workStatus === true;
        // Where to carry on: the entry of this log the room's count for this Mac stands for.
        this.#sent = this.#store.localFor(canvasId, message.yours ?? 0, this.config.host);
        // A handover record sent before the line dropped, its answer never seen: made again, to be sure.
        this.#handovers(message.yours ?? 0, new Map(), true);
        // What was on its way when the line dropped: what the room counted, it took; the rest goes again, and counts then.
        this.#taken(message.yours ?? 0, new Map());
        this.#inFlight.clear(); this.#onTheWay.clear();
        this.#outSent = 0; this.#acked = message.yours ?? 0;
        this.#replays(this.#acked, true);
        this.#setWelcomed(true);
        this.#watchHead();
        this.#retry = 1000;
        this.#problem = undefined;
        this.#say({ t: 'listening', lanes: this.#lanes.listening().filter(id => this.includes(id)) });
        this.#sayProgress();
        void this.#pump();
      } else if (message.t === 'forwarded') {
        const refusedHere = new Map((message.refused ?? []).map((r) => [r.seq, r.reason]));
        this.#taken(message.upTo, refusedHere);
        this.#acked = Math.max(this.#acked, message.upTo);
        this.#handovers(message.upTo, refusedHere);
        this.#replays(this.#acked);
        if (this.#recordWaits && this.#outSent <= this.#acked) { this.#recordWaits = false; void this.#pump(); }
        // The room turned something of ours down: said in the log here, with why, and kept for the status.
        for (const no of message.refused ?? []) {
          // By the room's count for this Mac: said here by this log's own number.
          const seq = this.#store.localFor(canvasId, no.seq, this.config.host);
          console.error(`${new Date().toISOString()} the room refused entry ${seq} of this Mac's log: ${no.reason}`);
          this.#refused = { seq, reason: no.reason, at: Date.now() };
        }
      } else if (message.t === 'entries') {
        if (hello) return;
        // Someone else's comment, another Mac's lane. Copying it down is what wakes this Mac's agent.
        for (const entry of message.entries) this.#store.copyDown(entry, canvasId);
      } else if (message.t === 'conversationWatch') {
        for (const off of this.#conversationStops) off();
        this.#conversationStops = message.watchers.filter(w => this.includes(w.target.laneId)).map((w) => this.#conversations?.watch(w.target, w.person.id, (update) => this.#say({ t: 'conversationItems', update, to: w.to })) ?? (() => {}));
      } else if (message.t === 'conversationCommand') {
        if (!this.includes(message.command.target.laneId)) return;
        void this.#conversations?.command(message.command, message.person).then((result) => this.#say({ t: 'conversationResult', result, to: message.to }));
      } else if (message.t === 'inViewHint') {
        // What someone on the canvas has in view: a hint for this Mac's drawing, nothing more. The room checked they
        // may comment; what is drawn is still only what the map and the gates allow.
        if (!this.includes(message.laneId)) return;
        this.onInView?.(message.laneId, message.from, message.keys.slice(0, 500));
      } else if (message.t === 'chatWant') {
        if (!this.includes(message.laneId)) return;
        // Someone opened a lane's conversation. The room checked who may; this Mac checks again before any of it leaves.
        const lane = own(this.#store.state.lanes, message.laneId);
        if (!this.#chats || !lane || !maySeeChat(this.#store.state, lane, message.person, this.#lanes.here)) return;
        this.#say({ t: 'chatItems', laneId: message.laneId, items: this.#chats.history(message.laneId), reset: true, to: message.to });
      } else if (message.t === 'chatWatch') {
        // Follow the lanes someone is watching, and only those.
        this.#chats?.watchOnly(message.lanes.filter(id => this.includes(id)), (laneId, u) => this.#say({ t: 'chatItems', laneId, items: u.items, ...(u.reset ? { reset: true } : {}) }), this.#chatStops);
      }
    }));
    ws.on('unexpected-response', (_request, response) => {
      this.#problem = response.statusCode === 401 ? 'The room did not accept this Mac. Share the canvas again.' : `The room answered ${response.statusCode}.`;
      ws.terminate();
    });
    ws.on('error', () => undefined); // A close always follows.
    ws.on('close', () => {
      for (const off of this.#conversationStops) off();
      this.#conversationStops = [];
      clearInterval(beat);
      if (this.#ws === ws) this.#setWelcomed(false);
      // Stopped, or held (it asks again by itself): no redial.
      if (this.#stopped || this.#held || this.#ws !== ws) return;
      this.#later(this.#retry, () => void this.#gated().then((go) => { if (go) this.#connect(); }));
      this.#retry = Math.min(this.#retry * 2, 30_000);
    });
  }

  /**
   * Puts the lane's app, as just built for the simulator, where other Macs on the canvas can pull it, and says so
   * in the log. The same build is not sent twice.
   */
  async publishBuild(laneId: string, versionId: string, app: string, bundleId: string): Promise<void> {
    // Only while the room has welcomed this share: not while it asks, is held or has stopped.
    if (this.#stopped || !this.#welcomed || !this.includes(laneId) || own(this.#store.state.builds, laneId)?.versionId === versionId) return;
    const dir = mkdtempSync(join(tmpdir(), 'avec-build-'));
    try {
      const zip = join(dir, 'app.zip');
      await run('ditto', ['-c', '-k', '--keepParent', app, zip]);
      const bytes = readFileSync(zip);
      // Zipping takes seconds: held, stopped or dropped meanwhile, nothing goes up.
      if (this.#stopped || !this.#welcomed) return;
      const response = await fetch(`${this.config.url}/c/${this.config.canvasId}/builds/${versionId}`, { method: 'PUT', headers: { ...this.#headers(), 'content-type': 'application/zip', 'content-length': String(bytes.length) }, body: new Uint8Array(bytes) });
      if (!response.ok) throw new Error(`The build could not be sent (${response.status}).`);
      this.#store.append({ kind: 'system' }, { type: 'build.published', laneId, versionId, bundleId, bytes: bytes.length, sha256: sha256(bytes) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Fetches another lane's newest build and unpacks it. Returns the folder of the app, to install and run.
   * Running it is running someone else's code on this Mac: the caller asks this Mac's owner first.
   */
  async fetchBuild(laneId: string): Promise<{ app: string; bundleId: string; dir: string }> {
    const build = own(this.#store.state.builds, laneId);
    if (!build) throw new Error('That lane has no build to pull yet. Its Mac publishes one when it next builds.');
    // Only a build whose hash its own Mac logged: the room's storage is not trusted to hand back the same bytes.
    if (!build.sha256 || !/^[0-9a-f]{64}$/.test(build.sha256)) throw new Error('That build was published without a hash, so it cannot be checked. Its Mac publishes a new one when it next builds.');
    // The room keeps each Mac's builds apart: ask for the one from the lane's own Mac (this one, for a lane born here).
    const lane = own(this.#store.state.lanes, laneId);
    const host = lane ? lane.host ?? this.config.host : undefined;
    if (!host) throw new Error('There is no such lane.');
    const response = await fetch(`${this.config.url}/c/${this.config.canvasId}/builds/${build.versionId}?host=${encodeURIComponent(host)}`, { headers: this.#headers() });
    if (!response.ok) throw new Error(`The build could not be fetched (${response.status}).`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (sha256(bytes) !== build.sha256) throw new Error('The build that came down is not the one its Mac published. Nothing was installed.');
    const dir = mkdtempSync(join(tmpdir(), 'avec-pull-'));
    const zip = join(dir, 'app.zip');
    writeFileSync(zip, bytes);
    try {
      await checkZipEntries(zip);
      await run('ditto', ['-x', '-k', zip, dir]);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    const app = readdirSync(dir).find((name) => name.endsWith('.app'));
    if (!app) throw new Error('The build that came down holds no app.');
    return { app: join(dir, app), bundleId: build.bundleId, dir };
  }

  #worktreeOp(op: LogEntry['op']): boolean {
    const state = this.#store.state;
    if (op.type === 'lane.registered') return !!op.lane.project;
    // An op that is not about any one lane (a grant, a trusted browser) belongs to no worktree.
    if (projectOp(op, ' none ', state, this.#removed, this.config.host)) return false;
    return Object.values(state.lanes).some((lane) => lane.project && projectOp(op, lane.id, state, this.#removed, this.config.host));
  }

  /** Where delivery and captures stand on this Mac's shared lanes, sent to the room whole: it keeps only the latest. */
  #sayProgress(): void {
    if (!this.#welcomed) return;
    this.#say({ t: 'progress', progress: progressOf(this.#store.progress, (laneId) => this.includes(laneId) && this.#lanes.isLocal(own(this.#store.state.lanes, laneId))) });
  }

  /** Sends up what the room does not have yet, oldest first, a batch at a time. One run at a time. */
  async #pump(): Promise<void> {
    if (this.#pumping) return void (this.#again = true);
    this.#pumping = true;
    try {
      do {
        this.#again = false;
        for (;;) {
          const ws = this.#ws;
          if (!this.#welcomed || !ws || ws.readyState !== WebSocket.OPEN) return;
          if (!await this.#handOver(ws)) return;
          if (!await this.#catchUpWorktrees(ws)) return;
          const next = this.#store.since(this.#sent, this.batch);
          if (!next.length) break;
          for (const entry of next) {
            // Progress from before it left the log: it goes up as live state now (`#sayProgress`), never as an entry.
            if (entry.op.type === 'work.updated' || entry.op.type === 'capture.updated') continue;
            if (!this.#carries(entry)) continue;
            if (!await this.#send(entry, ws)) return;
            this.#sent = entry.seq;
          }
          this.#sent = next.at(-1)!.seq;
        }
      } while (this.#again);
    } catch (error) {
      this.#problem = error instanceof Error ? error.message : String(error);
      this.#later(this.pumpRetryMs, () => void this.#pump());
    } finally {
      this.#pumping = false;
    }
  }

  /** Whether an entry is about one lane (as `#carries` reads what an entry is about). */
  #about(entry: LogEntry, laneId: string): boolean {
    // Naming it among other lanes (one capture with the project's stills too): about it as well; `#carries` decides.
    if (JSON.stringify(entry.op).includes(JSON.stringify(laneId))) return true;
    return projectOp(entry.op, (id) => id === laneId, this.#store.state, this.#removed, this.config.host, (deviceId) => this.#store.offeredOn(deviceId, this.config.canvasId));
  }
  /** Whether an entry goes up through this share: about its project or the worktree lanes it carries, and only those. */
  #carries(entry: LogEntry): boolean {
    if (this.config.laneId) {
      const project = this.config.laneId;
      // A lane moving over to this link (a worktree, or a lane promoted to the project) sends nothing until the room
      // has taken its handover record; then it catches up as a newly carried lane does (`#catchUpWorktrees`).
      return projectOp(entry.op, (id) => (id === project || this.#member(id)) && !this.#moving(id) || !!this.config.formerly?.includes(id), this.#store.state, this.#removed, this.config.host, (deviceId) => this.#store.offeredOn(deviceId, this.config.canvasId));
    }
    // An older share that names no lane: everything but worktree lanes, which the owner shares one by one.
    return !this.#worktreeOp(entry.op);
  }

  /** Sends one entry up as this share sends it; false when the line went away meanwhile. */
  async #send(entry: LogEntry, ws: WebSocket): Promise<boolean> {
    const shared = this.#comparedThere(onItsCanvas(forShare(entry), this.config.laneId));
    if (!shared) return true;
    const stills = framesOf(shared.op).map((f) => f.id ?? '').filter(Boolean);
    await this.#pictures_of(shared);
    if (this.#stopped || this.#ws !== ws || ws.readyState !== WebSocket.OPEN) return false;
    // Publish metadata immediately, and each frame as soon as its image is available.
    // A slow image must never hold the project header or earlier completed frames hostage.
    // Under this room's own count (`outFor`): its gaps say nothing of the rest of this Mac.
    const out = this.#store.outFor(this.config.canvasId, entry.seq, this.config.host);
    this.#outSent = Math.max(this.#outSent, out);
    // Its stills count as there once the room has taken them (`#taken`); meanwhile, as on their way.
    if (stills.length) { this.#inFlight.set(out, stills); for (const id of stills) this.#onTheWay.add(id); }
    ws.send(JSON.stringify({ t: 'forward', entries: [{ ...shared, seq: out }] } satisfies ClientMessage));
    return true;
  }
  /** The highest number sent on this line, and the room's count for this Mac as it last said. */
  #outSent = 0;
  #acked = 0;
  #recordWaits = false;
  #inFlight = new Map<number, string[]>();
  #onTheWay = new Set<string>();
  /** What the room took of the stills on their way: kept as there (`Store.stillsUp`); what it turned down, not. */
  #taken(upTo: number, refused: Map<number, string>): void {
    for (const [out, ids] of this.#inFlight) {
      if (out > upTo) continue;
      this.#inFlight.delete(out);
      for (const id of ids) this.#onTheWay.delete(id);
      if (!refused.has(out)) this.#store.stillsUp(this.config.canvasId, ids);
    }
  }

  /**
   * A lane this share carries now that has not gone up through it yet: what it is now goes up first, once, under new
   * numbers of this room's (`outFor`): its record, its map, its current version and that version's stills (with the
   * project's, in one entry, when they were captured together), as far as this share has got. Nothing of its past:
   * what it did while shared elsewhere never goes to another canvas. Then it goes on from now, with the rest. A worktree
   * lane, or a lane moved over to this link (`#handOver`) once the room has taken it; what went up under another name
   * of this Mac is there already and is not sent again. Kept per share; a lane no longer carried is forgotten here, so
   * it starts again the same way if it comes back.
   */
  async #catchUpWorktrees(ws: WebSocket): Promise<boolean> {
    if (!this.config.laneId) return true;
    const project = this.config.laneId;
    const key = `share-worktrees:${this.config.canvasId}:${project}`;
    let known: string[] = [];
    try { known = (JSON.parse(this.#store.meta(key) ?? '[]') as unknown[]).filter((id): id is string => typeof id === 'string'); } catch { known = []; }
    // The project too once it moved over to this link (promoted from a lane with a link of its own).
    const carried = [...this.members(), ...(this.handoverOf(project)?.s === 'done' ? [project] : [])];
    const fresh = carried.filter((id) => !known.includes(id) && !own(this.#store.state.lanes, id)?.retiredAt);
    const kept = known.filter((id) => carried.includes(id));
    if (!fresh.length) { if (kept.length !== known.length) this.#store.setMeta(key, JSON.stringify(kept)); return true; }
    for (const laneId of fresh) {
      // A lane moved over from its own link to this canvas: the room has its past, so everything of it from where that
      // link stopped goes up in order (what it did while held, and what that link never sent). One new to the canvas:
      // what it is now only.
      const moved = this.handoverOf(laneId);
      // Replayed, waiting for the room to count it all (`#replays`).
      if (moved?.replayed !== undefined) continue;
      if (moved?.s === 'done' && moved.from !== undefined) {
        // Everything about it, a reply in its thread too (which names the thread, not the lane), and entries about it
        // and other lanes carried here too, a batch at a time, letting the rest of the daemon run in between.
        let last = 0;
        for (let after = moved.from; after < this.#sent;) {
          const batch = this.#store.since(after, this.batch).filter((e) => e.seq <= this.#sent);
          if (!batch.length) break;
          for (const entry of batch) {
            if (entry.room !== undefined || !this.#about(entry, laneId) || !this.#carries(entry) || this.#store.sentElsewhere(this.config.canvasId, entry.seq, this.config.host)) continue;
            if (!await this.#send(entry, ws)) return false;
            last = Math.max(last, this.#store.outHad(this.config.canvasId, entry.seq, this.config.host) ?? 0);
          }
          after = batch.at(-1)!.seq;
          await new Promise((resolve) => setImmediate(resolve));
          if (this.#stopped || this.#ws !== ws) return false;
        }
        // Done only once the room has counted the last of it: a drop before that replays it again.
        if (last > this.#acked) { this.#setHandover(laneId, { ...moved, replayed: last }); continue; }
      } else for (const entry of this.#store.currentOf(laneId, this.#sent)) {
        if (!this.#carries(entry) || this.#store.sentElsewhere(this.config.canvasId, entry.seq, this.config.host)) continue;
        if (!await this.#send(entry, ws)) return false;
      }
      kept.push(laneId);
      this.#store.setMeta(key, JSON.stringify(kept));
      if (moved?.s === 'done') this.#setHandover(laneId, undefined);
    }
    return true;
  }

  /**
   * Replays the room has now counted in full: the lane is caught up, and its move is forgotten. After a drop
   * (`again`), one the room has not counted in full goes again.
   */
  #replays(upTo: number, again = false): void {
    if (!this.config.laneId) return;
    const prefix = `handed-over:${this.config.canvasId}:`;
    const key = `share-worktrees:${this.config.canvasId}:${this.config.laneId}`;
    for (const [metaKey] of this.#store.metaPrefixed(prefix)) {
      const laneId = metaKey.slice(prefix.length), moved = this.handoverOf(laneId)!;
      if (moved.replayed === undefined) continue;
      if (moved.replayed <= upTo) {
        let known: string[] = [];
        try { known = JSON.parse(this.#store.meta(key) ?? '[]') as string[]; } catch { known = []; }
        if (!known.includes(laneId)) this.#store.setMeta(key, JSON.stringify([...known, laneId]));
        this.#setHandover(laneId, undefined);
      } else if (again) { const { replayed: _replayed, ...rest } = moved; this.#setHandover(laneId, rest); }
    }
  }
  /** How a lane moving over to this link from one of its own to this canvas stands (server.ts `settleMoves`). */
  handoverOf(laneId: string): Handover | undefined {
    const raw = this.#store.meta(`handed-over:${this.config.canvasId}:${laneId}`);
    if (raw === undefined) return undefined;
    try { return JSON.parse(raw) as Handover; } catch { return { s: 'due', since: Date.now() }; }
  }
  #setHandover(laneId: string, handover: Handover | undefined): void {
    const key = `handed-over:${this.config.canvasId}:${laneId}`;
    if (handover) this.#store.setMeta(key, JSON.stringify(handover)); else this.#store.deleteMeta(key);
    this.#movingNow.delete(laneId);
  }
  /** Whether a lane is still moving over to this link: nothing of it goes up until the room has taken it. */
  #moving(laneId: string): boolean {
    const cached = this.#movingNow.get(laneId);
    if (cached && Date.now() - cached.at < 5_000) return cached.is;
    // Its old link still being closed (`moving:`, a project promoted from a lane too), or not yet taken by the room.
    const handover = this.handoverOf(laneId);
    const is = this.#store.meta(`moving:${laneId}`) !== undefined || (!!handover && handover.s !== 'done');
    this.#movingNow.set(laneId, { is, at: Date.now() });
    return is;
  }
  #movingNow = new Map<string, { is: boolean; at: number }>();
  /** Waits between tries of a handover the room turned down: doubling from this, up to `handoverMaxMs`. */
  handoverRetryMs = 30_000;
  handoverMaxMs = 3_600_000;
  /** Turned down for this long, a move is parked with its reason until its owner tries again. */
  handoverParkMs = 86_400_000;
  #handoverTimer: ReturnType<typeof setTimeout> | undefined;
  #handoverAt = 0;
  /**
   * Hands each lane moving over to this link to it: the lane's record, as a new entry of this log, goes up now (made
   * once, and sent again under a new number when the room turned it down or its answer was lost). Only a lane this
   * share carries (one off its project's history waits); a lane retired meanwhile goes too, so its leaving shows.
   * Answered in `#handovers`.
   */
  async #handOver(ws: WebSocket): Promise<boolean> {
    const project = this.config.laneId;
    if (!project) return true;
    const prefix = `handed-over:${this.config.canvasId}:`;
    for (const [key] of this.#store.metaPrefixed(prefix)) {
      const laneId = key.slice(prefix.length);
      const handover = this.handoverOf(laneId)!;
      if (handover.s === 'done' || handover.s === 'parked') continue;
      if (laneId !== project && !this.#member(laneId)) continue;
      const lane = own(this.#store.state.lanes, laneId);
      if (!lane) { this.#setHandover(laneId, undefined); continue; }
      // Never ahead of what is still to go or unanswered: a record numbered past entries the room has not counted
      // (sent again after a drop, or a replay's) would move its count past them, and it would skip them without a word.
      // It goes once the pass has caught up and the room has answered for all it was sent.
      if ((this.#store.lastOut(this.config.canvasId, this.config.host) ?? 0) > this.#sent || this.#outSent > this.#acked) { this.#recordWaits = true; continue; }
      const local = handover.local !== undefined ? this.#store.since(handover.local - 1, 1)[0] : undefined;
      const sent = handover.s === 'sent' && !!local && local.seq === handover.local && this.#store.outHad(this.config.canvasId, local.seq, this.config.host) !== undefined;
      if (sent) continue;
      if (handover.next && handover.next > Date.now()) {
        // The soonest try of all: one lane's long wait never holds back another's short one.
        if (!this.#handoverTimer || handover.next < this.#handoverAt) {
          clearTimeout(this.#handoverTimer);
          this.#handoverAt = handover.next;
          this.#handoverTimer = setTimeout(() => { this.#handoverTimer = undefined; void this.#pump(); }, handover.next - Date.now() + 10);
          this.#handoverTimer.unref?.();
        }
        continue;
      }
      // One record per move, sent again under a new number: never a new entry each try. Made anew only when it is
      // not there (a crash before it was written) or the lane changed since (retired, renamed).
      const current = local?.seq === handover.local && local?.op.type === 'lane.registered' && local.op.lane.id === laneId && JSON.stringify(local.op.lane) === JSON.stringify(lane) ? local : undefined;
      const record = current ?? this.#store.append({ kind: 'system' }, { type: 'lane.registered', lane });
      const shared = onItsCanvas(forShare(record), project);
      if (this.#stopped || this.#ws !== ws || ws.readyState !== WebSocket.OPEN || !shared) return false;
      const out = this.#store.renumberOut(this.config.canvasId, record.seq, this.config.host);
      this.#setHandover(laneId, { ...handover, s: 'sent', local: record.seq });
      ws.send(JSON.stringify({ t: 'forward', entries: [{ ...shared, seq: out }] } satisfies ClientMessage));
    }
    return true;
  }
  /**
   * What the room's answer says of the handover records in flight: taken (its count is past one and it did not turn it
   * down): the lane is on this link now and catches up; turned down: tried again later, doubling, and parked with the
   * room's reason after a day; unknown (a welcome after the line dropped): sent again.
   */
  #handovers(upTo: number, refused: Map<number, string>, afterDrop = false): void {
    const prefix = `handed-over:${this.config.canvasId}:`;
    let changed = false;
    for (const [key] of this.#store.metaPrefixed(prefix)) {
      const laneId = key.slice(prefix.length);
      const handover = this.handoverOf(laneId)!;
      if (handover.s !== 'sent' || handover.local === undefined) continue;
      const out = this.#store.outHad(this.config.canvasId, handover.local, this.config.host);
      if (out === undefined) continue;
      if (afterDrop) { this.#setHandover(laneId, { ...handover, s: 'due' }); changed = true; continue; }
      if (out > upTo) continue;
      const reason = refused.get(out);
      if (reason === undefined) this.#setHandover(laneId, { s: 'done', since: handover.since, ...(handover.from !== undefined ? { from: handover.from } : {}) });
      else {
        const tries = (handover.tries ?? 0) + 1;
        const parked = Date.now() - handover.since >= this.handoverParkMs;
        console.error(`${new Date().toISOString()} the room did not take ${own(this.#store.state.lanes, laneId)?.title ?? laneId} over to this link: ${reason}${parked ? '; parked until its owner tries again' : ''}`);
        this.#setHandover(laneId, { ...handover, s: parked ? 'parked' : 'due', tries, reason, next: Date.now() + Math.min(this.handoverRetryMs * 2 ** (tries - 1), this.handoverMaxMs) });
      }
      this.#members.delete(laneId);
      changed = true;
    }
    // A move due now (tried again by its owner, or settled meanwhile) goes at once, not at the next entry.
    const dueNow = () => this.#store.metaPrefixed(prefix).some(([key]) => { const h = this.handoverOf(key.slice(prefix.length)); return h?.s === 'due' && (h.next ?? 0) <= Date.now(); });
    if ((changed || dueNow()) && !afterDrop) void this.#pump();
  }
  /** Tries a parked move again, from now. */
  retryHandover(laneId: string): void {
    const handover = this.handoverOf(laneId);
    if (handover && handover.s !== 'done') this.#setHandover(laneId, { s: 'due', since: Date.now(), ...(handover.local !== undefined ? { local: handover.local } : {}), ...(handover.from !== undefined ? { from: handover.from } : {}) });
    this.refresh();
  }

  /**
   * A still compared with one the room never got (an earlier version shared elsewhere, or before its lane was
   * carried) goes up without that comparison: the canvas shows no before/after with nothing before.
   */
  #comparedThere(entry: Omit<LogEntry, 'seq'> & { seq: number } | undefined): typeof entry {
    if (!entry || (entry.op.type !== 'frames.captured' && entry.op.type !== 'frame.captured')) return entry;
    const op = entry.op;
    const ids = framesOf(op).map((f) => f.id).filter((id): id is string => !!id);
    const known = (from: string | undefined) => !from || ids.includes(from) || this.#onTheWay.has(from) || this.#store.stillUp(this.config.canvasId, from);
    const strip = <T extends { change?: { fromFrameId: string } }>(f: T): T => { if (known(f.change?.fromFrameId)) return f; const { change: _change, ...rest } = f; return rest as T; };
    if (op.type === 'frame.captured') return { ...entry, op: { ...op, frame: strip(op.frame) } };
    return { ...entry, op: { ...op, common: strip(op.common), frames: op.frames.map(strip) } };
  }

  /**
   * Before an entry that names a picture goes up, the picture does: nobody is told about a still they cannot load.
   * A picture that keeps failing steps aside after a few tries: the entry goes up without it (shown as a missing
   * picture), the queue behind it moves on, and the picture is tried again in the background until it is there.
   */
  async #pictures_of(entry: LogEntry): Promise<void> {
    const { op } = entry;
    // Pictures by their hash, and a frame's details (`Frame.details`) as `details:<hash>`.
    const items = op.type === 'media.added' ? [op.media.image.hash] : framesOf(op).flatMap((f) => [f.image.hash, ...(f.details ? [`details:${f.details}`] : [])]);
    // Each picture only while still welcomed: a share held or stopped meanwhile sends none of the rest (the caller then
    // finds the line gone and sends no entry either).
    for (const item of items) {
      if (this.#stopped || !this.#welcomed) return;
      await this.#picture(item);
    }
  }

  async #picture(hash: string): Promise<void> {
    if (this.#stepAside.has(hash)) return;
    try {
      await this.#upload(hash);
      this.#failures.delete(hash);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The room not taking this Mac at all is not one picture's problem: everything waits for that.
      if (/did not accept this Mac/.test(message)) throw error;
      const tries = (this.#failures.get(hash) ?? 0) + 1;
      this.#failures.set(hash, tries);
      if (tries < this.pictureTries) throw error;
      console.error(`${new Date().toISOString()} a picture could not be sent after ${tries} tries; its entry goes up without it and the picture is tried again later: ${message}`);
      this.#stepAside.add(hash);
      this.#saveAside();
      this.#asideLater();
    }
  }

  /** How long the queue waits before trying again after a failure. */
  pumpRetryMs = 5000;
  /** How often a picture is tried before its entry goes up without it. */
  pictureTries = 3;
  /** How long until pictures that stepped aside are tried again. */
  pictureRetryMs = 60_000;
  #failures = new Map<string, number>();
  #stepAside = new Set<string>();
  /** Kept on disk: after a restart the pictures that stepped aside are still sent, not forgotten. */
  #saveAside(): void {
    this.#store.setMeta(`share-aside:${this.config.canvasId}`, JSON.stringify([...this.#stepAside]));
  }

  #asideTimer = false;
  /** One wait at a time for the pictures that stepped aside, however many stepped aside meanwhile. */
  #asideLater(): void {
    if (this.#asideTimer || this.#stopped) return;
    this.#asideTimer = true;
    this.#later(this.pictureRetryMs, () => { this.#asideTimer = false; void this.#retryAside(); });
  }

  async #retryAside(): Promise<void> {
    for (const hash of [...this.#stepAside]) {
      if (this.#stopped) return;
      // Nothing goes up before the room's welcome has said whose Mac this is there (`knowRoom`), nor after its socket
      // closed: asked again later.
      if (!this.#welcomed) break;
      try {
        await this.#upload(hash);
        if (hash.startsWith('details:') && !this.#uploaded.has(hash)) continue; // The room keeps none yet: asked again later.
        this.#stepAside.delete(hash);
        this.#failures.delete(hash);
        this.#saveAside();
      } catch {
        // Still not: tried again on the next round.
      }
    }
    if (this.#stepAside.size && !this.#stopped) this.#asideLater();
  }

  /**
   * Sends one picture: a full-size copy and the narrower ones a canvas asks for. The exact original stays here,
   * where stills are compared; others get a copy packed for size (docs/research/cost-savings.md).
   */
  async #upload(hash: string): Promise<void> {
    if (this.#uploaded.has(hash)) return;
    if (hash.startsWith('details:')) return this.#uploadDetails(hash.slice('details:'.length));
    if (!this.#store.hasImage(hash)) return; // Nothing to send; the entry still goes, and shows as a missing picture.
    const picture = () => this.#store.image(hash)!;
    const base = `${this.config.url}/c/${this.config.canvasId}/images/${hash}`;
    const headers = this.#headers();
    const there = await fetch(base, { method: 'HEAD', headers, signal: AbortSignal.timeout(30_000) });
    if (there.status === 401) throw new Error('The room did not accept this Mac. Share the canvas again.');
    if (!there.ok) {
      const put = async (to: string, bytes: Buffer) => {
        const response = await fetch(to, { method: 'PUT', headers: { ...headers, 'content-type': 'image/webp', 'content-length': String(bytes.length) }, body: new Uint8Array(bytes), signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw new Error(`A picture could not be sent (${response.status}).`);
      };
      const metadata = await picture().metadata();
      const width = metadata.width ?? 0;
      // Narrow copies first, the full one last: its presence is what says "this picture is all here".
      for (const narrow of thumbnailWidths) {
        if (narrow < width) await put(`${base}@${narrow}`, await picture().resize({ width: narrow }).webp({ quality: 82, effort: 4 }).toBuffer());
      }
      await put(base, await roomCopy(picture(), width));
      this.#pictures++;
    }
    this.#uploaded.add(hash);
  }

  /**
   * Until when the room is taken to keep no details: a Worker from before them answers 404. Each still would otherwise
   * wait out three failed tries before its entry went up. Its frames show with no regions, as an older reader shows them.
   */
  #noDetailsUntil = 0;
  /** How long a room without details is not asked again. */
  noDetailsMs = 10 * 60_000;

  /** A frame's details, put where the canvas reads them: the room checks the bytes against the name. */
  async #uploadDetails(hash: string): Promise<void> {
    const bytes = this.#store.detailsBytes(hash);
    if (!bytes) { // Nothing to send; the frame shows with no regions.
      this.#uploaded.add(`details:${hash}`);
      return;
    }
    if (Date.now() < this.#noDetailsUntil) return this.#detailsLater(hash);
    const at = `${this.config.url}/c/${this.config.canvasId}/details/${hash}`;
    const headers = this.#headers();
    const there = await fetch(at, { method: 'HEAD', headers, signal: AbortSignal.timeout(30_000) });
    if (there.status === 401) throw new Error('The room did not accept this Mac. Share the canvas again.');
    if (!there.ok) {
      const response = await fetch(at, { method: 'PUT', headers: { ...headers, 'content-type': 'application/json', 'content-length': String(bytes.length) }, body: new Uint8Array(bytes), signal: AbortSignal.timeout(60_000) });
      if (response.status === 404 || response.status === 405) {
        console.error(`${new Date().toISOString()} the room keeps no details of stills (it answered ${response.status}); stills go up without their regions for now`);
        this.#noDetailsUntil = Date.now() + this.noDetailsMs;
        return this.#detailsLater(hash);
      }
      // Refused for what they are: asking again would be refused again, every minute, for good. The still keeps its
      // picture and shows with no regions.
      if (response.status === 400) {
        console.error(`${new Date().toISOString()} the room refused a still's details (400); that still goes up without its regions`);
        this.#uploaded.add(`details:${hash}`);
        return;
      }
      if (!response.ok) throw new Error(`A still's details could not be sent (${response.status}).`);
    }
    this.#uploaded.add(`details:${hash}`);
  }

  #detailsRetry = false;
  /** Details the room did not keep go aside with the pictures, and are asked again once the window has passed. */
  #detailsLater(hash: string): void {
    const item = `details:${hash}`;
    if (!this.#stepAside.has(item)) {
      this.#stepAside.add(item);
      this.#saveAside();
    }
    if (this.#detailsRetry || this.#stopped) return;
    this.#detailsRetry = true;
    this.#later(Math.max(0, this.#noDetailsUntil - Date.now()) + 50, () => {
      this.#detailsRetry = false;
      void this.#retryAside();
    });
  }
}

/** The SHA-256 of some bytes, in hex. */
export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Whether a name in a zip would land outside the folder it is unpacked into: an absolute path, or one that climbs out. */
export function unsafeEntry(name: string): boolean {
  const parts = name.replace(/\\/g, '/').split('/');
  return name.startsWith('/') || /^[A-Za-z]:/.test(name) || parts.includes('..') || name.includes('\0');
}

/**
 * Lists a zip's entries before anything is unpacked (`unzip -Z1`, which ships with macOS) and refuses one that would
 * be written outside the folder it is unpacked into.
 */
export async function checkZipEntries(zip: string): Promise<void> {
  const { stdout } = await run('unzip', ['-Z1', zip], { maxBuffer: 64 * 1024 * 1024 });
  const names = stdout.split('\n').filter(Boolean);
  if (!names.length) throw new Error('The build that came down is empty.');
  const bad = names.find(unsafeEntry);
  if (bad) throw new Error(`The build that came down would write outside its folder (${bad.slice(0, 120)}). Nothing was installed.`);
  // A link in the zip could point anywhere: nothing may be unpacked through one.
  const { stdout: long } = await run('unzip', ['-Z', '-s', zip], { maxBuffer: 64 * 1024 * 1024 });
  const links = long.split('\n').flatMap((line) => {
    const m = /^l[-rwxsStT]{9}\s+\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+\S+\s(.*)$/.exec(line);
    return m ? [m[1]!.replace(/\/+$/, '')] : [];
  });
  const through = names.find((name) => links.some((link) => name.startsWith(`${link}/`)));
  if (through) throw new Error(`The build that came down unpacks through a link (${through.slice(0, 120)}). Nothing was installed.`);
}

/**
 * This Mac's Avec version, as the room reads one. Only an installed release says it: a source checkout is not
 * updated with `avec update`, so the page has nothing to tell it. Undefined when unknown.
 */
function ownVersion(): string | undefined {
  try {
    const install = thisInstall();
    return install.kind === 'release' && install.version !== '0.0.0' ? avecVersion(install.version) : undefined;
  } catch { return undefined; }
}

/**
 * The lane a share is for is the project of its canvas: it goes up as a project there even when this Mac now has it as
 * a lane of another project (a worktree an older Avec took for a project, `foldDuplicates`), so its canvas keeps it.
 */
export function onItsCanvas(entry: LogEntry | undefined, laneId: string | undefined): LogEntry | undefined {
  if (!entry || !laneId || entry.op.type !== 'lane.registered' || entry.op.lane.id !== laneId || !entry.op.lane.project) return entry;
  const { project: _project, ...lane } = entry.op.lane;
  return { ...entry, op: { ...entry.op, lane } };
}
