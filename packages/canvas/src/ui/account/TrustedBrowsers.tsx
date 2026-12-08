// On a Mac's own home page, for its owner: the browsers this Mac trusts to approve for it from the shared canvas.
// One that must be trusted again says so plainly; any can be stopped, with a second click to be sure. Nothing at all
// while none is trusted.
import { useEffect, useState } from 'react';
import type { CanvasState } from '@avec/protocol';
import { shortAgo } from '../../model/cards.ts';
import { trustedLines, type DeviceListed } from '../../model/trusted.ts';

export function TrustedBrowsers({ state, imageBase }: { state: CanvasState; imageBase: string }) {
  const [devices, setDevices] = useState<DeviceListed[]>([]);
  const [sure, setSure] = useState<string | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Asked again whenever a browser is offered or its trust changes on the canvas.
  const offered = Object.keys(state.devices ?? {}).length;
  const trustedCount = Object.values(state.devices ?? {}).reduce((n, d) => n + (d.trustedBy?.length ?? 0), 0);
  useEffect(() => {
    const abort = new AbortController();
    void fetch(`${imageBase}/devices`, { cache: 'no-store', signal: abort.signal })
      .then((r) => (r.ok ? r.json() as Promise<{ devices?: DeviceListed[] }> : undefined))
      .then((body) => { if (body) setDevices(body.devices ?? []); }, () => undefined);
    return () => abort.abort();
  }, [imageBase, offered, trustedCount]);
  const stop = async (id: string) => {
    setSure(null);
    setStopping(id);
    setFailed(null);
    try {
      const r = await fetch(`${imageBase}/devices/${id}/remove`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (r.ok || r.status === 404) setDevices((now) => now.filter((d) => d.id !== id));
      else setFailed(id);
    } catch { setFailed(id); } finally { setStopping(null); }
  };
  const lines = trustedLines(devices);
  if (!lines.length) return null;
  const now = Date.now();
  return (
    <section className="trusted" aria-labelledby="trusted-title">
      <h2 id="trusted-title" className="trusted-title">Trusted browsers</h2>
      <p className="trusted-text">They may approve for this Mac from the shared canvas.</p>
      <ul className="trusted-list">
        {lines.map((l) => (
          <li key={l.id} className="trusted-item" aria-busy={stopping === l.id || undefined}>
            <span className="trusted-name">{l.name}</span>
            {sure === l.id ? (
              <span className="trusted-actions">
                <button type="button" className="text-button" onClick={() => setSure(null)}>Cancel</button>
                <button type="button" className="text-button" data-strong aria-label={`Stop trusting ${l.name}`} onClick={() => void stop(l.id)}>Stop trusting</button>
              </span>
            ) : (
              <span className="trusted-actions">
                <button type="button" className="text-button" disabled={stopping === l.id} aria-label={`Stop trusting ${l.name}…`} onClick={() => setSure(l.id)}>Stop…</button>
              </span>
            )}
            <span className="trusted-meta">
              {l.who} · <span className="trusted-code" data-strong={l.unknown || undefined}>{l.code}</span>
              {l.trustedAt !== undefined && !l.trustAgain ? ` · ${shortAgo(l.trustedAt, now)}` : ''}
            </span>
            {sure === l.id && <span className="trusted-note">That browser can no longer approve for this Mac. Trusting it again takes a click there and here.</span>}
            {l.trustAgain && sure !== l.id && (
              <span className="trusted-note">Trust again: open the shared canvas in that browser and trust it here when asked, then stop trusting this one.</span>
            )}
            {failed === l.id && <span className="trusted-note" role="alert">It could not be stopped. Try again.</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
