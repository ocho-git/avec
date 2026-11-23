import type { CanvasState, Comment } from '@avec/protocol';
import { authorName, describeAnchor } from '../model/inbox.ts';
import { timeAgo } from '../model/time.ts';
import { CloseIcon } from './icons.tsx';

interface RequestsPanelProps {
  state: CanvasState;
  /** Comments across the canvas that ask an agent on my Mac for something and wait for my answer. */
  waiting: readonly { threadId: string; comment: Comment }[];
  now: number;
  onOpen(threadId: string): void;
  onClose(): void;
}

/** Requests that wait on me, newest first. A row goes to its thread, where I allow it or not. */
export function RequestsPanel({ state, waiting, now, onOpen, onClose }: RequestsPanelProps) {
  return (
    <aside className="dock dock-right" aria-label="Waiting on you">
      <header className="dock-head">
        <h2>Waiting on you</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </header>
      <p className="dock-lead">Requests for your agents from people who may not prompt them. Each waits until you allow it or not.</p>
      <div className="dock-body">
        {waiting.length === 0 ? (
          <p className="dock-empty">Nothing waits on you.</p>
        ) : (
          <ul className="inbox">
            {waiting.map(({ threadId, comment }) => {
              const thread = state.threads[threadId];
              const anchor = thread ? describeAnchor(thread.anchor, state.maps[thread.anchor.laneId], (thread.strokes?.length ?? 0) > 0) : { where: '', what: '' };
              return (
                <li key={comment.id}>
                  <button type="button" className="inbox-row" onClick={() => onOpen(threadId)}>
                    <span className="inbox-top">
                      <span className="inbox-author">{authorName(comment.author)}</span>
                      <span className="inbox-time">{timeAgo(comment.createdAt, now)}</span>
                    </span>
                    <span className="inbox-text">{comment.text.split('\n')[0]}</span>
                    <span className="inbox-foot">
                      <span className="inbox-where">
                        {anchor.where}
                        {anchor.what && <span className="faint"> · </span>}
                        {anchor.what.includes('.') ? <code>{anchor.what}</code> : anchor.what}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
