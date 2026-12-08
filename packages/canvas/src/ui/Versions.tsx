import { useState } from 'react';
import { versionNames, type CanvasState, type Version } from '@avec/protocol';
import { timeAgo } from '../model/time.ts';
import { changedInVersion, filesLabel, sourceLabel, statusLabel } from '../model/versions.ts';
import { CheckIcon, ChevronLeft } from './icons.tsx';

interface VersionsProps {
  versions: readonly Version[];
  /** The version shown, or null for the newest. */
  picked: number | null;
  now: number;
  onPick(n: number | null): void;
  /** For how many screens each version changed. */
  state: CanvasState;
}

/** The lane's versions, newest first. Picking one shows the canvas as it was then. Each opens its changed files. */
export function Versions({ versions, picked, now, onPick, state }: VersionsProps) {
  const [files, setFiles] = useState<Version | null>(null);
  const newest = versions[0]?.n;
  const shown = picked ?? newest;
  const names = versions[0] ? versionNames(state, versions[0].laneId) : new Map<string, { text: string; sameAs?: string }>();
  const name = (v: Version) => names.get(v.id)?.text ?? '';

  if (files) {
    const agent = files.files.filter((f) => f.source === 'tool').length;
    return (
      <div className="dock-pane versions" aria-label={`Files changed in ${name(files)}`}>
        <header className="dock-head dock-head-back">
          <button type="button" className="icon-button" onClick={() => setFiles(null)} aria-label="Back to versions">
            <ChevronLeft />
          </button>
          <div className="dock-title">
            <h2>{name(files)} · {filesLabel(files.files.length)}</h2>
            <p className="dock-sub">{agent === files.files.length ? 'All edited by the agent' : agent === 0 ? 'All found by git' : `${agent} edited by the agent, ${files.files.length - agent} found by git`}</p>
          </div>
        </header>
        {files.files.length === 0 ? (
          <p className="dock-empty">No files changed in this version.</p>
        ) : (
          <div className="dock-body"><ul className="files">
            {files.files.map((f) => {
              const slash = f.path.lastIndexOf('/');
              return (
                <li key={f.path}>
                  <span className="file-status" data-status={f.status} title={statusLabel(f.status)}>{f.status}</span>
                  <span className="file-path" title={f.path}>
                    <span className="file-dir">{slash >= 0 ? f.path.slice(0, slash + 1) : ''}</span>
                    {f.path.slice(slash + 1)}
                  </span>
                  <span className="file-source" data-source={f.source}>{sourceLabel(f.source)}</span>
                </li>
              );
            })}
          </ul></div>
        )}
      </div>
    );
  }

  return (
    <div className="dock-pane versions" aria-label="Versions">
      <header className="dock-head">
        <div className="dock-title">
          <h2>Versions</h2>
          <p className="dock-sub">{versions.length === 1 ? 'One version' : `${versions.length} versions`}</p>
        </div>
      </header>
      <div className="dock-body"><ol className="version-list">
        {versions.map((v) => (
          <li key={v.id} data-picked={v.n === shown || undefined}>
            <button type="button" className="version-pick" onClick={() => onPick(v.n === newest ? null : v.n)} aria-pressed={v.n === shown}>
              <span className="version-n">{name(v)}</span>
              <span className="version-summary">{v.summary || (v.kind === 'commit' ? 'Commit' : 'Turn')}</span>
              <span className="version-meta">
                {timeAgo(v.createdAt, now)}
                {v.n === newest ? ' · Latest' : ''}
                {(() => { const same = names.get(v.id)?.sameAs; return same && state.versions[same] ? ` · Commit of ${name(state.versions[same]!)}` : ''; })()}
                {(() => { const n = changedInVersion(state, v.id).screens.length; return n > 0 ? ` · ${n} changed` : ''; })()}
              </span>
              <span className="version-check" aria-hidden="true">{v.n === shown && <CheckIcon />}</span>
            </button>
            <button type="button" className="version-files" onClick={() => setFiles(v)} disabled={v.files.length === 0}>
              {v.files.length === 0 ? 'No files' : filesLabel(v.files.length)}
            </button>
          </li>
        ))}
      </ol></div>
    </div>
  );
}
