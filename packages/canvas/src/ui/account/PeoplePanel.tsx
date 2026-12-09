import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { trustedHere, untrustedLine } from '../../store/device-key.ts';
import type { CanvasState, Op } from '@avec/protocol';
import type { EmailMode, Me, Member, Profile, RoomApi, Roster } from '../../auth/api.ts';
import type { ProposeResult } from '../../store/source.ts';
import { AccountMenu } from './AccountMenu.tsx';
import { Clipped } from '../Clipped.tsx';
import { personLine } from '../../model/person-line.ts';
import { ProfileSheet } from './ProfileSheet.tsx';
import { Avatar } from '../People.tsx';
import { AtIcon, BellIcon, ChainLinkIcon, CheckIcon, CopyIcon, PaperPlaneIcon, PenIcon, RenewIcon, TrashIcon } from '../icons.tsx';
import { Select } from '../Select.tsx';
import { Tooltip } from '../Tooltip.tsx';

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

/** "6 days left", "3 h left". */
function left(t: number | string, now: number): string {
  const hours = (stamp(t) - now) / 3_600_000;
  if (!Number.isFinite(hours) || hours <= 0) return 'Expired';
  return hours < 48 ? `${Math.max(1, Math.round(hours))} h left` : `${Math.round(hours / 24)} days left`;
}

/** A Mac's name without the network's part: "jips-macbook-pro-2-4.home" is "jips-macbook-pro-2-4". */
const macName = (name: string): string => name.replace(/\.(home|local|lan)$/i, '');

/** A person's quiet second line: their @username and their checked email, where known; nothing when neither is. */
function PersonSub({ username, email }: { username?: string | undefined; email?: string | undefined }) {
  const line = personLine({ username: username ?? null, email: email ?? null });
  if (!line.username && !line.email) return null;
  return (
    <span className="share-sub">
      {line.username && <span className="share-sub-name">{line.username}</span>}
      {line.email && <Clipped text={line.email} className="share-sub-email" />}
    </span>
  );
}

/** The link as it reads, without the scheme. */
const shown = (link: string): string => link.replace(/^https?:\/\//, '');

function useCopied(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return [copied, (text) => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false))];
}

/** A link on one line, copied with one press. */
function LinkField({ link, label, children }: { link: string; label: string; children?: React.ReactNode }) {
  const [copied, copy] = useCopied();
  return (
    <div className="invite-row">
      <span className="invite-lead">
        <ChainLinkIcon />
      </span>
      <span className="invite-link">{shown(link)}</span>
      <Tooltip tip={copied ? 'Copied' : 'Copy link'}>
        <button type="button" className="share-icon" onClick={() => copy(link)} aria-label={copied ? 'Copied' : `Copy ${label}`}>
          {copied ? <CheckIcon /> : <CopyIcon />}
        </button>
      </Tooltip>
      {children}
    </div>
  );
}

