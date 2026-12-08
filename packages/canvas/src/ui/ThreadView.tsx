import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { resendId, type Pending } from '../model/resend.ts';
import { Avatar, useDirectory } from './People.tsx';
import { actorName } from '../model/people.ts';
import { authorName, describeAnchor } from '../model/inbox.ts';
import { commentsOf, sameStills, versionName, type Actor, type Anchor, type CanvasState, type Comment, type Frame, type Lane, type Op, type ScreenMap, type Thread } from '@avec/protocol';
import { askedInstead, askMineAnchor, askMineText } from '../model/together.ts';
import { stillName } from '../chrome.ts';
import { agentApp, agentName, agentState, answersReplies, isAgentReply, newId, replyStatusLabel, textParts, threadAgent, type AgentState } from '../model/threads.ts';
import { timeAgo } from '../model/time.ts';
import { changedInVersion, framesOfVersion, versionForReply } from '../model/versions.ts';
import type { ProposeResult } from '../store/source.ts';
import { useListening } from './listening.ts';
import { requestLine } from '../model/asks.ts';
import { Composer } from './Composer.tsx';
import { CheckCircleFilledIcon, CheckCircleIcon, ChevronLeft, CloseIcon, CompareIcon, LinkIcon, MoonIcon, MoreDotsLightIcon, SunIcon } from './icons.tsx';
import { Tooltip } from './Tooltip.tsx';
import { AgentMark } from './AgentFace.tsx';

/** Stills arrive about 20 s after a turn ends. Until this long after the version, say they are coming. */
const CAPTURE_WAIT_MS = 90_000;


/** A reply whose version an earlier reply in the thread already showed: its list would only repeat. */
function sameVersionAsBefore(state: CanvasState, thread: Thread, comments: readonly Comment[], i: number): boolean {
  const mine = comments[i]?.reply ? versionForReply(state, thread.anchor.laneId, comments[i]!.reply!)?.id : undefined;
  if (!mine) return false;
  return comments.slice(0, i).some((c) => c.reply && versionForReply(state, thread.anchor.laneId, c.reply)?.id === mine);
}

/** Where a thread's request stands, in a word or two, after the agent's name. */
function shortState(s: AgentState): string {
  switch (s.kind) {
    case 'note':
      return 'Open';
    case 'waiting':
      return 'Waiting';
    case 'working':
      return 'Working on it';
    case 'replied':
      return replyStatusLabel(s.status);
  }
}


/** "Card · Card" says the same thing twice: once is enough. Parts repeated one after another are kept once. */
export function sayOnce(where: string): string {
  return where.split(' · ').filter((part, i, all) => i === 0 || part.toLowerCase() !== all[i - 1]!.toLowerCase()).join(' · ');
}

