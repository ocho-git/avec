import { useCallback, useEffect, useState } from 'react';
import type { WebRuntime } from '../ui/WebFrame.tsx';
export function useWebRuntime(base: string, laneId: string | undefined, enabled: boolean) {
  const [runtime, setRuntime] = useState<WebRuntime | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const url = `${base}/projects/${encodeURIComponent(laneId ?? '')}/web`;
  useEffect(() => {
    if (!enabled || !laneId) { setRuntime(null); return; }
    const abort = new AbortController(); let pending = false;
    const read = async () => { if (pending || abort.signal.aborted) return; pending = true; try {
      const r = await fetch(url, { signal: abort.signal }); if (r.ok) setRuntime(await r.json());
    } catch { /* Reconnect on the next poll. */ } finally { pending = false; } };
    void read(); const timer = setInterval(() => { if (!document.hidden) void read(); }, 5000);
    return () => { abort.abort(); clearInterval(timer); };
  }, [enabled, laneId, url]);
  const command = useCallback(async (action: 'start' | 'stop' | 'snapshots' | 'discover') => {
    setBusy(true); setError('');
    try { const r = await fetch(`${url}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); const result = await r.json(); if (!r.ok) throw Error(result.error || 'Preview request failed.'); setRuntime(previous => ({ ...previous, ...result, origin: result.origin })); }
    catch (e) { setError(e instanceof Error ? e.message : 'Preview request failed.'); }
    finally { setBusy(false); }
  }, [url]);
  const preview = useCallback((screenId: string, stateId: string, appearance?: 'light' | 'dark') => {
    void fetch(`${url}/snapshots`, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({subjects:[{screenId,stateId,appearance}]})}).then(async r => { if (!r.ok) { const result=await r.json();setError(result.error || 'Snapshot request failed.'); } }).catch(() => setError('Snapshot request failed.'));
  }, [url]);
  const interest = useCallback((subjects:{screenId:string;stateId:string;appearance?:'light'|'dark'}[])=>{
    if(!subjects.length) return;
    void fetch(`${url}/interest`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({subjects:subjects.slice(0,12)})}).catch(()=>{});
  },[url]);
  return { runtime, busy, error, preview, interest, discover: () => { void command('discover'); }, start: () => { void command('start'); }, stop: () => { void command('stop'); }, retry: () => { void command('snapshots'); } };
}