/**
 * Sharing. You, kept at the top while the rest scrolls: your picture, name, how you are emailed, edit and sign
 * out. Then the people on this canvas, one row each: whether their @claude reaches your agent straight away, and
 * for the owner a way to take them off. Then bringing people in: an invite by email, and the join link.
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

  // Whose @claude reaches the agents on my Macs straight away: mine to say, per person.
  const myHosts = me ? me.hosts.filter((h) => h.canvas === canvasId) : [];
  const mayPrompt = (host: string, person: string) => {
    const grant = state.grants[host]?.[person];
    return grant !== undefined && grant.by === me?.person.id && grant.level >= 2;
  };
  const [pending, setPending] = useState<string | null>(null);
  const setPrompt = async (host: string, person: string, on: boolean) => {
    // The Mac takes a grant from the shared canvas only from a browser it trusts.
    if (!trustedHere(state, host)) return setProblem(untrustedLine('your Mac'));
    setPending(`${host}:${person}`);
    setProblem(null);
    const result = await propose({ type: 'grant.changed', host, person, level: on ? 2 : 1 });
    setPending(null);
    if (!result.ok) setProblem(result.reason);
  };

  // Taking someone off: asked once, in their row.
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

  // Inviting by email (also how someone taken off is let back).
  const [email, setEmail] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [sent, setSent] = useState<{ email: string; link: string; sent: boolean } | null>(null);
  const send = async (address: string) => {
    setInviteBusy(true);
    setProblem(null);
    const answer = await api.invite(canvasId, address);
    setInviteBusy(false);
    if (!answer.ok) return setProblem(answer.reason);
    setSent({ email: address, link: answer.value.link, sent: answer.value.sent !== false });
    setEmail('');
    await load();
  };
  const invite = (e: FormEvent) => {
    e.preventDefault();
    if (email.trim()) void send(email.trim());
  };

  // The join link: a new one makes the old one stop.
  const [askRenew, setAskRenew] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const renew = async () => {
    setRenewing(true);
    setProblem(null);
    const answer = await api.rotateJoinLink(canvasId);
    setRenewing(false);
    if (!answer.ok) return setProblem(answer.reason);
    setAskRenew(false);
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

  const others = members?.filter((m) => m.id !== me?.person.id) ?? [];
  const showPrompt = myHosts.length > 0 && others.length > 0;

  return (
    <div className="dock-pane people" aria-label="Sharing">
      <div className="dock-body share">
        {profile && (
          <section className="share-me" aria-label="You">
            <div className="share-me-card">
              <AccountMenu api={api} person={{ id: profile.id, name: profile.name }} email={me?.email} face={40} align="start" className="share-me-account">
                <span className="share-who">
                  <strong>{profile.name}</strong>
                  <span>{profile.username ? `@${profile.username}` : 'No username'}</span>
                </span>
              </AccountMenu>
              <Tooltip tip="Edit profile">
                <button type="button" className="share-icon" onClick={() => setEditing(true)} aria-label="Edit profile">
                  <PenIcon />
                </button>
              </Tooltip>
            </div>
            {emailMode && (
              <Select
                label="Email me about this canvas"
                icon={<BellIcon />}
                value={emailMode}
                onChange={(next) => void changeEmail(next)}
                options={[
                  { value: 'smart', label: 'Email what I miss' },
                  { value: 'always', label: 'Email everything for me' },
                  { value: 'never', label: 'No email' },
                ]}
              />
            )}
          </section>
        )}

        <section className="share-section" aria-label="People">
          <header className="share-head">
            <h3>{members ? `${members.length} ${members.length === 1 ? 'Person' : 'People'}` : 'People'}</h3>
            {showPrompt && (
              <Tooltip wide tip="On: their @claude goes straight to the agent on your Mac. Off: you allow each request first.">
                <span className="share-col" tabIndex={0}>
                  Can edit
                </span>
              </Tooltip>
            )}
          </header>
          {members === null && !problem && <p className="share-quiet">Loading</p>}
          <ul className="share-people">
            {members?.map((m) => {
              const mine = me?.person.id === m.id;
              const asking = removing === m.id;
              return (
                <li key={m.id} className="share-person" data-asking={asking || undefined}>
                  <div className="share-line">
                    <span className="share-face">
                      <Avatar id={m.id} name={m.name} size={32} />
                      {(here?.has(m.id) || mine) && <span className="share-here" title="Here now" />}
                    </span>
                    <span className="share-who">
                      <strong>
                        {m.name}
                        {mine && <span className="share-you"> · you</span>}
                      </strong>
                      <PersonSub username={m.username} email={m.email} />
                    </span>
                    {owner && !mine && m.role !== 'owner' && !asking && (
                      <Tooltip tip="Remove">
                        <button type="button" className="share-icon share-remove" onClick={() => setRemoving(m.id)} aria-label={`Remove ${m.name}`}>
                          <TrashIcon />
                        </button>
                      </Tooltip>
                    )}
                    {m.role === 'owner' && <span className="share-chip">Owner</span>}
                    {!mine &&
                      myHosts.map((h) => {
                        const on = mayPrompt(h.id, m.id);
                        return (
                          <Tooltip key={h.id} tip={`${on ? `${m.name} can edit` : `${m.name} asks first`}${myHosts.length > 1 ? ` on ${macName(h.name)}` : ''}`}>
                            <button
                              type="button"
                              role="switch"
                              className="share-switch"
                              aria-checked={on}
                              aria-label={`${m.name} can edit through your agent on ${macName(h.name)}`}
                              disabled={pending === `${h.id}:${m.id}`}
                              onClick={() => void setPrompt(h.id, m.id, !on)}
                            >
                              <span className="switch-track" aria-hidden="true" />
                            </button>
                          </Tooltip>
                        );
                      })}
                  </div>
                  {asking && (
                    <div className="share-ask" role="alertdialog" aria-label={`Remove ${m.name}`}>
                      <p>Remove {m.name}? Only a new email invite lets them back.</p>
                      <button type="button" className="share-quiet-button" onClick={() => setRemoving(null)} disabled={removeBusy}>
                        Cancel
                      </button>
                      <button type="button" className="share-quiet-button share-danger" onClick={() => void remove(m.id)} disabled={removeBusy}>
                        {removeBusy ? 'Removing' : 'Remove'}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
            {owner &&
              roster?.invited?.map((i) => (
                <li key={`invited:${i.email}`} className="share-person share-waiting">
                  <div className="share-line">
                    <span className="share-face share-face-empty" aria-hidden="true">
                      <PaperPlaneIcon />
                    </span>
                    <span className="share-who">
                      <strong><Clipped text={i.email} /></strong>
                      <span>Invited · {left(i.expires, now)}</span>
                    </span>
                  </div>
                </li>
              ))}
          </ul>
        </section>

        <section className="invite" aria-label="Invite">
          <header className="invite-head">
            <h3>Invite people</h3>
            <p>{owner && roster?.joinLink ? 'Send an email invite, or share the link.' : 'They get an email with a link to join.'}</p>
          </header>
          <div className="invite-group">
            <form className="invite-row" onSubmit={invite}>
              <span className="invite-lead">
                <AtIcon />
              </span>
              <input type="email" inputMode="email" autoComplete="off" placeholder="name@example.com" aria-label="Email address to invite" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
              <Tooltip tip="Send invite">
                <button type="submit" className="invite-send" data-ready={(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) && !inviteBusy) || undefined} disabled={inviteBusy || !email.trim()} aria-label="Send invite">
                  <PaperPlaneIcon />
                </button>
              </Tooltip>
            </form>
            {owner && roster?.joinLink && (
              <LinkField link={roster.joinLink} label="join link">
                <Tooltip tip="New link: the old one stops working">
                  <button type="button" className="share-icon" onClick={() => setAskRenew(true)} aria-label="New join link">
                    <RenewIcon />
                  </button>
                </Tooltip>
              </LinkField>
            )}
          </div>
          {sent && (
            <div className="invite-note" role="status">
              {sent.sent ? (
                <p>
                  <CheckIcon /> Sent to {sent.email}
                </p>
              ) : (
                <>
                  <p>Could not email {sent.email}. Send them this link:</p>
                  <div className="invite-group">
                    <LinkField link={sent.link} label="invite link" />
                  </div>
                </>
              )}
            </div>
          )}
          {askRenew && (
            <div className="share-ask" role="alertdialog" aria-label="New join link">
              <p>New link? The old one stops working.</p>
              <button type="button" className="share-quiet-button" onClick={() => setAskRenew(false)} disabled={renewing}>
                Cancel
              </button>
              <button type="button" className="share-quiet-button share-strong" onClick={() => void renew()} disabled={renewing}>
                {renewing ? 'Making' : 'New link'}
              </button>
            </div>
          )}
        </section>

        {owner && roster?.removed && roster.removed.length > 0 && (
          <section className="share-section" aria-label="Removed">
            <header className="share-head">
              <h3>Removed · {roster.removed.length}</h3>
            </header>
            <ul className="share-people">
              {roster.removed.map((r) => (
                <li key={`${r.person}:${r.email ?? ''}`} className="share-person share-waiting">
                  <div className="share-line">
                    <span className="share-face">
                      <Avatar id={r.person} name={r.name ?? r.email ?? '?'} size={32} />
                    </span>
                    <span className="share-who">
                      <strong>{r.name ?? r.email}</strong>
                      {r.name && r.email && <PersonSub email={r.email} />}
                    </span>
                    {r.email && (
                      <button type="button" className="share-quiet-button" onClick={() => void send(r.email!)} disabled={inviteBusy}>
                        Invite
                      </button>
                    )}
                  </div>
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
