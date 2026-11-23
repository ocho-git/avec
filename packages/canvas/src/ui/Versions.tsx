import { useState } from 'react';
import type { Version } from '@avec/protocol';
import { timeAgo } from '../model/time.ts';
import { filesLabel, sourceLabel, statusLabel } from '../model/versions.ts';
import { CheckIcon, ChevronLeft, CloseIcon } from './icons.tsx';

interface VersionsProps {
  versions: readonly Version[];
  /** The version shown, or null for the newest. */
  picked: number | null;
  now: number;
  onPick(n: number | null): void;
  onClose(): void;
}

/** The lane's versions, newest first. Picking one shows the canvas as it was then. Each opens its changed files. */
export function Versions({ versions, picked, now, onPick, onClose }: VersionsProps) {
  const [files, setFiles] = useState<Version | null>(null);
  const newest = versions[0]?.n;
  const shown = picked ?? newest;

  if (files) {
    const agent = files.files.filter((f) => f.source === 'tool').length;
    return (
      <aside className="panel versions" aria-label={`Files changed in v${files.n}`}>
        <header className="panel-head">
          <button type="button" className="icon-button" onClick={() => setFiles(null)} aria-label="Back to versions">
            <ChevronLeft />
          </button>
          <div className="panel-title">
            <h2>v{files.n} · {filesLabel(files.files.length)}</h2>
            <p className="panel-sub">{agent === files.files.length ? 'All edited by the agent' : agent === 0 ? 'All found by git' : `${agent} edited by the agent, ${files.files.length - agent} found by git`}</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </header>
        {files.files.length === 0 ? (
          <p className="panel-note">No files changed in this version.</p>
        ) : (
          <ul className="files">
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
          </ul>
        )}
      </aside>
    );
  }

  return (
    <aside className="panel versions" aria-label="Versions">
      <header className="panel-head">
        <div className="panel-title">
          <h2>Versions</h2>
          <p className="panel-sub">{versions.length === 1 ? 'One version' : `${versions.length} versions`}</p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </header>
      <ol className="version-list">
        {versions.map((v) => (
          <li key={v.id} data-picked={v.n === shown || undefined}>
            <button type="button" className="version-pick" onClick={() => onPick(v.n === newest ? null : v.n)} aria-pressed={v.n === shown}>
              <span className="version-n">v{v.n}</span>
              <span className="version-summary">{v.summary || (v.kind === 'commit' ? 'Commit' : 'Turn')}</span>
              <span className="version-meta">
                {timeAgo(v.createdAt, now)}
                {v.n === newest ? ' · Latest' : ''}
              </span>
              <span className="version-check" aria-hidden="true">{v.n === shown && <CheckIcon />}</span>
            </button>
            <button type="button" className="version-files" onClick={() => setFiles(v)} disabled={v.files.length === 0}>
              {v.files.length === 0 ? 'No files' : filesLabel(v.files.length)}
            </button>
          </li>
        ))}
      </ol>
    </aside>
  );
}
