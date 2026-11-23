import { filterRows, type InboxFilter, type ThreadRow } from '../model/inbox.ts';
import { Avatar, useDirectory } from './People.tsx';
import { nameNow } from '../model/people.ts';
import { timeAgo } from '../model/time.ts';
import { CloseIcon } from './icons.tsx';

interface CommentsPanelProps {
  rows: readonly ThreadRow[];
  filter: InboxFilter;
  onFilter(filter: InboxFilter): void;
  /** The thread open beside its still, shown here. */
  openThreadId: string | undefined;
  now: number;
  onOpen(threadId: string): void;
  onClose(): void;
}

const FILTERS: { id: InboxFilter; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'agent', label: 'Claude’s' },
  { id: 'new', label: 'New' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'all', label: 'All' },
];

/** Every thread in the lane, newest activity first. A press goes to its still and opens it beside it. */
export function CommentsPanel({ rows, filter, onFilter, openThreadId, now, onOpen, onClose }: CommentsPanelProps) {
  const dir = useDirectory();
  const shown = filterRows(rows, filter);
  const count = (f: InboxFilter) => filterRows(rows, f).length;
  return (
    <aside className="dock dock-right" aria-label="Comments">
      <header className="dock-head">
        <h2>Comments</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close comments" title="Close  ]">
          <CloseIcon />
        </button>
      </header>
      <div className="dock-chips" role="radiogroup" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} onClick={() => onFilter(f.id)}>
            {f.label}
            {f.id !== 'all' && f.id !== 'resolved' && count(f.id) > 0 && <span className="count">{count(f.id)}</span>}
          </button>
        ))}
      </div>
      <div className="dock-body">
        {shown.length === 0 ? (
          <p className="dock-empty">{filter === 'new' ? 'Nothing new since you last looked.' : filter === 'agent' ? 'No threads with Claude.' : filter === 'resolved' ? 'Nothing resolved yet.' : 'No comments yet.'}</p>
        ) : (
          <ul className="inbox">
            {shown.map((row) => (
              <li key={row.threadId}>
                <button type="button" className="inbox-row" data-selected={row.threadId === openThreadId || undefined} data-new={row.isNew || undefined} onClick={() => onOpen(row.threadId)}>
                  <span className="inbox-top">
                    <span className="inbox-author">
                      {row.authorId && <Avatar id={row.authorId} name={row.author} size={18} />}
                      {row.authorId ? nameNow(dir, row.authorId, row.author) : row.author}
                    </span>
                    <span className="inbox-time">{timeAgo(row.at, now)}</span>
                  </span>
                  <span className="inbox-text">{row.first}</span>
                  <span className="inbox-foot">
                    <span className="inbox-where">
                      {row.where}
                      <span className="faint"> · </span>
                      {row.what.includes('.') ? <code>{row.what}</code> : row.what}
                    </span>
                    <span className="inbox-state" data-state={row.state}>
                      <span className="dot" data-kind={row.state} />
                      {row.stateText}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
