import { useState } from 'react';
import { ownSimulator, type OwnSimulator } from '../store/sim.ts';

const SEEN = (lane: string) => `avec.own-sim-note.${lane}`;

/**
 * Said once per project, above the phone: Avec now takes its screens in a simulator of its own, which starts as a copy
 * of the person's only once theirs is closed. One action copies it now; a quieter one takes the screens in the
 * person's own simulator instead, as before, with what that costs said where it is chosen.
 */
export function OwnSimNote({ base, lane, own, onChanged }: { base: string; lane: string; own: OwnSimulator; onChanged(): void }) {
  const [seen, setSeen] = useState(() => { try { return localStorage.getItem(SEEN(lane)) === '1'; } catch { return false; } });
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);
  const done = () => { try { localStorage.setItem(SEEN(lane), '1'); } catch { /* private mode */ } setSeen(true); };
  const run = async (action: 'copy' | 'use-mine' | 'use-avec') => {
    setWorking(true);
    const answer = await ownSimulator(base, action);
    setWorking(false);
    if (!answer.ok) return setSaid(answer.reason);
    setSaid(action === 'copy' ? 'Copied. The next screens use it.' : null);
    setAsking(false);
    onChanged();
  };

  if (own.inMine) {
    return (
      <div className="own-sim-note" role="note">
        <p>Screens are taken in your own simulator: Avec opens and closes the app there for every round.</p>
        <div className="own-sim-actions">
          <button type="button" className="share-quiet-button" disabled={working} onClick={() => void run('use-avec')}>Use Avec’s own</button>
        </div>
      </div>
    );
  }
  if (!own.empty || seen) return null;
  return (
    <div className="own-sim-note" role="note">
      <p>
        Avec now takes its screens in a simulator of its own, so yours is left alone. It becomes a copy of yours, with your
        logins and permissions, once yours is closed. Until then the app there may be signed out.
      </p>
      {said && <p className="own-sim-said" role="status">{said}</p>}
      {asking ? (
        <>
          <p>
            Avec will open and close the app on your simulator for every round, as before. Choose this when a login
            cannot be copied: a copy holding the same sign-in can sign your own simulator out.
          </p>
          <div className="own-sim-actions">
            <button type="button" className="share-quiet-button share-strong" disabled={working} onClick={() => void run('use-mine')}>Use my simulator</button>
            <button type="button" className="share-quiet-button" onClick={() => setAsking(false)}>Back</button>
          </div>
        </>
      ) : (
        <div className="own-sim-actions">
          <button type="button" className="share-quiet-button share-strong" disabled={working} title="Close Simulator for a moment first: Avec never closes it itself." onClick={() => void run('copy')}>{working ? 'Copying…' : 'Copy my simulator now'}</button>
          <button type="button" className="share-quiet-button" onClick={() => setAsking(true)}>Use mine instead</button>
          <button type="button" className="share-quiet-button" onClick={done}>Not now</button>
        </div>
      )}
    </div>
  );
}