export function CommentText({ text }: { text: string }) {
  return (
    <>
      {textParts(text).map((part, i) =>
        part.kind === 'tag' ? (
          <span key={i} className="tag" data-agent={part.agent || undefined}>{part.text}</span>
        ) : part.kind === 'code' ? (
          <code key={i}>{part.text}</code>
        ) : (
          <Fragment key={i}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

interface ThreadViewProps {
  state: CanvasState;
  thread: Thread;
  imageBase: string;
  now: number;
  propose(op: Op): Promise<ProposeResult>;
  onClose(): void;
  /** Shows a frame on the canvas, compared with the one before it. */
  onShowCompare(frame: Frame): void;
  /** Stills shown as before and after now. */
  comparing: ReadonlySet<string>;
  /** Present after a jump to another still: goes back to the still the thread is about. */
  onBack?: (() => void) | undefined;
  /** Puts a link to this thread on the clipboard. */
  onCopyLink(): void;
  /** Whether the one looking may resolve, reopen or release it: its author, its Mac's owner, or the canvas's owner. */
  mayChange?: boolean;
  /** Shown in the comments panel in place of the list: goes back to the list. */
  onList?: (() => void) | undefined;
  /** On someone else's checkout: the viewer's own checkout of the same project, to ask the same there instead. */
  askMine?: Lane | null | undefined;
  /** Opens another thread: the one this was asked instead of, or one asked instead of this. */
  onOpenThread?: ((threadId: string, laneId?: string) => void) | undefined;
  /** Asking instead, whose words would guard the viewer's project: the original's author, below level 3 on it. */
  askMineGuardedBy?: string | undefined;
}

export function ThreadView({ state, thread, now, propose, onClose, onShowCompare, comparing, onBack, onCopyLink, mayChange = true, onList, askMine, onOpenThread, askMineGuardedBy }: ThreadViewProps) {
  const dir = useDirectory();
  const comments = commentsOf(state, thread.id);
  const lane = state.lanes[thread.anchor.laneId];
  const map = state.maps[thread.anchor.laneId];
  const anchor = describeAnchor(thread.anchor, map, (thread.strokes?.length ?? 0) > 0);
  const agent = agentState(state, thread.id);
  const resolved = thread.status === 'resolved';
  const listening = useListening();
  const desktop = threadAgent(state, thread.id) === 'codex' ? listening.desktop?.(thread.anchor.laneId) : undefined;
  // Held up by the rule: waiting for the Mac's owner to allow it, refused, or its Mac offline. Takes precedence.
  const held = resolved ? null : listening.request(thread.id);
  // Asked, and nobody there to pick it up: no agent session is open in the lane and no turn is running.
  const unheard = !desktop && !held && !resolved && agent.kind === 'waiting' && listening.absent(thread.anchor.laneId);
  const answer = (commentId: string, approved: boolean) => propose({ type: 'comment.answered', commentId, answer: approved ? 'approved' : 'rejected' });
  // Once a person tagged the agent here, the thread is the agent's: every reply goes to it, tagged or not,
  // until someone takes it back for people with the switch in the thread's state line.
  const owner = threadAgent(state, thread.id);
  const work = owner ? state.work?.[`${thread.anchor.laneId}:${owner}`] : undefined;
  const deliveryLine = work && (work.phase === 'paused' || work.phase === 'review' || work.commentIds.some((id) => state.comments[id]?.threadId === thread.id))
    ? (work.phase === 'replied' && agent.kind !== 'replied' ? 'Queued for chat' : { sending: 'Sending to chat', queued: 'Queued in chat', received: 'Received in chat', paused: 'Paused', review: 'Delivery needs review', replied: 'Replied' }[work.phase]) : undefined;
  const answering = answersReplies(state, thread.id);
  const release = () => propose({ type: 'thread.released', threadId: thread.id, released: answering !== undefined });

  const pending = useRef<Pending | null>(null);
  const send = async (text: string): Promise<string | null> => {
    // The same text sent again after a failure keeps its id: if the first try reached the Mac, it is not added twice.
    const attempt = (pending.current = resendId(pending.current, `${thread.id}\n${text}`, () => newId('cm')));
    if (!state.comments[attempt.id]) {
      const comment = { id: attempt.id, threadId: thread.id, author: { kind: 'system' } as Actor, text, mentions: [], createdAt: 0 };
      const added = await propose({ type: 'comment.added', comment });
      // Refused as a reused id: the earlier try got there after all.
      if (!added.ok && !/reused id/i.test(added.reason)) return added.reason;
    }
    pending.current = null;
    if (resolved && mayChange) {
      const reopened = await propose({ type: 'thread.reopened', threadId: thread.id });
      if (!reopened.ok) return reopened.reason;
    }
    return null;
  };

  const toggle = async () => {
    await propose({ type: resolved ? 'thread.reopened' : 'thread.resolved', threadId: thread.id });
  };

  // Ask mine instead: the same request as a new thread of the viewer's own, on their own checkout. This thread and
  // whoever's agent it went to are left as they are.
  const [asking, setAsking] = useState(false);
  const asked = useRef<Pending | null>(null);
  const askInstead = async (text: string): Promise<string | null> => {
    if (!askMine) return 'No checkout of yours to ask on.';
    const attempt = (asked.current = resendId(asked.current, `${thread.id}\n${askMine.id}\n${text}`, () => newId('th')));
    const id = attempt.id;
    if (!state.threads[id]) {
      const opened = await propose({
        type: 'thread.opened',
        thread: { id, anchor: askMineAnchor(state, thread.anchor, askMine.id), status: 'open', createdAt: 0, askedFrom: thread.id },
        comment: { id: `cm${id.slice(2)}`, threadId: id, author: { kind: 'system' }, text, mentions: [], createdAt: 0 },
      });
      if (!opened.ok && !/reused id/i.test(opened.reason)) return opened.reason;
    }
    asked.current = null;
    setAsking(false);
    onOpenThread?.(id, askMine.id);
    return null;
  };
  const original = thread.askedFrom ? state.threads[thread.askedFrom] : undefined;
  const firstAuthor = (t: Thread) => {
    const first = commentsOf(state, t.id)[0];
    return first ? actorName(first.author, dir) : 'Someone';
  };
  const repeats = askedInstead(state, thread.id);
  const prefill = askMine && asking ? askMineText(state, thread) : undefined;

  const agentMenu = owner && mayChange ? owner : undefined;
  const stateKind = resolved ? 'resolved' : agent.kind === 'replied' ? agent.status : agent.kind;
  // A status is said once: this line only while something is under way or waits (an agent has it, a request waits
  // for someone or for a Mac). A reply's own badge says how it went; the check in the head says it is resolved.
  const inProgress = !resolved && (!!held || unheard || (!!owner && (agent.kind === 'waiting' || agent.kind === 'working')) || (!!deliveryLine && agent.kind !== 'replied') || (!!desktop && agent.kind !== 'replied'));

  return (
    <aside className="panel thread-panel" aria-label="Thread" data-docked={onList ? true : undefined}>
      <header className="thread-head">
        {onList && (
          <IconAction label="Back to all comments" onClick={onList} className="thread-list-back">
            <ChevronLeft />
          </IconAction>
        )}
        <div className="thread-title">
          <h2>{sayOnce(anchor.where)}</h2>
          <p className="thread-what">{!thread.anchor.web && anchor.what.includes('.') ? <code>{anchor.what}</code> : anchor.what}</p>
          {onBack && (
            <button type="button" className="back-link" onClick={onBack}>
              Back to this comment’s screen
            </button>
          )}
        </div>
        <div className="thread-actions">
          {mayChange && (
            <IconAction label={resolved ? 'Reopen' : 'Resolve'} shortcut="R" onClick={() => void toggle()} pressed={resolved} className="thread-resolve">
              {resolved ? <CheckCircleFilledIcon /> : <CheckCircleIcon />}
            </IconAction>
          )}
          <IconAction label="Copy a link to this comment" onClick={onCopyLink}>
            <LinkIcon />
          </IconAction>
          {agentMenu && (
            <MoreMenu>
              {(close) => (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  className="thread-menu-row"
                  aria-checked={answering !== undefined}
                  onClick={() => { close(); void release(); }}
                >
                  <span className="thread-menu-text">
                    <span>{answering ? `${agentName(agentMenu)} answers replies here` : 'Replies stay between people'}</span>
                    <span className="thread-menu-sub">{answering ? `Take the thread back: replies stay between people, and only a tag reaches ${agentName(agentMenu)}` : `Hand the thread back: ${agentName(agentMenu)} answers every reply here`}</span>
                  </span>
                  <span className="switch-track" aria-hidden="true" />
                </button>
              )}
            </MoreMenu>
          )}
          {!onList && (
            <IconAction label="Close" shortcut="Esc" onClick={onClose}>
              <CloseIcon />
            </IconAction>
          )}
        </div>
      </header>

      <ThreadBody>
        {inProgress && (
          <div className="thread-state" data-kind={stateKind} data-unheard={unheard || held?.kind === 'offline' || undefined} data-held={held?.kind}>
            <span className="thread-gutter"><span className="dot" data-kind={stateKind} /></span>
            <span className="thread-state-text">{resolved ? 'Resolved' : held ? requestLine(held) : owner && deliveryLine && agent.kind !== 'replied' ? `${agentName(owner)} · ${deliveryLine}` : desktop && agent.kind !== 'replied' ? desktop.phase === 'error' ? 'Codex · Delivery needs attention' : agent.kind === 'waiting' ? 'Codex · Sending to app chat' : 'Codex · Sent to app chat' : unheard ? `${agentName(owner ?? (agent.kind === 'waiting' ? agent.agent : 'claude'))} · Nobody is listening` : owner ? `${agentName(owner)} · ${shortState(agent)}` : shortState(agent)}</span>
          </div>
        )}

        {unheard && agent.kind === 'waiting' && (
          <p className="unheard">
            Open {agentApp(agent.agent)} in <code>{listening.folder(thread.anchor.laneId)}</code> to pick it up.
          </p>
        )}

        {(original || repeats.length > 0) && (
          <div className="thread-links">
            {original && (
              <button type="button" className="back-link" onClick={() => onOpenThread?.(original.id)} disabled={!onOpenThread}>
                Asked instead of {firstAuthor(original)}’s thread on {state.lanes[original.anchor.laneId]?.branch ?? 'their checkout'}
              </button>
            )}
            {repeats.slice(0, SHOWN_REPEATS).map((t) => (
              <button key={t.id} type="button" className="back-link" onClick={() => onOpenThread?.(t.id)} disabled={!onOpenThread}>
                {firstAuthor(t)} asked on {state.lanes[t.anchor.laneId]?.branch ?? 'their checkout'} instead
              </button>
            ))}
            {repeats.length > SHOWN_REPEATS && <span className="thread-links-more">{repeats.length - SHOWN_REPEATS} more asked instead</span>}
          </div>
        )}

        <ol className="comments">
          {comments.map((c, i) => (
            <li key={c.id} className="comment" data-reply={isAgentReply(c) || undefined}>
              <span className="thread-gutter">
                {c.author.kind === 'person' ? <Avatar id={c.author.id} name={c.author.name} size={24} /> : c.author.kind === 'agent' ? (
                  <span className="thread-agent" data-agent={c.author.agent}><AgentMark agent={c.author.agent} /></span>
                ) : <span className="thread-agent" data-agent="none" />}
              </span>
              <div className="comment-body">
                <div className="comment-head">
                  <span className="comment-author">{actorName(c.author, dir)}</span>
                  <span className="comment-time">{timeAgo(c.createdAt, now)}</span>
                  {c.reply && <span className="status" data-status={c.reply.status}>{replyStatusLabel(c.reply.status)}</span>}
                </div>
                <p className="comment-text">
                  <CommentText text={c.text} />
                </p>
                {held?.commentId === c.id && held.kind === 'asking' && held.mine && (
                  <div className="ask-answer">
                    <span>{actorName(c.author, dir)} may not prompt {agentName(held.agent)} on your Mac.</span>
                    <span className="ask-buttons">
                      <button type="button" className="text-button" onClick={() => void answer(c.id, false)}>
                        Don’t allow
                      </button>
                      <button type="button" className="text-button" data-strong onClick={() => void answer(c.id, true)}>
                        Allow
                      </button>
                    </span>
                  </div>
                )}
                {held?.commentId === c.id && held.kind === 'rejected' && <p className="ask-quiet">Not passed on to {agentName(held.agent)}</p>}
                {isAgentReply(c) && c.reply && !sameVersionAsBefore(state, thread, comments, i) && (
                  <Proof state={state} thread={thread} reply={c} now={now} comparing={comparing} onShowCompare={onShowCompare} />
                )}
              </div>
            </li>
          ))}
        </ol>
      </ThreadBody>

      <footer className="thread-foot">
        {askMine && asking ? (
          <div className="ask-mine">
            <div className="ask-mine-head">
              <span>On your checkout, {askMine.branch}. {firstAuthor(thread)}’s thread stays as it is.</span>
              <button type="button" className="text-button" onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
            {askMineGuardedBy && <p className="ask-mine-note">{askMineGuardedBy}’s words: your project will be guarded.</p>}
            {prefill && prefill.removed > 0 && <p className="ask-mine-note">{prefill.removed === 1 ? '1 invisible formatting character was' : `${prefill.removed} invisible formatting characters were`} taken out.</p>}
            <Composer
              draftKey={`ask-mine:${thread.id}`}
              initial={prefill?.text ?? ''}
              tall
              placeholder="Ask on your checkout"
              action="Ask"
              agent={askMine.agent}
              laneId={askMine.id}
              autoFocus
              onSend={askInstead}
              quietHint
            />
          </div>
        ) : (
          <>
            {askMine && (
              <Tooltip tip={`Open the same request as your own thread on ${askMine.branch}`} wide>
                <button type="button" className="text-button ask-mine-open" onClick={() => setAsking(true)}>
                  Ask mine instead
                </button>
              </Tooltip>
            )}
            <Composer
              draftKey={`thread:${thread.id}`}
              placeholder={resolved ? 'Reopen with a note' : 'Reply'}
              action={resolved ? 'Reopen' : undefined}
              agent={lane?.agent}
              agentGets={answering}
              laneId={thread.anchor.laneId}
              onSend={send}
              quietHint
            />
          </>
        )}
      </footer>
    </aside>
  );
}

/** An icon button of the panel: its name read aloud and shown in our tooltip, with its key when it has one. */
function IconAction({ label, shortcut, onClick, pressed, className, children }: { label: string; shortcut?: string; onClick(): void; pressed?: boolean; className?: string; children: ReactNode }) {
  return (
    <Tooltip tip={<>{label}{shortcut && <kbd className="tip-key">{shortcut}</kbd>}</>}>
      <button type="button" className={`icon-button thread-icon${className ? ` ${className}` : ''}`} onClick={onClick} aria-label={label} aria-pressed={pressed} aria-keyshortcuts={shortcut === 'Esc' ? 'Escape' : shortcut}>
        {children}
      </button>
    </Tooltip>
  );
}

/** More of the thread's actions, behind one button: a small menu under it that Escape or a click elsewhere closes. */
function MoreMenu({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('pointerdown', away, true);
    root.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true });
    return () => removeEventListener('pointerdown', away, true);
  }, [open]);
  const close = () => {
    setOpen(false);
    root.current?.querySelector<HTMLElement>('.thread-more')?.focus({ preventScroll: true });
  };
  return (
    <div className="thread-more-wrap" ref={root} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); e.preventDefault(); close(); } }}>
      <Tooltip tip="More">
        <button type="button" className="icon-button thread-icon thread-more" aria-label="More" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((o) => !o)}>
          <MoreDotsLightIcon />
        </button>
      </Tooltip>
      {open && (
        <div className="thread-menu" role="menu" id={id} aria-label="More">
          {children(close)}
        </div>
      )}
    </div>
  );
}

