import { useEffect, useRef, useState } from 'react';
import { withProject } from './account/share-flow.ts';

type ShareState = { phase: 'idle' | 'starting' | 'waiting' | 'linked' | 'shared' | 'error' | 'other'; url?: string; connected?: boolean; resume?: boolean; pictures?: number; syncing?: boolean; problem?: string; ownerConflict?: boolean; project?: string; commit?: string[] };

export function SharePane({ base, laneId, name }: { base: string; laneId: string; name: string }) {
  const [state, setState] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [copied, setCopied] = useState(false);
  const popup = useRef<Window | null>(null);
  const endpoint = `${base}/projects/${encodeURIComponent(laneId)}/share`;
  useEffect(() => {
    const abort = new AbortController(); let pending = false;
    const read = async () => {
      if (pending) return; pending = true;
      try {
        const response = await fetch(endpoint, { signal: abort.signal });
        if (!response.ok) throw Error('Could not check sharing. Try reopening Share.');
        const next = await response.json() as ShareState;
        if (abort.signal.aborted) return;
        setState(next); setError('');
        if (next.phase === 'waiting' && next.url && popup.current) {
          // The project's name goes along, so avec.dev can name the shared project after it.
          if (!popup.current.closed) popup.current.location.replace(withProject(next.url, name));
          popup.current = null;
        }
        if (next.phase === 'error' || next.phase === 'shared') { popup.current?.close(); popup.current = null; }
      } catch (e) { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'Cannot reach this Mac.'); }
      finally { pending = false; }
    };
    void read(); const timer = setInterval(() => void read(), 1000);
    return () => { abort.abort(); clearInterval(timer); popup.current?.close(); popup.current = null; };
  }, [endpoint, name]);

  const command = async (action: 'start' | 'cancel' | 'stop') => {
    setBusy(true); setError('');
    if (action !== 'start') { popup.current?.close(); popup.current = null; }
    if (action === 'start' && !state?.resume) {
      // Open during the click so browsers allow the sign-in page; the visible link is a fallback.
      popup.current = window.open('about:blank', '_blank');
      if (popup.current) popup.current.opener = null;
    }
    try {
      const response = await fetch(`${endpoint}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Sharing could not be updated.');
      setState({ phase: action === 'start' ? 'starting' : 'idle' });
    } catch (e) { setError(e instanceof Error ? e.message : 'Cannot reach this Mac.'); popup.current?.close(); popup.current = null; }
    finally { setBusy(false); }
  };
  // The room named someone else as this Mac's owner: the owner says it is theirs, from this browser, with this click.
  const mine = async () => {
    setBusy(true); setError('');
    try {
      const asked = await fetch(`${base}/owner/reset/ask`, { method: 'POST' });
      const { token, error: no } = await asked.json() as { token?: string; error?: string };
      if (!asked.ok || !token) throw Error(no || 'This Mac could not be claimed. Open it with avec open, then try again.');
      const done = await fetch(`${base}/owner/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      if (!done.ok) throw Error((await done.json()).error || 'This Mac could not be claimed.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Cannot reach this Mac.'); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(state!.url!); setCopied(true); }
    catch { setError('Could not copy. Open the shared project to copy its address.'); }
  };
  const waiting = state?.phase === 'waiting' || state?.phase === 'starting';
  return <div className="dock-pane share-pane" aria-label="Share"><div className="dock-body share-body">
    <h3>Share {name}</h3>
    <p>Only this project’s screens, comments and updates are shared. Your other local projects stay private.</p>
    {state && ['idle', 'error'].includes(state.phase) && !state.resume && <p>Sharing sends this project’s name and this Mac’s name to avec.dev, where you approve this Mac once.</p>}
    <div aria-live="polite" role="status">
      {!state && <p>Checking sharing…</p>}
      {state?.phase === 'starting' && <p>Preparing your sharing link…</p>}
      {state?.phase === 'waiting' && <><p>Approve this Mac on avec.dev. Screens start appearing there once you do.</p><a className="share-primary" href={state.url && withProject(state.url, name)} target="_blank" rel="noopener" referrerPolicy="origin">Continue on avec.dev ↗</a></>}
      {state?.phase === 'shared' && <><p>{state.connected ? state.syncing ? `Sending this project… ${state.pictures ?? 0} screens sent. They appear on avec.dev as they arrive.` : 'Sharing is active. Updates sync in the background.' : 'Connecting… Your project will sync when the connection returns.'}</p><div className="share-actions"><a className="share-primary" href={state.url} target="_blank" rel="noopener noreferrer">Open shared project ↗</a><button type="button" className="text-button" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy link'}</button></div><p>Stopping sharing leaves already shared screens and comments on avec.dev.</p>{state.commit?.length ? <p>Commit {state.commit.map((f, i) => <span key={f}>{i ? ' and ' : ''}<code>{f}</code></span>)} together, so other checkouts of this repository join this canvas.</p> : null}</>}
      {state?.phase === 'other' && <p>{state.project} is already sharing from this local server. Open that project and stop sharing before connecting this one.</p>}
    </div>
    {(error || state?.problem) && <p role="alert">{error || state?.problem}</p>}
    {state?.ownerConflict && <button type="button" className="text-button" disabled={busy} onClick={() => void mine()}>This Mac is mine</button>}
    {state && ['idle', 'error'].includes(state.phase) && <button type="button" className="share-primary" disabled={busy} onClick={() => void command('start')}>{busy ? 'Starting…' : state.resume ? 'Resume sharing' : 'Share on avec.dev'}</button>}
    {waiting && <button type="button" className="text-button" disabled={busy} onClick={() => void command('cancel')}>Cancel</button>}
    {state?.phase === 'shared' && <button type="button" className="text-button" disabled={busy} onClick={() => void command('stop')}>Stop sharing</button>}
  </div></div>;
}
