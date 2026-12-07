// Above the projects on a Mac's own home page: everything waiting on its owner, across projects, each in the words of
// the card that asks it and with its answers. Nothing at all when nothing waits.
import type { Waiting } from '../../model/waiting.ts';
import { HoldCard } from '../HoldCard.tsx';
import type { HoldAction } from '../../model/hold.ts';

export interface WaitingProps {
  items: readonly Waiting[];
  /** The project's canvas, for its name. */
  href(laneId: string): string;
  /** Answers in flight, by item key: their buttons wait. */
  busy: ReadonlySet<string>;
  onHold(item: Extract<Waiting, { kind: 'hold' }>, action: HoldAction): void;
  onApproval(item: Extract<Waiting, { kind: 'approval' }>, answer: 'allow' | 'deny'): void;
  onFix(item: Extract<Waiting, { kind: 'silent' }>): void;
}

export function WaitingList({ items, href, busy, onHold, onApproval, onFix }: WaitingProps) {
  if (!items.length) return null;
  return (
    <section className="waiting" aria-label="Waiting for you">
      <h2 className="waiting-title">Waiting for you</h2>
      <ul className="waiting-list">
        {items.map((item) => (
          <li key={item.key} className="waiting-item" aria-busy={busy.has(item.key) || undefined}>
            <a className="waiting-project" href={href(item.laneId)}>{item.project}</a>
            {item.kind === 'hold' ? (
              <HoldCard view={item.view} onAction={(action) => onHold(item, action)} />
            ) : item.kind === 'approval' ? (
              <div className="hold-card">
                <div className="hold-card-body">
                  <p className="hold-card-title">{item.request.title}</p>
                  <p className="hold-card-meta">{item.agent === 'codex' ? 'Codex' : 'Claude'} waits for your approval</p>
                </div>
                <div className="hold-card-actions">
                  <button type="button" className="hold-card-button" disabled={busy.has(item.key)} onClick={() => onApproval(item, 'deny')}>Deny</button>
                  <button type="button" className="hold-card-button" data-strong disabled={busy.has(item.key)} onClick={() => onApproval(item, 'allow')}>Allow once</button>
                </div>
              </div>
            ) : (
              <div className="hold-card">
                <div className="hold-card-body">
                  <p className="hold-card-title">Claude is not reporting from this project.</p>
                  <p className="hold-card-meta">Its chat works, but Avec hears nothing from it</p>
                </div>
                <div className="hold-card-actions">
                  <button type="button" className="hold-card-button" data-strong disabled={busy.has(item.key)} onClick={() => onFix(item)}>{busy.has(item.key) ? 'Fixing…' : 'Fix'}</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