/**
 * The conversation, scrolled on its own between the head and the composer. A soft edge shows at whichever end has more.
 * It opens at the end, where the latest reply is.
 */
function ThreadBody({ children }: { children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ top: false, bottom: false });
  const measure = () => {
    const b = el.current;
    if (!b) return;
    const top = b.scrollTop > 1, bottom = b.scrollTop + b.clientHeight < b.scrollHeight - 1;
    setEdges((e) => (e.top === top && e.bottom === bottom ? e : { top, bottom }));
  };
  useLayoutEffect(() => {
    const b = el.current;
    if (!b) return;
    b.scrollTop = b.scrollHeight;
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(b);
    if (b.firstElementChild) seen.observe(b.firstElementChild);
    return () => seen.disconnect();
  }, []);
  return (
    <div className="thread-body" ref={el} onScroll={measure} data-more-above={edges.top || undefined} data-more-below={edges.bottom || undefined}>
      <div className="thread-body-in">{children}</div>
    </div>
  );
}

const SHOWN = 8;
/** Threads asked instead of this one, listed by name before the rest are counted. */
const SHOWN_REPEATS = 3;

/** Which threads' lists this viewer opened: theirs alone, for this page's life. */
const openLists = new Set<string>();

/**
 * What changed with an agent's reply, in one line: how many screens changed in its version, and their names.
 * A name moves the canvas to that still and shows it as before and after, on the still itself.
 */
