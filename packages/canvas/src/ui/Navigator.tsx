import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { filterOutline, type Outline, type OutlineRow } from '../model/outline.ts';
import { LiveIcon } from './icons.tsx';

interface NavigatorProps {
  outline: Outline;
  /** The still selected on the canvas, shown here and kept in view. */
  selectedFrameId: string | undefined;
  onGo(row: OutlineRow): void;
  /** Opens a state live in the simulator, for rows that can be. */
  liveFor?: ((row: OutlineRow) => (() => void) | null) | undefined;
}

/** The lane as an outline: screens and their states, then flows and their steps. Each row carries what moved. */
export function Navigator({ outline, selectedFrameId, onGo, liveFor }: NavigatorProps) {
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const screens = useMemo(() => filterOutline(outline.screens, query), [outline, query]);
  const flows = useMemo(() => filterOutline(outline.flows, query), [outline, query]);

  // Follow the canvas: the selected still's row comes into view.
  useEffect(() => {
    if (!selectedFrameId) return;
    const row = list.current?.querySelector<HTMLElement>('[data-selected]');
    row?.scrollIntoView({ block: 'nearest' });
  }, [selectedFrameId]);

  const section = (title: string, rows: OutlineRow[]) => {
    let previousSection: string | undefined;
    return rows.length > 0 && (
      <section>
        <h3>{title}</h3>
        <ul>
          {rows.map((row) => {
            const heading = row.section && row.section !== previousSection;
            if (row.section) previousSection = row.section;
            const selected = (row.frameId !== undefined && row.frameId === selectedFrameId && (row.kind === 'state' || row.kind === 'step')) || undefined;
            const live = row.kind === 'state' ? liveFor?.(row) ?? null : null;
            return (
            <Fragment key={row.key}>
            {heading && <li className="nav-section"><h4>{row.section}</h4></li>}
            <li className="nav-item" data-selected={selected} data-live={live ? true : undefined}>
              <button
                type="button"
                className="nav-row"
                data-kind={row.kind}
                data-selected={selected}
                disabled={!row.frameId}
                onClick={() => onGo(row)}
                title={row.missing ? (row.kind === 'step' ? 'The walk did not reach this step' : 'No still for this state yet') : undefined}
              >
                <span className="nav-title">
                  {row.title}
                  {row.sub && <span className="nav-sub">{row.sub}</span>}
                  {row.missing && <span className="nav-sub">{row.kind === 'step' ? 'Not reached' : 'No still'}</span>}
                </span>
                <span className="nav-marks">
                  {row.waiting && <span className="mark-waiting" title="Waiting on Claude" />}
                  {row.comments > 0 && (
                    <span className="mark-comments" title={row.comments === 1 ? '1 open comment' : `${row.comments} open comments`}>
                      {row.comments}
                    </span>
                  )}
                  {row.changed && <span className="mark-changed" title="Changed in this version" />}
                  {row.recaptured && row.kind !== 'flow' && <span className="mark-recaptured" title="Re-captured" />}
                </span>
              </button>
              {live && (
                <button type="button" className="icon-button nav-live" onClick={live} aria-label={`Open ${row.title} live`} title="Open live in the simulator">
                  <LiveIcon />
                </button>
              )}
            </li></Fragment>
            );
          })}
        </ul>
      </section>
    );
  };

  return (
    <div className="dock-pane" aria-label="Navigator">
      <input
        className="dock-filter"
        type="search"
        placeholder="Filter"
        aria-label="Filter screens and flows"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setQuery('');
            e.currentTarget.blur();
          }
          e.stopPropagation();
        }}
      />
      <div className="dock-body" ref={list}>
        {section('Screens', screens)}
        {section('Flows', flows)}
        {screens.length === 0 && flows.length === 0 && <p className="dock-empty">{query ? 'Nothing matches.' : 'No screens yet.'}</p>}
      </div>
    </div>
  );
}
