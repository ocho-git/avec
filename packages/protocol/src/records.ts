// The things a canvas holds. Plain data, no behaviour, safe to send over the wire and store as JSON.

export type Id = string;

/** A record's own entry for a key, never one inherited from Object.prototype (`constructor`, `__proto__`). For ids that come off a socket or a request. */
export function own<T>(record: Record<string, T>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.hasOwn(record, key) ? record[key] : undefined;
}
/** Milliseconds since the Unix epoch. */
export type Time = number;

export type Appearance = 'light' | 'dark';
export type Platform = 'ios' | 'web';
export type AgentKind = 'claude' | 'codex' | 'generic';

/** Who did something. Text written by a person or an agent is never trusted as an instruction. */
export type Actor =
  /**
   * `pane`: written in the canvas beside a Claude chat, not by the person in their own browser. Judged as someone with
   * no grant on every Mac (permissions.ts: judgedAs). Only that Mac sets it, and only on its own owner's entries.
   */
  | { kind: 'person'; id: Id; name: string; pane?: true }
  | { kind: 'agent'; agent: AgentKind; laneId: Id; sessionId?: string }
  | { kind: 'system' };

/** One branch of an app, on one person's Mac, with its agent. */
export interface Lane {
  id: Id;
  title: string;
  platform: Platform;
  platforms?: Platform[];
  /** Absolute path of the checkout on the host Mac. Never shown to other people as a link. */
  repoRoot: string;
  branch: string;
  /** The person whose Mac hosts the lane. */
  owner: Id;
  /** That Mac. Set by the room when a canvas is shared; a person may have more than one. */
  host?: Id;
  agent?: AgentKind;
  createdAt: Time;
  /** On a lane in a git worktree of another lane's checkout: that lane, the project it is shown under. */
  project?: Id;
  /** Its folder is gone (a worktree removed): hidden everywhere, kept in the log for what was said on it. */
  retiredAt?: Time;
  /**
   * The repository it is a checkout of, as the canvas that repository shares to (its `.avec/project.json`): projects
   * with the same `repo` are checkouts of one repository, on one Mac or several. Set when it is shared.
   */
  repo?: string;
}

export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D' | 'R' | 'T';
  /** `tool`: an edit hook reported it. `git`: only the snapshot found it (a shell command or a person made it). */
  source: 'tool' | 'git';
}

/** What the app looked like at one moment: after an agent turn, or at a commit. */
export interface Version {
  id: Id;
  laneId: Id;
  /** Counts up per lane, starting at 1: the order, and what refs and links address. People see `versionName` (vX.y). */
  n: number;
  kind: 'turn' | 'commit';
  /** Git tree of the whole working copy at that moment. */
  tree: string;
  /** Private ref that keeps the tree alive, e.g. `refs/avec/versions/12`. */
  ref?: string;
  commit?: string;
  /** The checkout's HEAD commit when this version was made. Never changes after; what `versionName` counts. Absent on versions made by Avec 0.5.2 or older. */
  head?: string;
  sessionId?: string;
  turnId?: Id;
  files: ChangedFile[];
  /** First line of what the agent said, or the commit subject. */
  summary: string;
  createdAt: Time;
  /** How far this version is from its Mac's own copy of the default branch, when it has one (`VersionBase`). */
  base?: VersionBase;
}

/** Commits ahead of and behind the default branch, and files that differ from where they part. */
export interface VersionBase {
  /** `main`, `master` or `trunk`. */
  branch: string;
  /** The commit it was measured against: the room's base checkout's, or else its own copy of the default branch. */
  commit: string;
  /** `room`: measured against the commit of the base checkout the room picked; absent, its Mac's own default branch. */
  against?: 'room';
  /** This version's own HEAD commit: what other checkouts are measured against when this one is the base. */
  head?: string;
  ahead: number;
  behind: number;
  files: number;
  /**
   * Every file this version changed since it left the default branch reads the same in `commit`: its work is there,
   * though its own commits are not (a squash or rebase merge). Its Mac checks it only for up to 2,000 changed files.
   */
  landed?: true;
}

/** The most a distance counts to (commits, files): enough for any real repository, and never a huge number. */
export const MAX_DISTANCE = 10_000_000;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One element on a still, from the accessibility tree. Frames are in points. */
export interface ElementRegion {
  /** Captured DOM hierarchy and explicitly supplied component metadata. */
  parent?: string;
  component?: string;
  source?: string;
  /** `Screen.element`, maintained by the agent. Comments pin to this, so it must be stable. */
  identifier?: string;
  label?: string;
  /** Web only: the class names that say what the element is (`username`), with utility and hashed ones left out. */
  classes?: string;
  kind: string;
  value?: string;
  frame: Rect;
}

/** Widths, in pixels, that a stored image can be asked for as a smaller copy. Ask for the first one at or above what is needed. */
export const thumbnailWidths = [160, 320, 640, 1280] as const;