function Proof({ state, thread, reply, now, comparing, onShowCompare }: {
  state: CanvasState;
  thread: Thread;
  reply: Comment;
  now: number;
  comparing: ReadonlySet<string>;
  onShowCompare(frame: Frame): void;
}) {
  const [all, setAll] = useState(false);
  const [, rerender] = useState(0);
  const version = reply.reply ? versionForReply(state, thread.anchor.laneId, reply.reply) : undefined;
  const changed = useMemo(
    () => (version ? changedInVersion(state, version.id, thread.anchor.screenId) : { screens: [], recaptured: [] }),
    // The state is changed in place; its sequence number says when.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, state.seq, version?.id, thread.anchor.screenId],
  );
  if (!reply.reply?.turnId && !reply.reply?.versionId) return null;
  if (!version) return <p className="proof-note">Before and after appear when this turn ends.</p>;
  const map = state.maps[thread.anchor.laneId];
  const { screens, recaptured } = changed;
  const steps = recaptured.length === 1 ? '1 flow step was re-captured' : `${recaptured.length} flow steps were re-captured`;
  if (screens.length === 0) {
    if (recaptured.length === 0 && sameStills(state, version.id).length === 1 && framesOfVersion(state, version.id).length === 0 && now - version.createdAt < CAPTURE_WAIT_MS) {
      return <p className="proof-note">{versionName(state, version)} is in. Its stills are being captured.</p>;
    }
    return <p className="proof-note">No screen changed in {versionName(state, version)}.{recaptured.length ? ` ${steps}.` : ''}</p>;
  }
  const list = all ? screens : screens.slice(0, SHOWN);
  // Stills of one screen in light and in dark share a name: each says which it is.
  const both = new Set(screens.map((f) => f.subject.appearance ?? 'light')).size > 1;
  const listKey = `${thread.id}:${version.id}`;
  const open = openLists.has(listKey);
  const toggle = () => {
    if (open) openLists.delete(listKey);
    else openLists.add(listKey);
    rerender((n) => n + 1);
  };
  const listId = `proof-${version.id}`;
  return (
    <div className="proof">
      <button type="button" className="proof-line" aria-expanded={open} aria-controls={listId} onClick={toggle}>
        <span className="disclosure" aria-hidden="true" />
        Changed {screens.length === 1 ? '1 screen' : `${screens.length} screens`} in {versionName(state, version)}
      </button>
      {open && (
      <div id={listId}>
      <ul className="proof-list">
        {list.map((frame) => (
          <li key={frame.id}>
            <Tooltip tip={both ? `Show before and after on the ${frame.subject.appearance === 'dark' ? 'dark' : 'light'} still` : 'Show before and after on the still'}>
              <button type="button" onClick={() => onShowCompare(frame)} data-on={comparing.has(frame.id) || undefined} aria-pressed={comparing.has(frame.id)} aria-label={both ? `${stillName(frame, map)}, ${frame.subject.appearance === 'dark' ? 'dark' : 'light'}` : undefined}>
                {both ? frame.subject.appearance === 'dark' ? <MoonIcon /> : <SunIcon /> : <CompareIcon />}
                <span>{stillName(frame, map)}</span>
              </button>
            </Tooltip>
          </li>
        ))}
        {!all && screens.length > SHOWN && (
          <li>
            <button type="button" className="proof-more" onClick={() => setAll(true)}>
              <span>{screens.length - SHOWN} more</span>
            </button>
          </li>
        )}
      </ul>
      {recaptured.length > 0 && <p className="proof-note">{steps}.</p>}
      </div>
      )}
    </div>
  );
}

export { authorName, describeAnchor } from '../model/inbox.ts';
