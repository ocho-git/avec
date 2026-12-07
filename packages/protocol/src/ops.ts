// Everything that happens on a canvas is one of these, appended to one log per canvas.
// The local daemon holds the log in private mode; the shared room will hold the same log later.
import type { AgentKind, Actor, Comment, Frame, Id, Lane, Level, Media, Rect, Stroke, Take, Thread, Time, Version, VersionBase } from './records.ts';
import type { ScreenMap } from './map.ts';
import type { DeviceKey, DeviceSig } from './signing.ts';

export type Op =
  | { type: 'work.updated'; laneId: Id; agent: AgentKind; commentIds: Id[]; phase: 'sending' | 'queued' | 'received' | 'paused' | 'review' | 'replied' }
  | { type: 'capture.updated'; laneId: Id; versionId: Id; phase: 'updating' | 'ready' | 'failed'; note?: string }
  // Lanes
  | { type: 'lane.registered'; lane: Lane }
  // What an agent does. Each harness gets an adapter that turns its own events into these.
  | { type: 'turn.started'; turnId: Id; laneId: Id; sessionId: string }
  /**
   * `stills`: subject keys of the stills whose code ran in this file when they were last drawn (from the
   * compiler's coverage on the agent's Mac). Absent when nothing is known, as on a web lane.
   */
  | { type: 'file.changed'; laneId: Id; sessionId: string; path: string; tool: string; stills?: string[] }
  | { type: 'agent.message'; laneId: Id; sessionId: string; text: string }
  /**
   * The lane's agent wants to do something nothing allows yet. `summary` is what it would do, as exactly as is
   * safe to show (a command, with anything that looks like a key masked). Only the Mac's owner may answer.
   */
  | { type: 'approval.needed'; laneId: Id; sessionId: string; requestId: Id; tool: string; summary: string }
  /**
   * The owner's answer, or the Mac saying nobody answered in time (`expired`, from the Mac only). `signed`: by the
   * owner's browser key, when it comes from the shared canvas. A Mac takes an answer from the room only signed.
   */
  | { type: 'approval.answered'; requestId: Id; answer: 'allow' | 'deny' | 'expired'; signed?: DeviceSig }
  | { type: 'turn.ended'; laneId: Id; sessionId: string; versionId?: Id; summary: string }
  // What the app looks like
  | { type: 'version.created'; version: Version }
  /** How far a version is from the base, measured after it was made (git.ts `baseDistance`). Its own Mac's word. */
  | { type: 'version.measured'; laneId: Id; versionId: Id; base: VersionBase }
  | { type: 'map.updated'; laneId: Id; versionId?: Id; map: ScreenMap }
  | { type: 'frame.captured'; frame: Frame }
  /**
   * Several stills of one state at once (the other sizes of a preview): what they share is said once in `common`,
   * and each of `frames` holds only what is its own. `framesOf` gives the whole frames.
   */
  | { type: 'frames.captured'; common: Partial<Frame>; frames: Partial<Frame>[] }
  /**
   * The Mac that took a still says how it differs from its repository's base still of the same subject (the default
   * branch's checkout, `baseFrames`): the share of pixels, where (points), and the element regions that moved or are
   * only in one of them. A still that matches its base adds nothing to its row on the canvas. Said again when the base
   * changes.
   */
  | { type: 'frame.compared'; laneId: Id; frameId: Id; baseFrameId: Id; ratio: number; boxes: Rect[]; moved: string[] | null }
  /**
   * The room saw a checkout of its repository on a default branch, at this entry's time; `cleared` when it left one
   * or retired, so coming back is dated anew. Written by the room alone and sent to every Mac, the lane's own
   * included, so all of them order a repository's checkouts the same way and no Mac can date itself into being the
   * base (`baseLane`).
   */
  | { type: 'lane.seen'; laneId: Id; cleared?: true }
  /**
   * The lane's app, built for the simulator at that version, is in the room's storage for others to pull and run.
   * `sha256` is the hex hash of the zip that was uploaded. A Mac that pulls it checks the bytes against it, and
   * refuses a build without one.
   */
  | { type: 'build.published'; laneId: Id; versionId: Id; bundleId: string; bytes: number; sha256?: string }
  // Comments. An agent's reply is a comment with `reply` set.
  | { type: 'thread.opened'; thread: Thread; comment: Comment }
  | { type: 'comment.added'; comment: Comment }
  /** A tagged comment was handed to the lane's agent. Until then the canvas shows it as waiting for that Mac. */
  | { type: 'comment.delivered'; commentId: Id; sessionId: string }
  | { type: 'thread.resolved'; threadId: Id }
  | { type: 'thread.reopened'; threadId: Id }
  /**
   * A thread an agent was tagged in is that agent's: replies reach it without a new tag.
   * `released: true` takes the thread back for people; `false` hands it to the agent again.
   */
  | { type: 'thread.released'; threadId: Id; released: boolean }
  /** A Mac's owner sets what one person may do on that Mac. Signed like an answer when it comes from the shared canvas. */
  | { type: 'grant.changed'; host: Id; person: Id; level: Level; signed?: DeviceSig }
  /**
   * Someone was taken off the canvas. Only the room writes this, as itself. From then on they may do nothing on any
   * Mac (level 0), until a Mac's owner grants them something again. What they wrote before stays with people.
   */
  | { type: 'member.removed'; personId: Id; /** On a Mac's own log: the canvas whose room said it, set by that Mac as it copies it down. It counts on that canvas's projects alone. */ canvas?: Id }
  /**
   * The lane's Mac holds these comments back from its agent, and says why. Today: the open chat runs in a mode
   * that lets the agent act without asking, and the comments are not from the Mac's owner. No ids clears it.
   */
  | { type: 'delivery.held'; laneId: Id; agent: AgentKind; commentIds: Id[]; note?: string }
  /**
   * A comment asked an agent for something, from someone who may not prompt it. The Mac's owner answers:
   * approved, and it reaches the agent as written; rejected, and it never does.
   */
  | { type: 'comment.answered'; commentId: Id; answer: 'approved' | 'rejected' }
  /** A person has looked at a thread. What was said in it up to now no longer needs to reach them another way. */
  | { type: 'thread.seen'; threadId: Id }
  // Pen
  | { type: 'stroke.added'; stroke: Stroke }
  | { type: 'stroke.removed'; strokeId: Id }
  // Pictures pasted or dropped onto the canvas. The bytes are uploaded first; the op carries their hash.
  | { type: 'media.added'; media: Media }
  | { type: 'media.removed'; mediaId: Id }
  // Iterations: one screen, tried a few ways at once.
  /** A person asks for takes. The lane's Mac checks they may prompt its agent before anything runs. */
  | { type: 'iteration.asked'; iteration: { id: Id; laneId: Id; anchor: { screenId: string; stateId?: string }; prompt: string; count: number } }
  /** The Mac has written one direction per take and forked the lane's version for them. */
  | { type: 'iteration.planned'; iterationId: Id; fromVersionId: Id; takes: { id: Id; letter: string; direction: string }[] }
  | { type: 'take.updated'; iterationId: Id; takeId: Id; status: Take['status']; note?: string; versionId?: Id }
  /** A note from the Mac, such as why a pick could not be done. Leaves the iteration open. */
  | { type: 'iteration.noted'; iterationId: Id; note: string }
  /** A person picks a take to bring into the lane, or none (`takeId: null`) to let them all go. */
  | { type: 'iteration.decided'; iterationId: Id; takeId: Id | null }
  | { type: 'iteration.ended'; iterationId: Id; outcome: 'picked' | 'dropped' | 'failed'; takeId?: Id; versionId?: Id; note?: string }
  // Waking a lane's agent from the canvas, when nobody has it open on the Mac.
  /** A person asks the lane's Mac to wake its agent. The Mac checks they may start processes on it before anything runs. */
  | { type: 'agent.wakeAsked'; laneId: Id; agent?: 'claude' | 'codex' }
  /**
   * The Mac says where its agent stands: awake until `until` (it runs a turn for anything that reaches it until
   * then), or asleep again (`until: null`). `note` says why it could not wake, when it could not.
   */
  | { type: 'agent.awake'; laneId: Id; until: Time | null; note?: string }
  /** The lane's owner lets people who may prompt its agent see its conversation on the canvas, or stops. */
  | { type: 'lane.chatShared'; laneId: Id; shared: boolean }
  // Browsers that may answer for a Mac's owner from the shared canvas.
  /**
   * A browser offers its public key, so its person can sign answers with it. `deviceId` is `dv_` and the first 24 hex
   * characters of the SHA-256 of `x.y` (signing.ts), so an id cannot be paired with another key unnoticed.
   */
  | { type: 'device.offered'; personId: Id; deviceId: Id; publicKey: DeviceKey; name: string }
  /** A Mac says it trusts that browser, or no longer does. Said by the Mac only: its owner decided on the Mac itself. */
  | { type: 'device.trusted'; deviceId: Id; trusted: boolean }
  // Running a change made for someone who may not start processes on the lane's Mac.
  /**
   * The lane's Mac holds back building and running this version: it holds a change asked for by someone below
   * level 3 there. `laneId` may be a take's id. A newer one replaces it.
   */
  /** `firstBuild`: it is also the checkout's first build here, asked as a question of its own on the same card. */
  /** `others`: everyone else whose request is in the change, after `by`. `mine`: the owner's own edits are in it too. */
  /** `declined`: the owner said no to an earlier version of it, and the no stands on this one: who said it. */
  /** `since`: when the first request in it was delivered. */
  /** `also`: the other worktrees of the same repository changed since, each at the version a yes builds: one card for all. */
  /** `unread`: Avec could not read a worktree's change while requests waited, and why: a yes builds nothing until it can. */
  /** `closes`: its Mac closes the card once a yes is carried out (`run.closed`), so a page can tell a yes it never took. */
  | { type: 'run.waiting'; laneId: Id; versionId: Id; by: { id: Id; name: string }; others?: { id: Id; name: string }[]; firstBuild?: true; mine?: true; declined?: Id; since?: Time; also?: { laneId: Id; versionId: Id }[]; unread?: string; working?: true; closes?: true; again?: true; guarded?: true; tree?: string; changed?: string[]; changedMore?: number; /** Every change, up to MAX_CHANGES, with how it changed: the owner's alone. */ changes?: { path: string; how: 'added' | 'removed' | 'changed' | 'mode' }[]; changeCount?: number; /** Every project on the Mac is guarded with this one: the words reached a chat Avec could not name. */ wide?: true; /** Guarded, and its map serves from the owner's own dev server, which Avec does not show then. */ ownServer?: true }
  /**
   * The Mac's owner says yes: build and run it, and its first build too if the card asks that. `firstBuild`: a yes to
   * the first build alone, while the change itself stays waiting or said no to. `back`: after a no, Back to normal:
   * the owner fixed or reverted it by hand, and what is there now is theirs. Signed when from the shared canvas.
   * `card`: the card it was given on (its `at`), and `after`: that card's no, when it was said no to then. An answer
   * for a card since replaced, or since said no to, is refused.
   */
  | { type: 'run.allowed'; laneId: Id; versionId: Id; firstBuild?: true; back?: true; card?: Time; after?: Time; signed?: DeviceSig }
  /** The Mac's owner says no: the change stays unbuilt, and whoever asked is told. */
  | { type: 'run.declined'; laneId: Id; versionId: Id; card?: Time; signed?: DeviceSig }
  /** The Mac takes a card away: its repository's one card is on another worktree now, or nothing waits there any more. */
  | { type: 'run.closed'; laneId: Id }
  /** The Mac took a yes that waits for this running turn to end before it builds. The Mac's own word only. */
  | { type: 'run.queued'; laneId: Id; versionId: Id; turnId: Id };

