import { useEffect, useState, type FormEvent } from 'react';
import type { Me, Member, RoomApi } from '../../auth/api.ts';
import { CloseIcon } from '../icons.tsx';
import { signOut } from './Account.tsx';

/** Who is on this shared canvas, and an invite for one more. Sending the email ourselves comes later. */
export function PeoplePanel({ api, canvasId, onClose }: { api: RoomApi; canvasId: string; onClose(): void }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ link: string; email: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void api.members(canvasId).then((a) => (a.ok ? setMembers(a.value.members) : setProblem(a.reason)));
    void api.me().then((a) => a.ok && setMe(a.value));
  }, [api, canvasId]);

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!address) return;
    setBusy(true);
    setProblem(null);
    const answer = await api.invite(canvasId, address);
    setBusy(false);
    if (!answer.ok) {
      setProblem(answer.reason);
      return;
    }
    setMade({ link: answer.value.link, email: address });
    setCopied(false);
    setEmail('');
  };

  const copy = async () => {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made.link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <aside className="dock dock-right people" aria-label="People">
      <header className="dock-head">
        <h2>People</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close people">
          <CloseIcon />
        </button>
      </header>
      <div className="dock-body">
        <ul className="people-list">
          {members === null && !problem && <li className="dock-empty">Loading</li>}
          {members?.map((m) => (
            <li key={m.id}>
              <span className="people-name">
                {m.name}
                {me?.person.id === m.id && <span className="people-you"> (you)</span>}
              </span>
              {m.role === 'owner' && <span className="people-role">Owner</span>}
            </li>
          ))}
        </ul>

        <form className="people-invite" onSubmit={(e) => void invite(e)}>
          <label className="people-label" htmlFor="invite-email">
            Invite by email
          </label>
          <div className="people-row">
            <input id="invite-email" type="email" inputMode="email" autoComplete="off" placeholder="friend@example.com" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
            <button type="submit" className="text-button" disabled={busy || !email.trim()}>
              {busy ? 'Making' : 'Invite'}
            </button>
          </div>
        </form>

        {made && (
          <div className="people-made" role="status">
            <div className="people-row">
              <input readOnly value={made.link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="text-button" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="people-note">
              Send this link to {made.email} yourself. It works once, for that address only, for a week.
            </p>
          </div>
        )}
        {problem && (
          <p className="people-problem" role="alert">
            {problem}
          </p>
        )}
      </div>
      <footer className="people-foot">
        <span>{me ? `Signed in as ${me.person.name}` : ''}</span>
        <span className="people-foot-links">
          <a href="/?list">All canvases</a>
          <button type="button" className="link" onClick={() => void signOut(api)}>
            Sign out
          </button>
        </span>
      </footer>
    </aside>
  );
}
