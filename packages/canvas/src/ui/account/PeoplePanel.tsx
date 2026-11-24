import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { CanvasState, Op } from '@avec/protocol';
import type { EmailMode, Me, Member, Profile, RoomApi, Roster } from '../../auth/api.ts';
import type { ProposeResult } from '../../store/source.ts';
import { timeAgo } from '../../model/time.ts';
import { signOut } from './Account.tsx';
import { ProfileSheet } from './ProfileSheet.tsx';
import { Avatar } from '../People.tsx';

interface PeoplePanelProps {
  api: RoomApi;
  canvasId: string;
  state: CanvasState;
  /** Goes up when the state changed (it is changed in place). */
  rev: number;
  propose(op: Op): Promise<ProposeResult>;
  /** People on the canvas right now. */
  here?: ReadonlySet<string>;
  /** My profile changed: the page shows it everywhere at once. */
  onProfile(p: Profile): void;
}

const stamp = (t: number | string): number => (typeof t === 'number' ? t : Date.parse(t));

/** "in 6 days", "in 3 h", "soon", or "expired". */
function untilLabel(t: number | string, now: number): string {
  const d = stamp(t) - now;
  if (!Number.isFinite(d)) return '';
  if (d <= 0) return 'Expired';
  const hours = d / 3_600_000;
  if (hours < 1) return 'Expires soon';
  if (hours < 48) return `Expires in ${Math.round(hours)} h`;
  return `Expires in ${Math.round(hours / 24)} days`;
}

/** A button that copies a text and says so for a moment. */
function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="sharing-button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => setCopied(false),
        );
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  );
}

/**
 * Sharing: you at the top (your profile, how you are emailed, signing out), then each person on this canvas with their
 * own row, then how to bring in more: an email invite, a link anyone can join by (the owner can make it a new one if
 * it leaked) and the people who were taken off. Only the owner sees the link, the pending invites and the removed.
 */
