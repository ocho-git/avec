import { Fragment, useMemo } from 'react';
import { commentsOf, type Actor, type Anchor, type CanvasState, type Comment, type Frame, type Op, type ScreenMap, type Thread } from '@avec/protocol';
import { imageUrl } from '../images.ts';
import { agentName, agentState, agentStateLine, isAgentReply, lastAgentReply, newId, reopenedForAgent, replyStatusLabel, textParts } from '../model/threads.ts';
import { timeAgo } from '../model/time.ts';
import { framesOfVersion, versionForReply } from '../model/versions.ts';
import type { ProposeResult } from '../store/source.ts';
import { Composer } from './Composer.tsx';
import { CheckIcon, CloseIcon } from './icons.tsx';
import { Wipe } from './Wipe.tsx';

/** Stills arrive about 20 s after a turn ends. Until this long after the version, say they are coming. */
const CAPTURE_WAIT_MS = 90_000;

export function authorName(actor: Actor): string {
  if (actor.kind === 'person') return actor.name;
  if (actor.kind === 'agent') return agentName(actor.agent);
  return 'Avec';
}

export function describeAnchor(anchor: Anchor, map: ScreenMap | undefined): { where: string; what: string } {
  if (anchor.place) return { where: 'On the canvas', what: anchor.place.view === 'flows' ? 'Note in Flows' : 'Note in Grid' };
  const screen = map?.screens.find((s) => s.id === anchor.screenId);
  const state = screen?.states.find((s) => s.id === anchor.stateId);
  const where = [screen?.title ?? anchor.screenId, state && screen && screen.states.length > 1 ? state.title : ''].filter(Boolean).join(' · ');
  return { where: where || 'Canvas', what: anchor.element ?? 'Whole screen' };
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
}

export function ThreadView({ state, thread, imageBase, now, propose, onClose, onShowCompare }: ThreadViewProps) {
  const comments = commentsOf(state, thread.id);
  const lane = state.lanes[thread.anchor.laneId];
  const map = state.maps[thread.anchor.laneId];
  const anchor = describeAnchor(thread.anchor, map);
  const agent = agentState(state, thread.id);
  const resolved = thread.status === 'resolved';
  // After the agent has answered, a note that reopens the thread goes back to it, tagged or not.
  const lastReply = lastAgentReply(state, thread.id);
  const agentGets = lastReply?.author.kind === 'agent' && (resolved || reopenedForAgent(thread, lastReply)) ? lastReply.author.agent : undefined;

  const send = async (text: string): Promise<string | null> => {
    const comment = { id: newId('cm'), threadId: thread.id, author: { kind: 'system' } as Actor, text, mentions: [], createdAt: 0 };
    const added = await propose({ type: 'comment.added', comment });
    if (!added.ok) return added.reason;
    if (resolved) {
      const reopened = await propose({ type: 'thread.reopened', threadId: thread.id });
      if (!reopened.ok) return reopened.reason;
    }
    return null;
  };

  const toggle = async () => {
    await propose({ type: resolved ? 'thread.reopened' : 'thread.resolved', threadId: thread.id });
  };

  return (
    <aside className="panel" aria-label="Thread">
      <header className="panel-head">
        <div className="panel-title">
          <h2>{anchor.where}</h2>
          <p className="panel-sub">{anchor.what.includes('.') ? <code>{anchor.what}</code> : anchor.what}</p>
        </div>
        <button type="button" className="text-button" onClick={toggle} data-on={resolved || undefined}>
          {resolved ? 'Reopen' : (
            <>
              <CheckIcon />
              Resolve
            </>
          )}
        </button>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </header>

      {(agent.kind !== 'note' || resolved) && (
        <p className="thread-state" data-kind={resolved ? 'resolved' : agent.kind === 'replied' ? agent.status : agent.kind}>
          <span className="dot" />
          {resolved ? 'Resolved' : agentStateLine(agent)}
        </p>
      )}

      <ol className="comments">
        {comments.map((c) => (
          <li key={c.id} className="comment" data-reply={isAgentReply(c) || undefined}>
            <div className="comment-head">
              <span className="comment-author">{authorName(c.author)}</span>
              {c.reply && <span className="status" data-status={c.reply.status}>{replyStatusLabel(c.reply.status)}</span>}
              <span className="comment-time">{timeAgo(c.createdAt, now)}</span>
            </div>
            <p className="comment-text">
              <CommentText text={c.text} />
            </p>
            {isAgentReply(c) && c.reply && (
              <Proof state={state} thread={thread} reply={c} imageBase={imageBase} now={now} onShowCompare={onShowCompare} />
            )}
          </li>
        ))}
      </ol>

      <Composer
        draftKey={`thread:${thread.id}`}
        placeholder={resolved ? 'Reopen with a note' : 'Reply'}
        action={resolved ? 'Reopen' : undefined}
        agent={lane?.agent}
        agentGets={agentGets}
        onSend={send}
      />
    </aside>
  );
}

/** The before and after that go with an agent's reply, for the thread's screen. */
function Proof({ state, thread, reply, imageBase, now, onShowCompare }: {
  state: CanvasState;
  thread: Thread;
  reply: Comment;
  imageBase: string;
  now: number;
  onShowCompare(frame: Frame): void;
}) {
  const version = reply.reply ? versionForReply(state, thread.anchor.laneId, reply.reply) : undefined;
  const frames = useMemo(
    () => (version ? framesOfVersion(state, version.id, thread.anchor.screenId) : []),
    // The state is changed in place; its sequence number says when.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, state.seq, version?.id, thread.anchor.screenId],
  );
  if (!reply.reply?.turnId && !reply.reply?.versionId) return null;
  if (!version) return <p className="proof-note">Before and after appear when this turn ends.</p>;
  const changed = frames.filter((f) => f.change && state.frames[f.change.fromFrameId]);
  if (changed.length === 0) {
    if (frames.length === 0 && now - version.createdAt < CAPTURE_WAIT_MS) return <p className="proof-note">v{version.n} is in. Its stills are being captured.</p>;
    return <p className="proof-note">No visible change on this screen in v{version.n}.</p>;
  }
  return (
    <div className="proof">
      {changed.map((frame) => {
        const before = state.frames[frame.change!.fromFrameId]!;
        const beforeN = state.versions[before.versionId]?.n;
        const size = { width: frame.image.width / frame.image.scale, height: frame.image.height / frame.image.scale };
        return (
          <figure key={frame.id}>
            <Wipe
              before={imageUrl(imageBase, before.image.hash, 320)}
              after={imageUrl(imageBase, frame.image.hash, 320)}
              boxes={frame.change!.boxes}
              size={size}
              labels={{ before: beforeN ? `v${beforeN}` : 'Before', after: `v${version.n}` }}
              onOpen={() => onShowCompare(frame)}
            />
            <figcaption>{frame.title}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}