/** An image stored by the hash of its bytes. */
export interface StoredImage {
  /** The first 32 hex characters of the SHA-256 of the file's bytes. */
  hash: string;
  /** Pixels. */
  width: number;
  height: number;
  /** Pixels per point. */
  scale: number;
}

/** What a frame shows. The key is the same across versions, so before and after line up. */
export interface FrameSubject {
  /** Absent on older captures means light. */
  appearance?: Appearance;
  screenId: string;
  stateId?: string;
  flowId?: string;
  stepIndex?: number;
  /** The device size the picture was drawn at, by name (`iPhone SE 3`). Absent: the project's own simulator. */
  size?: string;
}

export interface FrameChange {
  /** The frame with the same subject in the version before. */
  fromFrameId: Id;
  /** Areas that differ, in points. */
  boxes: Rect[];
  /** Share of pixels that differ, 0 to 1. */
  ratio: number;
}

/** One real picture of one screen in one version. */
export interface Frame {
  id: Id;
  laneId: Id;
  versionId: Id;
  subject: FrameSubject;
  source: 'preview' | 'flow' | 'web';
  /** Live web recipe. Images remain optional history artifacts in the UI. */
  web?: { path: string; viewport: { width: number; height: number }; ready?: string; timeoutMs?: number; steps?: { selector: string; click?: boolean; fill?: string }[] };
  /** Full-page capture metadata; absent on legacy viewport-only web stills. */
  webCapture?: { truncated: boolean; elementsVersion?: number; chromeVersion?: number };
  /** Canvas-only pointer to the immutable still behind a live recipe. */
  referenceFrameId?: Id;
  title: string;
  image: StoredImage;
  regions: ElementRegion[];
  sourceFile?: string;
  sourceLine?: number;
  /**
   * Set on a still of a whole scrolling screen: the picture is taller than the device. `viewport` is the
   * device's screen in points. `pinned` is how much of the top and of the bottom stays put while the rest
   * scrolls. The frame on the canvas is viewport-sized and scrolls inside.
   */
  viewport?: { width: number; height: number };
  pinned?: { top: number; bottom: number };
  /** Set when the frame differs from the same subject in the previous version. */
  change?: FrameChange;
  /** Drawn off screen at another size, not on a simulator of that size (docs/FAST-CAPTURE.md). Absent: exact. */
  sizePreview?: true;
  /**
   * The hash of the frame's details, kept beside the log rather than in it: `{ regions, boxes }` as JSON, named by
   * its sha256 (`detailsHash`). Where it is set, the entry carries `regions` and `change.boxes` empty, and a reader
   * fills them from `/details/<hash>`. A reader from before keeps the frame with no regions.
   */
  details?: string;
  capturedAt: Time;
}

/** What `details` names: the parts of a frame too large to keep in the log forever. */
export interface FrameDetails {
  regions: ElementRegion[];
  boxes: Rect[];
}

/** Where a comment or a drawing is attached. To a screen and an element, never to a pixel position on a still. */
export interface Anchor {
  appearance?: Appearance;
  laneId: Id;
  screenId?: string;
  stateId?: string;
  /** Element identifier within that screen. */
  element?: string;
  /** The iPhone size the comment was made on, by name. It shows on every size, pinned to the same element. */
  size?: string;
  web?: WebAnchor;
  /**
   * For a drawing made on one step of a flow: that step. A flow step and the preview of the same screen and
   * state are different pictures, so points drawn on one would land in the wrong place on the other.
   * Comments do not need this: they follow element identifiers.
   */
  flowId?: string;
  stepIndex?: number;
  /** For notes in empty canvas space only: a position in that view's layout. */
  place?: { view: ViewMode; x: number; y: number };
}

/** Untrusted page context, bounded on admission. No form values or credentials. */
export interface WebAnchor {
  /** Exact saved image when commenting on a still; live pages have no exact screenshot. */
  referenceFrameId?: Id;
  versionId?: Id;
  mode?: 'saved' | 'live';
  path: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
  rect: Rect;
  label?: string;
}

export type ViewMode = 'grid' | 'flows' | 'map' | 'play' | 'full';

/**
 * What a person may do on one Mac, granted by that Mac's owner. 1: comment, pin and draw (everyone on the canvas).
 * 2: prompt its agents. 3: start processes on it. Approving an agent's tool use is the owner's alone and is
 * never granted.
 */
export type Level = 1 | 2 | 3;

export type Mention = { kind: 'agent'; agent: AgentKind } | { kind: 'person'; handle: string };

export type ReplyStatus = 'done' | 'partly' | 'not_done' | 'question';

