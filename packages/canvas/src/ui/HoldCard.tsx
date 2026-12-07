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
