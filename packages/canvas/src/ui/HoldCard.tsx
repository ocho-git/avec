import { HOLD_LABEL, type HoldAction, type HoldView } from '../model/hold.ts';

/** The card a change made for someone else waits on: see model/hold.ts for what it says in each state. */
export function HoldCard({ view, onAction }: { view: HoldView; onAction: (action: HoldAction) => void }) {
  const strong: HoldAction | undefined = view.quiet ? undefined : view.actions.includes('build') ? 'build' : view.actions.includes('buildThis') ? 'buildThis' : view.actions.includes('recheck') ? 'recheck' : undefined;
  return (
    <div className="hold-card" data-quiet={view.quiet || undefined}>
      <div className="hold-card-body">
        <p className="hold-card-title">{view.title}</p>
        {view.meta && <p className="hold-card-meta">{view.meta}</p>}
        {view.notes.map((note) => (
          <p key={note.text} className="hold-card-note" data-tone={note.tone}>
            {note.text}
          </p>
        ))}
        {view.changes && <ChangeLists changes={view.changes} />}
      </div>
      {view.actions.length > 0 && (
        <div className="hold-card-actions">
          {view.actions.map((action) => (
            <button key={action} type="button" className="hold-card-button" data-strong={action === strong || undefined} onClick={() => onAction(action)}>
              {HOLD_LABEL[action]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const HOW: Record<string, string> = { added: 'added', removed: 'removed', changed: '', mode: 'mode only' };

/**
 * Every changed path, grouped, each group folded until opened (Configuration open when something in it decides what
 * runs). What decides what runs is marked, so the owner reads those before saying yes.
 */
function ChangeLists({ changes }: { changes: NonNullable<HoldView['changes']> }) {
  return (
    <div className="hold-changes">
      {changes.groups.map((g) => (
        <details key={g.group} className="hold-changes-group" open={g.runs > 0 || undefined}>
          <summary>
            <span>{g.label}</span>
            <span className="hold-changes-count">{g.count}{g.runs ? ` · ${g.runs} run${g.runs === 1 ? 's' : ''} code` : ''}</span>
          </summary>
          <ul>
            {g.items.map((item) => (
              <li key={item.path} data-runs={item.runs || undefined}>
                <span className="hold-changes-path" title={item.path}>{item.path}</span>
                {(item.runs || HOW[item.how]) && <span className="hold-changes-how">{[HOW[item.how], item.runs ? 'runs code' : ''].filter(Boolean).join(' · ')}</span>}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {changes.more > 0 && <p className="hold-changes-more">and {changes.more} more not listed</p>}
    </div>
  );
}
