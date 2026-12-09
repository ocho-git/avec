import { useEffect, useRef, useState } from 'react';
import { withProject } from './account/share-flow.ts';
import { ownerStep, sharedLine } from '../model/share-owner.ts';

type MacPerson = { id: string; name: string; email?: string };
/** A name anyone can choose, with the email they signed in with, which they cannot. */
const person = (p: MacPerson) => p.email ? `${p.name} (${p.email})` : `${p.name} (email not known yet)`;
const sameName = (a: MacPerson, b: MacPerson) => a.name.trim().toLowerCase() === b.name.trim().toLowerCase();
const OWNING = 'The owner can approve tool use and has full say on every project on this Mac.';
/** Where a person's checked email comes from: their own browser on avec.dev, signed in (auth/email-check.ts). */
function EmailUnknown({ named, home, checked }: { named: MacPerson; home: string; checked: boolean }) {
  return <p>{checked ? 'Still not known. ' : `Avec does not know ${named.name}’s email yet, so it cannot say who owns this Mac. `}Open <a href={home} target="_blank" rel="noopener noreferrer">{new URL(home).host}</a> in your browser once, signed in as {named.name}, then check again.</p>;
}

/** A person as the Mac knows them: the name anyone can choose, and under it the email they cannot. */
function Who({ label, p }: { label: string; p: MacPerson }) {
  return (
    <div className="share-whom">
      <span className="share-whom-label">{label}</span>
      <strong>{p.name}</strong>
      <span className="share-whom-email">{p.email ?? 'Email not known yet'}</span>
    </div>
  );
}

type ShareState = { phase: 'idle' | 'starting' | 'waiting' | 'linked' | 'shared' | 'error' | 'other'; url?: string; connected?: boolean; resume?: boolean; pictures?: number; syncing?: boolean; problem?: string; ownerConflict?: { current?: MacPerson; named: MacPerson }; ownerWaiting?: true; repoOther?: true; repoHeld?: true; oldLinkOpen?: true; project?: string; commit?: string[];
  /** A project that was a lane with a link of its own to this canvas: held until the room hands it to this link. */
  moving?: true; parked?: string;
  /**
   * A worktree lane: the project it is a lane of, that project's canvas once linked, whether that link is paused or
   * running, whether the project's link carries this worktree, and whether it carries all of them (the default).
   * `moving`: its own older link to that canvas is being closed before the project's takes it on. `parked`: the room
   * kept turning that move down, with its reason. `elsewhere`: it was shared to a canvas of its own, so it joins only
   * when added.
   */
  of?: { id: string; title: string; url?: string; paused?: true; live?: true; carried?: true; auto?: true; moving?: true; parked?: string; elsewhere?: true } };

