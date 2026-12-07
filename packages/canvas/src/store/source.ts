// Where log entries come from. The store does not care which: a fixture file in development,
// the daemon's WebSocket in private mode, the shared room later.
import type { Progress } from '@avec/protocol';
import type { ChatItem, LogEntry, Op, Presence } from '@avec/protocol';
import type { ChatTarget, ConversationCommand, ConversationResult, ConversationUpdate, SelectedPick } from '@avec/protocol';

/** Where the log comes from: a fixture file, the daemon on this Mac, or the shared room. */
export type SourceName = 'fixture' | 'daemon' | 'room';

export type SourceStatus =
  /** Nothing has arrived yet. */
  | 'connecting'
  /** Caught up, and new entries arrive as they happen (or, for the fixture, that is all there is). */
  | 'ready'
  /** The connection dropped after it was ready. It is being retried. */
  | 'reconnecting'
  /** It never worked. */
  | 'failed';

export interface SourceSink {
  conversation?(update: ConversationUpdate): void;
  /** The last sequence number the store already has. */
  seq(): number;
  /**
   * Entries in order. Returns false when they do not follow what the store has (a gap),
   * so the source can ask again from `seq()`.
   */
  entries(entries: LogEntry[]): boolean;
  /** Drops everything held. Called when the log on the other side is not the one these entries came from. */
  reset(): void;
  /** The name of the log what is held came from, when it was kept in the browser. */
  knownLogId?(): string | undefined;
  /** The other side named its log. */
  logIdIs?(logId: string): void;
  /**
   * The welcome came: the store shows what this browser kept only if it was kept for this person and this log.
   * `dropped`: it was not, so the source asks again from the start.
   */
  welcomed?(info: { person?: string; logId?: string }): 'kept' | 'dropped' | 'none';
  status(status: SourceStatus): void;
  /**
   * The lanes where an agent session is idle and waiting for comments, as the daemon last said. Null when it is
   * not known (not said yet, or the connection dropped). Not part of the log.
   */
  listening?(lanes: string[] | null): void;
  /** Where delivery and captures stand now, as the daemon or the room last said. Not part of the log. */
  progress?(progress: Progress): void;
  /** The Macs connected right now, as the room last said; null when not known. Not part of the log. */
  hosts?(online: string[] | null): void;
  /** On a Mac's own page, while it shares: which Mac this is in the room, and who owns it there. */
  you?(you: You | null): void;
  /** Other people on a shared canvas: who is here, where they point, who left; `drop` when the connection went. */
  people?(event: PeopleEvent): void;
  /** This Mac's agent asks the page to show a screen or a thread (`show_on_canvas`). Not part of the log. */
  show?(target: Shown): void;
  /** A Claude chat at work in a project of this Mac has never reported (`silent`), or must be restarted after the Fix. Owner's pages only. */
  reporting?(laneId: string, state: 'silent' | 'restart' | null): void;
  /** A hot reload stopped a project's preview host, and its simulator waits for the owner to restart it. Owner's pages only. */
  simulatorStopped?(laneId: string, stopped: boolean): void;
  /** Where a project's linked Claude chat stands, in its status line's words; null: none linked. Owner's pages only. */
  chatStatus?(laneId: string, words: string[] | null): void;
  /** Part of a lane's conversation with its agent, or why it cannot be shown. */
  chat?(laneId: string, items: readonly ChatItem[], reset: boolean, closed?: string): void;
}

export type PeopleEvent =
  | { t: 'here'; you: string; people: { conn: string; person: { id: string; name: string } }[] }
  | { t: 'presence'; conn: string; person: { id: string; name: string }; presence: Presence }
  | { t: 'left'; conn: string }
  | { t: 'drop' };

export interface You {
  host: string;
  owner: { id: string; name: string };
  /** Who owns the shared canvas, as the room told this Mac. */
  canvasOwner?: string;
}

/** What became of a proposed op: appended at `seq`, or refused with a reason in plain words. */
export type ProposeResult = { ok: true; seq: number } | { ok: false; reason: string };

/** A picture stored by whoever holds the log, named by the hash of its bytes. */
export type UploadResult = { ok: true; hash: string; width: number; height: number } | { ok: false; reason: string };

export interface SourceHandle {
  sendConversations?(targets: ChatTarget[]): boolean;
  conversationCommand?(command: ConversationCommand): Promise<ConversationResult>;
  stop(): void;
  /** Stores a PNG or JPEG, so an op can name it by its hash. */
  upload(file: Blob): Promise<UploadResult>;
  /** Asks for an op to be appended. Whoever holds the log decides, and sets the author and time. */
  propose(op: Op): Promise<ProposeResult>;
  /** Tells others on a shared canvas where we are. False when it could not go (not connected, or not a room). */
  sendPresence?(presence: Presence): boolean;
  /** The pictures of a lane on screen, by subject key: the daemon draws those first after a change. */
  sendInView?(laneId: string, keys: string[]): void;
  /** Asks for a lane's conversation with its agent, as it happens (null: stop). */
  sendChat?(laneId: string | null): boolean;
  /** Tells this Mac what its owner has selected on a lane, in words, for the chat's next prompt. */
  sendSelected?(laneId: string, pick: SelectedPick | null): boolean;
  /** Whether this Mac welcomed this page as its owner's own (not the viewer beside a chat). */
  ownerPage?(): boolean;
}

export interface LogSource {
  readonly name: SourceName;
  /** Prefix of image addresses: `${imageBase}/images/<hash>`. Empty for this page's own server. */
  readonly imageBase: string;
  /** Names this canvas's log for keeping it in the browser. Absent: nothing is kept. */
  readonly cacheKey?: string;
  start(sink: SourceSink): SourceHandle;
}

/** Where this Mac's agent asked the canvas to look: a screen (and state), or a thread. */
export interface Shown { laneId: string; screenId?: string; stateId?: string; threadId?: string }
