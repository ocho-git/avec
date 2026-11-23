import { useEffect, useState, type FormEvent } from 'react';
import type { CanvasState, Op } from '@avec/protocol';
import type { EmailMode, Me, Member, RoomApi } from '../../auth/api.ts';
import type { ProposeResult } from '../../store/source.ts';
import { CloseIcon } from '../icons.tsx';
import { signOut } from './Account.tsx';

interface PeoplePanelProps {
  api: RoomApi;
  canvasId: string;
  state: CanvasState;
  /** Goes up when the state changed (it is changed in place). */
  rev: number;
  propose(op: Op): Promise<ProposeResult>;
  /** People on the canvas right now. */
  here?: ReadonlySet<string>;
  onClose(): void;
}

/**
 * Who is on this shared canvas, and an invite for one more. Sending the email ourselves comes later. A Mac's owner
 * also says, per person, who may prompt the agents on that Mac.
 */
export function PeoplePanel({ api, canvasId, state, propose, here, onClose }: PeoplePanelProps) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ link: string; email: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const [emailMode, setEmailMode] = useState<EmailMode | null>(null);
  useEffect(() => {
    void api.emailMode(canvasId).then((a) => a.ok && setEmailMode(a.value.email));
  }, [api, canvasId]);
  const changeEmail = async (next: EmailMode) => {
    const before = emailMode;
    setEmailMode(next);
    const answer = await api.setEmailMode(canvasId, next);
    if (!answer.ok) {
      setEmailMode(before);
      setProblem(answer.reason);
    }
  };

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

  // My Macs on this canvas: who may prompt their agents is mine to say.
  const myHosts = me ? me.hosts.filter((h) => h.canvas === canvasId) : [];
  const mayPrompt = (host: string, person: string) => {
    const grant = state.grants[host]?.[person];
    return grant !== undefined && grant.by === me?.person.id && grant.level >= 2;
  };
  const [pending, setPending] = useState<string | null>(null);
  const setPrompt = async (host: string, person: string, on: boolean) => {
    setPending(`${host}:${person}`);
    setProblem(null);
    const result = await propose({ type: 'grant.changed', host, person, level: on ? 2 : 1 });
    setPending(null);
    if (!result.ok) setProblem(result.reason);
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
              <div className="people-line">
                <span className="people-name">
                  {(here?.has(m.id) || me?.person.id === m.id) && <span className="people-here" title="Here now" />}
                  {m.name}
                  {me?.person.id === m.id && <span className="people-you"> (you)</span>}
                </span>
                {m.role === 'owner' && <span className="people-role">Owner</span>}
              </div>
              {me?.person.id !== m.id &&
                myHosts.map((h) => {
                  const on = mayPrompt(h.id, m.id);
                  return (
                    <button
                      key={h.id}
                      type="button"
                      role="switch"
                      className="switch people-switch"
                      aria-checked={on}
                      disabled={pending === `${h.id}:${m.id}`}
                      onClick={() => void setPrompt(h.id, m.id, !on)}
                    >
                      <span className="switch-track" aria-hidden="true" />
                      May prompt agents on {h.name}
                    </button>
                  );
                })}
            </li>
          ))}
        </ul>
        {myHosts.length > 0 && members && members.length > 1 && (
          <p className="people-note people-explain">
            Someone who may prompt can ask your agent to change code on that Mac. You still approve which tools it uses. Without it, each request waits for you to allow it.
          </p>
        )}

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
      {emailMode && (
        <label className="people-email">
          <span>Email me</span>
          <select value={emailMode} onChange={(e) => void changeEmail(e.target.value as EmailMode)}>
            <option value="smart">Only what I have not seen</option>
            <option value="always">Everything for me</option>
            <option value="never">Never</option>
          </select>
        </label>
      )}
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
