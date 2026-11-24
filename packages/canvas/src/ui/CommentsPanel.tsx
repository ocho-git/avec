import type { Id, Ping } from '@avec/protocol';
import { filterRows, needRows, type InboxFilter, type ThreadRow } from '../model/inbox.ts';
import { pingWords } from '../model/pings.ts';
import { agentName } from '../model/threads.ts';
import { Avatar, useDirectory } from './People.tsx';
import { nameNow, type Directory } from '../model/people.ts';
import { timeAgo } from '../model/time.ts';

interface CommentsPanelProps {
  rows: readonly ThreadRow[];
  /** Threads anywhere on the canvas that need this viewer, with the ping that says why (`needsYou`). */
  needs: ReadonlyMap<Id, Ping>;
  /** Rows for those threads, from whichever lane they are in. */
  needed: readonly ThreadRow[];
  filter: InboxFilter;
  onFilter(filter: InboxFilter): void;
  /** Resolved threads are listed, and their pins shown on the canvas. */
  showResolved: boolean;
  onShowResolved(on: boolean): void;
  /** The thread open beside its still, shown here. */
  openThreadId: string | undefined;
  now: number;
  onOpen(threadId: string): void;
}

const FILTERS: { id: InboxFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'agent', label: 'Claude’s' },
  { id: 'new', label: 'New' },
];

const fromName = (p: Ping, dir: Directory) => (p.from.kind === 'person' ? nameNow(dir, p.from.id, p.from.name) : p.from.kind === 'agent' ? agentName(p.from.agent) : 'Avec');

/**
 * Every thread in the lane, newest activity first, and above them what needs you: someone waiting for your say-so
 * first, then tags and replies you have not seen. A press goes to its still and opens it beside it, which counts
 * as seen.
 */
export function CommentsPanel({ rows, needs, needed, filter, onFilter, showResolved, onShowResolved, openThreadId, now, onOpen }: CommentsPanelProps) {
  const dir = useDirectory();
  const top = needRows(needed, needs);
  const shown = filterRows(rows, filter, showResolved).filter((r) => !needs.has(r.threadId));
  const count = (f: InboxFilter) => filterRows(rows, f, showResolved).length;
  const resolvedCount = rows.filter((r) => r.state === 'resolved').length;
  const row = (row: ThreadRow) => {
    const need = needs.get(row.threadId);
    return (
      <li key={row.threadId}>
        <button type="button" className="inbox-row" data-selected={row.threadId === openThreadId || undefined} data-new={row.isNew || need !== undefined || undefined} data-urgent={need?.kind === 'asked' || undefined} onClick={() => onOpen(row.threadId)}>
          {need && (
            <span className="inbox-need" data-urgent={need.kind === 'asked' || undefined}>
              {fromName(need, dir)} {pingWords(need.kind)}
              <span className="inbox-time">{timeAgo(need.at, now)}</span>
            </span>
          )}
          <span className="inbox-top">
            <span className="inbox-author">
              {row.authorId && <Avatar id={row.authorId} name={row.author} size={18} />}
              {row.authorId ? nameNow(dir, row.authorId, row.author) : row.author}
            </span>
            {!need && <span className="inbox-time">{timeAgo(row.at, now)}</span>}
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
    );
  };
  return (
    <div className="dock-pane" aria-label="Comments">
      <div className="dock-chips" role="radiogroup" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} onClick={() => onFilter(f.id)}>
            {f.label}
            {f.id !== 'all' && count(f.id) > 0 && <span className="count">{count(f.id)}</span>}
          </button>
        ))}
      </div>
      <div className="dock-body">
        {top.length > 0 && (
          <section className="inbox-needs" aria-label="Needs you">
            <h3>Needs you</h3>
            <ul className="inbox">{top.map(row)}</ul>
          </section>
        )}
        {shown.length === 0 ? (
          top.length === 0 && <p className="dock-empty">{filter === 'new' ? 'Nothing new since you last looked.' : filter === 'agent' ? 'No threads with Claude.' : 'No open comments.'}</p>
        ) : (
          <section>
            {top.length > 0 && <h3>Everything else</h3>}
            <ul className="inbox">{shown.map(row)}</ul>
          </section>
        )}
      </div>
      <button type="button" role="switch" className="switch dock-switch" aria-checked={showResolved} onClick={() => onShowResolved(!showResolved)} title="List resolved comments, and show their pins on the canvas">
        <span className="switch-track" aria-hidden="true" />
        Show resolved{resolvedCount > 0 && <span className="faint"> · {resolvedCount}</span>}
      </button>
    </div>
  );
}
