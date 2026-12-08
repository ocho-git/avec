// On a Mac's own home page, for its owner: the browsers this Mac trusts to approve for it from the shared canvas.
// One that must be trusted again says so plainly; any can be stopped. Nothing at all while none is trusted.
import { useCallback, useEffect, useState } from 'react';
import type { CanvasState } from '@avec/protocol';
import { personName } from '../../model/asks.ts';
import { shortAgo } from '../../model/cards.ts';
import { trustedLines, type DeviceListed, type TrustedLine } from '../../model/trusted.ts';

export function TrustedBrowsers({ state, imageBase }: { state: CanvasState; imageBase: string }) {
  const [devices, setDevices] = useState<DeviceListed[]>([]);
  const [stopping, setStopping] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const offered = Object.keys(state.devices ?? {}).length;
  // Asked again whenever a browser is offered or its trust changes on the canvas.
  const trustedCount = Object.values(state.devices ?? {}).reduce((n, d) => n + (d.trustedBy?.length ?? 0), 0);
  useEffect(() => {
    const abort = new AbortController();
    void fetch(`${imageBase}/devices`, { cache: 'no-store', signal: abort.signal })
      .then((r) => (r.ok ? r.json() as Promise<{ devices?: DeviceListed[] }> : undefined))
      .then((body) => { if (body) setDevices(body.devices ?? []); }, () => undefined);
    return () => abort.abort();
  }, [imageBase, offered, trustedCount]);
  const lines: TrustedLine[] = trustedLines(devices, (id) => personName(state, id, new Map()));
  const stop = useCallback(async (id: string) => {
    setStopping(id);
    setFailed(false);
    try {
      const r = await fetch(`${imageBase}/devices/${id}/remove`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (r.ok || r.status === 404) setDevices((now) => now.filter((d) => d.id !== id));
      else setFailed(true);
    } catch { setFailed(true); } finally { setStopping(null); }
  }, [imageBase]);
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
            <span className="trusted-meta">
              {l.who} · {l.code}{l.trustedAt !== undefined && !l.trustAgain ? ` · ${shortAgo(l.trustedAt, now)}` : ''}
            </span>
            {l.trustAgain && (
              <span className="trusted-again">Trust again: open the shared canvas in that browser, then trust it here when asked.</span>
            )}
            <button type="button" className="text-button trusted-stop" disabled={stopping === l.id} onClick={() => void stop(l.id)}>
              Stop trusting
            </button>
          </li>
        ))}
      </ul>
      {failed && <p className="trusted-again" role="alert">That browser could not be stopped. Try again.</p>}
    </section>
  );
}