export type OpType = Op['type'];

export interface LogEntry {
  /** Counts up by one per canvas, starting at 1. */
  seq: number;
  at: Time;
  /** Set by whoever holds the log, never taken from the sender's own claim. */
  actor: Actor;
  op: Op;
  /**
   * In the room's log: the host this entry was born on, and its number in that host's own log.
   * A host's entries are born locally and forwarded, so the Mac never waits for the network.
   */
  origin?: { host: Id; seq: number };
  /** In a host's log: the room's number for an entry that was born in the room and copied down. */
  room?: number;
}

/** Ops a person's canvas may propose. Everything else comes from the host's daemon. */
const personOps: ReadonlySet<OpType> = new Set([
  'thread.opened',
  'comment.added',
  'thread.resolved',
  'thread.reopened',
  'thread.released',
  'grant.changed',
  'comment.answered',
  'thread.seen',
  'stroke.added',
  'stroke.removed',
  'media.added',
  'media.removed',
  'iteration.asked',
  'iteration.decided',
  'agent.wakeAsked',
  'lane.chatShared',
  'approval.answered',
  'device.offered',
  'run.allowed',
  'run.declined',
]);

/**
 * Whether a person may propose this op. A person can never post an agent's reply,
 * and can never speak as someone else: the log holder overwrites the author.
 */
export function mayPropose(op: Op): boolean {
  if (!personOps.has(op.type)) return false;
  if (op.type === 'thread.opened' || op.type === 'comment.added') return op.comment.reply === undefined;
  return true;
}

/** The whole frames of a `frame.captured` or a `frames.captured`: each part laid over what they share. */
export function framesOf(op: Op): Frame[] {
  if (op.type === 'frame.captured') return [op.frame];
  if (op.type !== 'frames.captured') return [];
  return op.frames.map((part) => ({ ...op.common, ...part, subject: { ...op.common.subject, ...part.subject } }) as Frame);
}