export function SharePane({ base, laneId, name }: { base: string; laneId: string; name: string }) {
  const [state, setState] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [copied, setCopied] = useState(false);
  const [checked, setChecked] = useState(false);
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

  const command = async (action: 'start' | 'cancel' | 'stop', own = false, target = endpoint, signIn = !state?.resume) => {
    setBusy(true); setError('');
    if (action !== 'start') { popup.current?.close(); popup.current = null; }
    if (action === 'start' && (own || signIn)) {
      // Open during the click so browsers allow the sign-in page; the visible link is a fallback.
      popup.current = window.open('about:blank', '_blank');
      if (popup.current) popup.current.opener = null;
    }
    try {
      const response = await fetch(`${target}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: own ? '{"own":true}' : '{}' });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Sharing could not be updated.');
      setState({ phase: action === 'start' ? 'starting' : 'idle' });
    } catch (e) { setError(e instanceof Error ? e.message : 'Cannot reach this Mac.'); popup.current?.close(); popup.current = null; }
    finally { setBusy(false); }
  };
  // The room named someone else as this Mac's owner. Its owner makes that exact person the owner, from this browser,
  // with this click; or keeps the owner it has, which stops sharing this project there (`command('stop')`).
  // Only for the person and email shown: an email learned since is shown first, never said yes to unseen.
  const makeOwner = async ({ id: person, email: shown }: MacPerson) => {
    setBusy(true); setError('');
    try {
      const send = (path: string, body: object) => fetch(`${base}/owner/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const asked = await send('make/ask', { person });
      const { token, error: no, named, resolved } = await asked.json() as { token?: string; error?: string; named?: MacPerson; resolved?: true };
      // The canvas names this Mac's owner again: nothing to choose, and sharing goes on.
      if (asked.ok && resolved) return;
      // Asked afresh, and the email is still not known: said where it is asked, not as an error.
      if (asked.status === 409 && named && !named.email) return void setChecked(true);
      // Checked again, and the email is known now: shown first, with its own button, never said yes to unseen.
      if (!shown && named?.email) return void setChecked(false);
      if (!asked.ok || !token) throw Error(no || 'The owner could not be changed. Open this Mac with avec open, then try again.');
      if (named?.email !== shown) throw Error(`Avec knows ${named?.name ?? 'them'} as ${named?.email ?? 'nobody'} now. Check it above, then confirm again.`);
      const done = await send('make', { person, token });
      if (!done.ok) throw Error((await done.json()).error || 'The owner could not be changed.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Cannot reach this Mac.'); }
    finally { setBusy(false); }
  };
  const retry = async () => {
    setBusy(true);
    try {
      const r = await fetch(`${base}/duplicate-shares/${encodeURIComponent(laneId)}/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (!r.ok) setError('That did not go through. Try again.');
      else setState((now) => (now ? { ...now, parked: undefined, moving: true } : now));
    } catch { setError('That did not go through. Try again.'); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(state!.url!); setCopied(true); }
    catch { setError('Could not copy. Open the shared project to copy its address.'); }
  };
  const waiting = state?.phase === 'waiting' || state?.phase === 'starting';
  const of = state?.of;
  const home = (() => { try { return state?.url ? new URL(state.url).origin : 'https://avec.dev'; } catch { return 'https://avec.dev'; } })();
  // A worktree goes to its project's canvas through the project's own link, never one of its own: all of them by
  // default, or the ones added here. Its pane says where it is, with at most one action.
  if (of) {
    const project = `${base}/projects/${encodeURIComponent(of.id)}/share`;
    const [line, action] = !of.url
      ? [`Share ${of.title} first: its worktrees go to its canvas with it.`, <button type="button" className="share-primary" disabled={busy} onClick={() => void command('start', false, project, true)}>{busy ? 'Starting…' : `Share ${of.title}`}</button>]
      : of.moving
        ? [`Moving to ${of.title}’s canvas: its own older link there is being closed. Then what it did meanwhile goes on there as a lane of the project, and everything new after.`, null]
      : of.parked
        ? [`Could not move to ${of.title}’s canvas: ${of.parked}`, <button type="button" className="share-primary" disabled={busy} onClick={() => void command('start', false, endpoint, false)}>{busy ? 'Trying…' : 'Try again'}</button>]
      : of.elsewhere && !of.paused
        ? [`It was shared to a canvas of its own before. Added to ${of.title}’s canvas, it goes on there from now; that canvas keeps what it has, and its link is closed.`, <button type="button" className="share-primary" disabled={busy} onClick={() => void command('start', false, endpoint, false)}>{busy ? 'Adding…' : `Add to ${of.title}’s canvas`}</button>]
      : of.paused
        ? [`${of.carried ? 'It goes to' : 'Worktrees go to'} ${of.title}’s canvas with the project. Sharing ${of.title} is paused.`, <button type="button" className="share-primary" disabled={busy} onClick={() => void command('start', false, project, false)}>{busy ? 'Resuming…' : `Resume sharing ${of.title}`}</button>]
        : of.carried
          ? [`On ${of.title}’s canvas, as a lane of the project. ${of.auto ? `Stopping sharing ${of.title} takes it off too.` : 'Taken off, it stays there as it is now.'}`, <><a className="share-primary" href={of.url} target="_blank" rel="noopener noreferrer">Open {of.title}’s canvas ↗</a>{!of.auto && <button type="button" className="text-button" disabled={busy} onClick={() => void command('stop')}>Take off</button>}</>]
          : [`Not on ${of.title}’s canvas. This project’s worktrees are added one by one.`, <button type="button" className="share-primary" disabled={busy} onClick={() => void command('start', false, endpoint, false)}>{busy ? 'Adding…' : `Add to ${of.title}’s canvas`}</button>];
    return <div className="dock-pane share-pane" aria-label="Share"><div className="dock-body share-body">
      <h3>Share {name}</h3>
      <p>This worktree is a lane of {of.title}.</p>
      <div aria-live="polite" role="status"><p>{line}</p></div>
      {action && <div className="share-actions">{action}</div>}
      {error && <p role="alert">{error}</p>}
    </div></div>;
  }
  return <div className="dock-pane share-pane" aria-label="Share"><div className="dock-body share-body">
    <h3>Share {name}</h3>
    <p>Only this project’s screens, comments and updates are shared. Your other local projects stay private.</p>
    {state && ['idle', 'error'].includes(state.phase) && !state.resume && <p>Sharing sends this project’s name and this Mac’s name to avec.dev, where you approve this Mac once.</p>}
    <div aria-live="polite" role="status">
      {!state && <p>Checking sharing…</p>}
      {state?.phase === 'starting' && <p>Preparing your sharing link…</p>}
      {state?.phase === 'waiting' && <><p>Approve this Mac on avec.dev. Screens start appearing there once you do.</p>{state.oldLinkOpen && <p>This project’s old link could not be closed yet. Avec closes it the next time it reaches the room.</p>}<a className="share-primary" href={state.url && withProject(state.url, name)} target="_blank" rel="noopener" referrerPolicy="origin">Continue on avec.dev ↗</a></>}
      {state?.phase === 'shared' && state.moving && <p>Moving onto this link: its own older link to this canvas is being closed. Then what it did meanwhile goes on there, and everything new after.</p>}
      {state?.phase === 'shared' && state.parked && <><p>Could not move onto this link: {state.parked}</p><div className="share-actions"><button type="button" className="share-primary" disabled={busy} onClick={() => void retry()}>{busy ? 'Trying…' : 'Try again'}</button></div></>}
      {state?.phase === 'shared' && <><p>{sharedLine(state)}</p><div className="share-actions"><a className="share-primary" href={state.url} target="_blank" rel="noopener noreferrer">Open shared project ↗</a><button type="button" className="text-button" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy link'}</button></div><p>Stopping sharing leaves already shared screens and comments on avec.dev.</p>{state.commit?.length ? <p>Commit {state.commit.map((f, i) => <span key={f}>{i ? ' and ' : ''}<code>{f}</code></span>)} together, so other checkouts of this repository join this canvas.</p> : null}</>}
      {state?.phase === 'other' && <p>{state.project} is already sharing from this local server. Open that project and stop sharing before connecting this one.</p>}
    </div>
    {(error || (state?.problem && !state.ownerWaiting && !state.repoHeld)) && <p role="alert">{error || state?.problem}</p>}
    {state?.repoOther && <div className="share-actions">
      <button type="button" className="share-primary" disabled={busy} onClick={() => void command('start', true)}>Share this project to its own canvas</button>
    </div>}
    {state?.repoOther && <p>What it already sent to that canvas stays there, and nothing is deleted.</p>}
    {ownerStep(state).kind === 'elsewhere' && <p>
      Only this Mac’s owner can confirm who owns it, in their own browser: open <a href={location.origin} target="_blank" rel="noopener noreferrer">{location.origin}</a> there, or run <code>avec open</code> in Terminal.
    </p>}
    {state?.ownerConflict && (({ current, named }) => current ? <>
      <div className="share-whos">
        <Who label="This Mac" p={current} />
        <Who label="This canvas" p={named} />
      </div>
      {sameName(current, named)
        ? <p role="alert">Two different accounts are both called {current.name}. This Mac belongs to {person(current)}. This project’s canvas says it is {person(named)}’s.</p>
        : <p role="alert">This Mac belongs to {person(current)}. This project’s canvas says it is {person(named)}’s.</p>}
      <p>{OWNING}</p>
      <div className="share-actions">
        <button type="button" className="share-primary" disabled={busy} onClick={() => void command('stop')}>Keep {current.name} and stop sharing here</button>
        {named.email
          ? <button type="button" className="text-button" disabled={busy} onClick={() => void makeOwner(named)}>Make {sameName(current, named) ? person(named) : named.name} the owner of this Mac</button>
          : <button type="button" className="text-button" disabled={busy} onClick={() => void makeOwner(named)}>Check again</button>}
      </div>
      {!named.email && <EmailUnknown named={named} home={home} checked={checked} />}
    </> : <>
      {named.email && <Who label="Owner" p={named} />}
      {named.email
        ? <p>Avec will treat {person(named)} as the owner of this Mac. {OWNING}</p>
        : <EmailUnknown named={named} home={home} checked={checked} />}
      <div className="share-actions">
        <button type="button" className="share-primary" disabled={busy} onClick={() => void makeOwner(named)}>{named.email ? `Make ${named.name} the owner and share` : 'Check again'}</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => void command('stop')}>Stop sharing</button>
      </div>
    </>)(state.ownerConflict)}
    {state && ['idle', 'error'].includes(state.phase) && <button type="button" className="share-primary" disabled={busy} onClick={() => void command('start')}>{busy ? 'Starting…' : state.resume ? 'Resume sharing' : 'Share on avec.dev'}</button>}
    {waiting && <button type="button" className="text-button" disabled={busy} onClick={() => void command('cancel')}>Cancel</button>}
    {state?.phase === 'shared' && !state.ownerConflict && <button type="button" className="text-button" disabled={busy} onClick={() => void command('stop')}>Stop sharing</button>}
  </div></div>;
}