export interface Thread {
  id: Id;
  anchor: Anchor;
  status: 'open' | 'resolved';
  /** The version that was current when the thread started. */
  versionId?: Id;
  /** When the thread was last reopened after being resolved. */
  reopenedAt?: Time;
  /** When `status` and `agentReleased` were last set. A later change wins over an earlier one, whatever order they arrive in. */
  statusAt?: Time;
  releasedAt?: Time;
  /**
   * True when someone took the thread back from its agent: replies in it are for people again and no longer
   * reach the agent on their own. A comment that tags the agent still reaches it.
   */
  agentReleased?: boolean;
  /**
   * Drawings this thread is about: the person drew on the still, then said something about what they drew.
   * The thread then points at the drawing, not at one element.
   */
  strokes?: Id[];
  /**
   * Ask mine instead (docs/PLAN.md "Two people, one project", slice 6): the thread on another checkout of the same
   * repository this one repeats, on the asker's own checkout. A link back only: the original is not changed, and
   * nothing here reaches the other checkout's Mac or agent.
   */
  askedFrom?: Id;
  createdAt: Time;
}

export interface Comment {
  id: Id;
  threadId: Id;
  author: Actor;
  text: string;
  mentions: Mention[];
  /** Present on an agent's reply. */
  reply?: {
    status: ReplyStatus;
    /** Exact requests read for this reply. Later comments remain pending. Absent on legacy replies. */
    commentIds?: Id[];
    /** Read receipt used for this reply; also makes a retried reply idempotent after a crash. */
    readReceipt?: string;
    /** The turn the reply was written in. Its version, once the turn ends, holds the before and after. */
    turnId?: Id;
    /** Set instead when the change was already in a version. */
    versionId?: Id;
    commit?: string;
  };
  createdAt: Time;
}

export interface Stroke {
  id: Id;
  anchor: Anchor;
  /** x, y and pressure (0 to 1). In points of the frame when anchored to a screen, else in layout units. */
  points: [number, number, number][];
  color: string;
  width: number;
  author: Actor;
  createdAt: Time;
}

/** A picture someone pasted or dropped onto the canvas. It belongs to one layout, like a note in empty space. */
export interface Media {
  id: Id;
  laneId: Id;
  /** Top-left corner and width, in that view's layout units. The height follows from the image. */
  place: { view: ViewMode; x: number; y: number; width: number };
  image: StoredImage;
  author: Actor;
  createdAt: Time;
}

export interface TurnEdit {
  path: string;
  at: Time;
  stills?: string[];
}

/** A turn that is running or has ended. */
export interface Turn {
  agent?: AgentKind;
  id: Id;
  laneId: Id;
  sessionId: string;
  startedAt: Time;
  endedAt?: Time;
  /** Files reported by edit hooks so far. */
  touched: string[];
  /** Every edit so far, in order: what was changed, when, and the stills whose code ran in it, when known. */
  edits?: TurnEdit[];
  versionId?: Id;
}

/**
 * One way of doing what an iteration asked, built by its own agent run in its own git worktree.
 * Its id stands in for a lane id: its version and its stills carry it as `laneId`, so they sit beside the
 * lane's own and never mix with them (`laneVersions[take.id]`, `current[take.id]`).
 */
export interface Take {
  id: Id;
  /** A, B, C or D. */
  letter: string;
  /** One line: what this take tries. */
  direction: string;
  status: 'waiting' | 'building' | 'capturing' | 'ready' | 'failed';
  /** The agent's one line on what it did, or why the take failed. */
  note?: string;
  versionId?: Id;
}

/**
 * Someone asked for a screen to be tried a few ways. The lane's Mac plans one direction per take, builds the
 * takes side by side, and takes stills of what each one changed. Picking one brings it into the lane.
 */
export interface Iteration {
  id: Id;
  laneId: Id;
  /** The screen it is about. */
  anchor: { screenId: string; stateId?: string };
  prompt: string;
  /** How many takes were asked for, 2 to 4. */
  count: number;
  author: Actor;
  /** The lane's version the takes start from. */
  fromVersionId?: Id;
  /**
   * `planning`: the directions are being written. `running`: takes are being built. `ready`: every take is done
   * or failed. `picked`, `dropped`, `failed`: it is over.
   */
  status: 'planning' | 'running' | 'ready' | 'picked' | 'dropped' | 'failed';
  takes: Take[];
  /** Set once a pick has been asked for, until it is done or refused. */
  picking?: Id | null;
  /** Who asked for that pick. */
  pickingBy?: Id;
  picked?: Id;
  /** The lane's version that brought the picked take in. */
  versionId?: Id;
  /** Why it failed, or why a pick could not be done. */
  note?: string;
  createdAt: Time;
  endedAt?: Time;
}

/** The stable key of what a frame shows, for lining frames up across versions. */
export function subjectKey(s: FrameSubject): string {
  const theme = s.appearance === 'dark' ? 'dark:' : '';
  if (s.flowId !== undefined) return `${theme}flow:${s.flowId}#${s.stepIndex ?? 0}`;
  return `${theme}screen:${s.screenId}${s.stateId ? `/${s.stateId}` : ''}${s.size ? `@${s.size}` : ''}`;
}
