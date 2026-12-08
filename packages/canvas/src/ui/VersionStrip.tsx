import { useEffect, useRef } from 'react';
import { versionNames, type CanvasState, type Version } from '@avec/protocol';
import { timeAgo } from '../model/time.ts';
import { changedInVersion, filesLabel } from '../model/versions.ts';

interface VersionStripProps {
  state: CanvasState;
  /** Newest first, as the lane keeps them. The strip shows them oldest to newest, left to right. */
  versions: readonly Version[];
  picked: number | null;
  now: number;
  onPick(n: number | null): void;
}

/** The lane's versions as a timeline along the bottom: newest at the right. A press shows the canvas as of it. */
export function VersionStrip({ state, versions, picked, now, onPick }: VersionStripProps) {
  const row = useRef<HTMLOListElement>(null);
  const newest = versions[0]?.n;
  const shown = picked ?? newest;
  const ordered = [...versions].reverse();
  const names = versions[0] ? versionNames(state, versions[0].laneId) : new Map();

  // Open at the newest end.
  useEffect(() => {
    const el = row.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [versions.length]);

  return (
    <nav className="strip" aria-label="Versions">
      <ol ref={row}>
        {ordered.map((v) => {
          const { screens } = changedInVersion(state, v.id);
          return (
            <li key={v.id}>
              <button type="button" aria-pressed={v.n === shown} onClick={() => onPick(v.n === newest ? null : v.n)} title={v.summary}>
                <span className="strip-top">
                  <span className="strip-n">{names.get(v.id)?.text}</span>
                  <span className="strip-time">{timeAgo(v.createdAt, now)}</span>
                </span>
                <span className="strip-summary">{v.summary || (v.kind === 'commit' ? 'Commit' : 'Turn')}</span>
                <span className="strip-meta">
                  {v.files.length ? filesLabel(v.files.length) : 'No files'}
                  {screens.length > 0 && ` · ${screens.length} changed`}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
