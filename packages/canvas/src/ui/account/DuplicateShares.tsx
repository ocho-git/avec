// On a Mac's own home page, for its owner: canvases an older Avec made from a worktree of a project it took for a
// project of its own (each now a lane of that project, `foldDuplicates`). Nothing is unlinked by itself: the owner keeps each or stops sharing it. Nothing
// at all while there is none.
import { useEffect, useState } from 'react';

/**
 * `promoted`: a lane that became its project's, with a link of its own to another canvas: keep that canvas, or stop
 * sharing it so the project's goes on with it. `parked`: a lane whose move to its project's canvas the room kept
 * turning down (`reason`): try again.
 */
export interface DuplicateShare { laneId: string; title: string; project: string; url: string; paused: boolean; kind?: 'promoted' | 'parked'; reason?: string }

export function DuplicateShares({ imageBase }: { imageBase: string }) {
  const [shares, setShares] = useState<DuplicateShare[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    void fetch(`${imageBase}/duplicate-shares`, { cache: 'no-store', signal: abort.signal })
      .then((r) => (r.ok ? r.json() as Promise<{ shares?: DuplicateShare[] }> : undefined))
      .then((body) => { if (body) setShares(body.shares ?? []); }, () => undefined);
    return () => abort.abort();
  }, [imageBase]);
  const answer = async (laneId: string, choice: 'keep' | 'stop' | 'retry') => {
    setBusy(laneId);
    setFailed(null);
    try {
      const r = await fetch(`${imageBase}/duplicate-shares/${encodeURIComponent(laneId)}/${choice}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (r.ok || r.status === 404) setShares((now) => now.filter((s) => s.laneId !== laneId));
      else setFailed(laneId);
    } catch { setFailed(laneId); } finally { setBusy(null); }
  };
  if (!shares.length) return null;
  const folded = shares.filter((s) => !s.kind), promoted = shares.filter((s) => s.kind === 'promoted'), parked = shares.filter((s) => s.kind === 'parked');
  const projects = [...new Set(folded.map((s) => s.project))];
  return (<>
    {parked.length > 0 && <section className="trusted" aria-labelledby="parked-moves-title">
      <h2 id="parked-moves-title" className="trusted-title">{parked.length === 1 ? 'A lane that could not move' : 'Lanes that could not move'}</h2>
      <ul className="trusted-list">
        {parked.map((s) => (
          <li key={s.laneId} className="trusted-item" aria-busy={busy === s.laneId || undefined}>
            <a className="trusted-name" href={s.url} target="_blank" rel="noreferrer">{s.title}</a>
            <span className="trusted-actions"><button type="button" className="text-button" disabled={busy === s.laneId} aria-label={`Try moving ${s.title} again`} onClick={() => void answer(s.laneId, 'retry')}>Try again</button></span>
            <span className="trusted-meta">Could not move to {s.project}’s canvas: {s.reason}</span>
            {failed === s.laneId && <span className="trusted-note">That did not go through. Try again.</span>}
          </li>
        ))}
      </ul>
    </section>}
    {promoted.length > 0 && <section className="trusted" aria-labelledby="promoted-shares-title">
      <h2 id="promoted-shares-title" className="trusted-title">{promoted.length === 1 ? 'A project with two canvases' : 'Projects with two canvases'}</h2>
      <ul className="trusted-list">
        {promoted.map((s) => (
          <li key={s.laneId} className="trusted-item" aria-busy={busy === s.laneId || undefined}>
            <a className="trusted-name" href={s.url} target="_blank" rel="noreferrer">{s.title}</a>
            <span className="trusted-actions">
              <button type="button" className="text-button" disabled={busy === s.laneId} aria-label={`Keep this canvas for ${s.title}`} onClick={() => void answer(s.laneId, 'keep')}>Keep this canvas</button>
              <button type="button" className="text-button" data-strong disabled={busy === s.laneId} aria-label={`Stop sharing this canvas of ${s.title}`} onClick={() => void answer(s.laneId, 'stop')}>Use {s.project}’s canvas</button>
            </span>
            <span className="trusted-meta">{s.title} is the project now that {s.project} is gone, and it was shared to this canvas of its own. Keep it, and {s.project}’s canvas stops; or use {s.project}’s, and this one stops.</span>
            {failed === s.laneId && <span className="trusted-note">That did not go through. Try again.</span>}
          </li>
        ))}
      </ul>
    </section>}
    {folded.length > 0 && <section className="trusted" aria-labelledby="duplicate-shares-title">
      <h2 id="duplicate-shares-title" className="trusted-title">{folded.length === 1 ? 'A canvas from a worktree' : 'Canvases from worktrees'}</h2>
      <p className="trusted-text">{folded.length === 1 ? 'This canvas was' : 'These canvases were'} made from a worktree of {projects.join(', ')} that an older Avec took for a project. On this Mac it is now a lane of the project; the canvas keeps it until you stop sharing.</p>
      <ul className="trusted-list">
        {folded.map((s) => (
          <li key={s.laneId} className="trusted-item" aria-busy={busy === s.laneId || undefined}>
            <a className="trusted-name" href={s.url} target="_blank" rel="noreferrer">{s.title}</a>
            <span className="trusted-actions">
              <button type="button" className="text-button" disabled={busy === s.laneId} aria-label={`Keep sharing ${s.title}`} onClick={() => void answer(s.laneId, 'keep')}>Keep</button>
              <button type="button" className="text-button" data-strong disabled={busy === s.laneId} aria-label={`Stop sharing ${s.title}`} onClick={() => void answer(s.laneId, 'stop')}>Stop sharing</button>
            </span>
            <span className="trusted-meta">{s.paused ? 'Paused · ' : ''}{siteOf(s.url)}</span>
            {failed === s.laneId && <span className="trusted-note">That did not go through. Try again.</span>}
          </li>
        ))}
      </ul>
    </section>}
  </>);
}

function siteOf(href: string): string {
  try { return new URL(href).host; } catch { return 'the shared canvas'; }
}