export function PeoplePanel({ api, canvasId, state, propose, here, onProfile }: PeoplePanelProps) {
  const [roster, setRoster] = useState<Roster | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [now] = useState(() => Date.now());
  const members: Member[] | null = roster?.members ?? null;
  const owner = !!me && members?.find((m) => m.id === me.person.id)?.role === 'owner';
  const profile: Profile | null = me ? (me.profile ?? { id: me.person.id, name: me.person.name }) : null;

  const load = useCallback(async () => {
    const a = await api.members(canvasId);
    if (a.ok) setRoster(a.value);
    else setProblem(a.reason);
  }, [api, canvasId]);
  useEffect(() => {
    void load();
    void api.me().then((a) => a.ok && setMe(a.value));
  }, [api, load]);

  const saved = (p: Profile) => {
    setMe((m) => (m ? { ...m, profile: p, person: { ...m.person, name: p.name } } : m));
    setRoster((r) => (r ? { ...r, members: r.members.map((x) => (x.id === p.id ? { ...x, name: p.name, username: p.username, avatar: p.avatar } : x)) } : r));
    onProfile(p);
  };

  // How I am emailed about this canvas.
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

  // Who may prompt the agents on my Macs: mine to say, per person.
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

  // Taking someone off: asked once, in the row, before it is done.
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const remove = async (person: string) => {
    setRemoveBusy(true);
    setProblem(null);
    const answer = await api.removeMember(canvasId, person);
    setRemoveBusy(false);
    if (!answer.ok) return setProblem(answer.reason);
    setRemoving(null);
    await load();
  };

  // Inviting by email.
  const [email, setEmail] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [sent, setSent] = useState<{ email: string; link: string; sent: boolean } | null>(null);
  const invite = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!address) return;
    setInviteBusy(true);
    setProblem(null);
    const answer = await api.invite(canvasId, address);
    setInviteBusy(false);
    if (!answer.ok) return setProblem(answer.reason);
    setSent({ email: address, link: answer.value.link, sent: answer.value.sent !== false });
    setEmail('');
    await load();
  };

  // The join link: a new one makes the old one stop.
  const [askRotate, setAskRotate] = useState(false);
  const [rotating, setRotating] = useState(false);
  const rotate = async () => {
    setRotating(true);
    setProblem(null);
    const answer = await api.rotateJoinLink(canvasId);
    setRotating(false);
    if (!answer.ok) return setProblem(answer.reason);
    setAskRotate(false);
    setRoster((r) => (r ? { ...r, joinLink: answer.value.joinLink } : r));
  };

  if (editing && profile) {
    return (
      <div className="dock-pane people" aria-label="Sharing">
        <header className="dock-head">
          <h2>Your profile</h2>
        </header>
        <div className="dock-body">
          <ProfileSheet api={api} profile={profile} onSaved={saved} onDone={() => setEditing(false)} />
        </div>
      </div>
    );
  }

  return (
    <div className="dock-pane people" aria-label="Sharing">
      <div className="dock-body sharing-body">
        {profile && (
          <section className="sharing-me" aria-label="You">
            <div className="sharing-me-top">
              <Avatar id={profile.id} name={profile.name} size={44} />
              <div className="sharing-me-who">
                <strong>{profile.name}</strong>
                <span>{profile.username ? `@${profile.username}` : 'No username yet'}</span>
              </div>
              <button type="button" className="sharing-button" onClick={() => setEditing(true)}>
                Edit profile
              </button>
            </div>
            <div className="sharing-me-rows">
              {emailMode && (
                <label className="sharing-row-line">
                  <span>Email me</span>
                  <select value={emailMode} onChange={(e) => void changeEmail(e.target.value as EmailMode)}>
                    <option value="smart">Only what I have not seen</option>
                    <option value="always">Everything for me</option>
                    <option value="never">Never</option>
                  </select>
                </label>
              )}
              <div className="sharing-row-line">
                <span>Signed in</span>
                <button type="button" className="sharing-link" onClick={() => void signOut(api)}>
                  Sign out
                </button>
              </div>
            </div>
          </section>
        )}

        <section className="sharing-section" aria-label="People">
          <h3>People{members ? ` · ${members.length}` : ''}</h3>
          {members === null && !problem && <p className="sharing-quiet">Loading</p>}
          <ul className="sharing-people">
            {members?.map((m) => {
              const mine = me?.person.id === m.id;
              const asking = removing === m.id;
              return (
                <li key={m.id} className="sharing-person">
                  <div className="sharing-person-line">
                    <span className="sharing-face">
                      <Avatar id={m.id} name={m.name} size={36} />
                      {(here?.has(m.id) || mine) && <span className="people-here" title="Here now" />}
                    </span>
                    <span className="sharing-person-who">
                      <strong>
                        {m.name}
                        {mine && <span className="sharing-you"> (you)</span>}
                      </strong>
                      {m.username && <span>@{m.username}</span>}
                    </span>
                    {m.role === 'owner' && <span className="sharing-chip">Owner</span>}
                    {owner && !mine && m.role !== 'owner' && !asking && (
                      <button type="button" className="sharing-link sharing-remove" onClick={() => setRemoving(m.id)}>
                        Remove
                      </button>
                    )}
                  </div>
                  {asking && (
                    <div className="sharing-confirm" role="alertdialog" aria-label={`Remove ${m.name}`}>
                      <p>
                        Remove {m.name}? They are let go at once and cannot come back, by link or by signing in, until you invite them again by email.
                      </p>
                      <div className="sharing-confirm-actions">
                        <button type="button" className="sharing-button" onClick={() => setRemoving(null)} disabled={removeBusy}>
                          Cancel
                        </button>
                        <button type="button" className="sharing-button sharing-danger" onClick={() => void remove(m.id)} disabled={removeBusy}>
                          {removeBusy ? 'Removing' : 'Remove'}
                        </button>
                      </div>
                    </div>
                  )}
                  {!mine &&
                    myHosts.map((h) => {
                      const on = mayPrompt(h.id, m.id);
                      return (
                        <button
                          key={h.id}
                          type="button"
                          role="switch"
                          className="switch people-switch sharing-switch"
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
              );
            })}
          </ul>
          {myHosts.length > 0 && members && members.length > 1 && (
            <p className="sharing-quiet">Someone who may prompt can ask your agent to change code on that Mac. You still approve which tools it uses. Without it, each request waits for you to allow it.</p>
          )}
        </section>

        <section className="sharing-section" aria-label="Invite">
          <h3>Invite</h3>
          <form className="sharing-invite" onSubmit={(e) => void invite(e)}>
            <input type="email" inputMode="email" autoComplete="off" placeholder="friend@example.com" aria-label="Email address to invite" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
            <button type="submit" className="sharing-button sharing-primary" disabled={inviteBusy || !email.trim()}>
              {inviteBusy ? 'Sending' : 'Send invite'}
            </button>
          </form>
          {sent && (
            <div className="sharing-note" role="status">
              {sent.sent ? (
                <p>Invite sent to {sent.email}. The link in it works once, for that address, for a week.</p>
              ) : (
                <>
                  <p>The email could not be sent. Send this link to {sent.email} yourself: it works once, for that address, for a week.</p>
                  <div className="sharing-linkrow">
                    <input readOnly value={sent.link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
                    <CopyButton text={sent.link} />
                  </div>
                </>
              )}
            </div>
          )}
          {owner && roster?.invited && roster.invited.length > 0 && (
            <ul className="sharing-list" aria-label="Invites waiting">
              {roster.invited.map((i) => (
                <li key={i.email}>
                  <span>{i.email}</span>
                  <small>{untilLabel(i.expires, now)}</small>
                </li>
              ))}
            </ul>
          )}
        </section>

        {owner && roster?.joinLink && (
          <section className="sharing-section" aria-label="Join link">
            <h3>Join link</h3>
            <p className="sharing-quiet">Anyone who signs in with this link joins the canvas. Share it only with people you trust.</p>
            <div className="sharing-linkrow">
              <input readOnly value={roster.joinLink} aria-label="Join link" onFocus={(e) => e.currentTarget.select()} />
              <CopyButton text={roster.joinLink} />
            </div>
            {askRotate ? (
              <div className="sharing-confirm" role="alertdialog" aria-label="Make a new join link">
                <p>Make a new link? The old one stops working at once. People already on the canvas stay.</p>
                <div className="sharing-confirm-actions">
                  <button type="button" className="sharing-button" onClick={() => setAskRotate(false)} disabled={rotating}>
                    Cancel
                  </button>
                  <button type="button" className="sharing-button sharing-primary" onClick={() => void rotate()} disabled={rotating}>
                    {rotating ? 'Making' : 'Make a new link'}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="sharing-link" onClick={() => setAskRotate(true)}>
                Make a new link
              </button>
            )}
          </section>
        )}

        {owner && roster?.removed && roster.removed.length > 0 && (
          <section className="sharing-section" aria-label="Removed">
            <h3>Removed</h3>
            <p className="sharing-quiet">They cannot join again, by link or by signing in, until you invite them by email.</p>
            <ul className="sharing-list">
              {roster.removed.map((r) => (
                <li key={`${r.person}:${r.email ?? ''}`}>
                  <span>
                    {r.name}
                    {r.email && <small className="sharing-email"> · {r.email}</small>}
                  </span>
                  <small>{timeAgo(stamp(r.at), now)}</small>
                </li>
              ))}
            </ul>
          </section>
        )}

        {problem && (
          <p className="people-problem" role="alert">
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}
