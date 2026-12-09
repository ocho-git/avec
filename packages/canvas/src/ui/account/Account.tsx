import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { CanvasSummary, Me, RoomApi } from '../../auth/api.ts';
import type { Route } from '../../route.ts';
import { forgetKeptCanvases } from '../../store/logcache.ts';
import { AccountMenu } from './AccountMenu.tsx';
import { Home } from './Home.tsx';
import { Landing } from './Landing.tsx';
import { destination, fits, quickApproval, suggestedCanvas, suggestedProject, type Fit } from './share-flow.ts';
import { SignIn, type SignedIn } from './SignIn.tsx';

/** What a friend reads first, on the sign-in screen. */
const WHAT = 'Avec shows every branch of an app as it runs, with its agent and the people working on it.';

const canvasPath = (id: string) => `/c/${encodeURIComponent(id)}`;

/** Signs out of ours and of Firebase, forgets the canvases this browser kept, then back to the start. */
export async function signOut(api: RoomApi): Promise<void> {
  await api.signOut();
  const { signOutFirebase } = await import('../../auth/firebase.ts');
  await signOutFirebase();
  await forgetKeptCanvases();
  location.assign('/');
}

/** Ends every session of mine, on every browser and device, then signs this one out of Firebase too. */
export async function signOutEverywhere(api: RoomApi): Promise<void> {
  const answer = await api.signOutEverywhere();
  if (!answer.ok && answer.status !== 401) return void alert(answer.reason);
  const { signOutFirebase } = await import('../../auth/firebase.ts');
  await signOutFirebase();
  // This browser's kept canvases go too; other browsers' are kept for that person only, and unused by anyone else.
  await forgetKeptCanvases();
  location.assign('/');
}

/** Why a canvas is not offered to this project, in the words the approve page uses. */
function misfitReason(fit: Fit | undefined, claim: 'roots' | 'none' | 'shallow' | 'unknown' | 'old' | undefined): string {
  if (fit === 'other') return 'Holds another repository';
  if (claim === 'old') return 'Update Avec on this Mac to share here';
  if (claim === 'shallow') return 'A shallow clone cannot be checked';
  if (claim === 'unknown') return 'This Mac could not read the project’s history; share again';
  return 'Commit first to share here';
}

/** How long ago, in words: "just now", "4 minutes ago". */
const ago = (at: number, now = Date.now()): string => {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  return minutes < 1 ? 'just now' : minutes === 1 ? 'a minute ago' : minutes < 60 ? `${minutes} minutes ago` : 'over an hour ago';
};

/** A page outside a canvas: one calm column. */
export function AccountPage({ title, children, foot }: { title: string; children: ReactNode; foot?: ReactNode }) {
  return (
    <main className="account">
      <div className="account-column">
        <p className="account-mark">Avec</p>
        <h1 className="account-title">{title}</h1>
        {children}
        {foot && <div className="account-foot">{foot}</div>}
      </div>
    </main>
  );
}

/**
 * Whose account this page acts as: on the pages where approving or joining as the wrong account is the costly
 * mistake, so the email Firebase checked shows beside the name, not only in the menu.
 */
function SignedInAs({ api, me }: { api: RoomApi; me: Me }) {
  const name = me.profile?.name ?? me.person.name;
  return (
    <span className="signed-in-as">
      <span>Signed in as</span>
      <AccountMenu api={api} person={{ id: me.person.id, name }} email={me.email} face={20} align="start">
        <span className="signed-in-who">
          <span className="account-menu-name">{name}</span>
          {me.email && <span className="account-menu-inline-email">{me.email}</span>}
        </span>
      </AccountMenu>
    </span>
  );
}

/** The pages the room serves outside a canvas. */
export function Account({ api, route, me: first }: { api: RoomApi; route: Exclude<Route, { page: 'canvas' }>; me: Me | null }) {
  const [me, setMe] = useState(first);
  const reload = async () => {
    const answer = await api.me();
    setMe(answer.ok ? answer.value : null);
  };
  if (route.page === 'join') return <Join api={api} me={me} code={route.code} />;
  if (route.page === 'link') return <LinkMac api={api} me={me} code={route.code} onSignedIn={() => void reload()} />;
  // Not signed in: the front page, which says what Avec is and signs you in.
  if (!me) return <Landing api={api} onSignedIn={() => void reload()} />;
  return <Home api={api} me={me} />;
}

export function NewCanvas({ api, onMade, label = 'New project' }: { api: RoomApi; onMade(c: CanvasSummary): void; label?: string }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const make = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    const answer = await api.createCanvas(name.trim());
    setBusy(false);
    if (answer.ok) onMade(answer.value);
    else setProblem(answer.reason);
  };
  return (
    <form className="account-form" onSubmit={(e) => void make(e)}>
      <label className="account-label" htmlFor="new-canvas">
        {label}
      </label>
      <div className="account-row">
        <input id="new-canvas" className="account-input" placeholder="A name, such as the app's" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        <button type="submit" className="account-button" data-quiet disabled={busy || !name.trim()}>
          {busy ? 'Making' : 'Make'}
        </button>
      </div>
      {problem && <p className="account-problem" role="alert">{problem}</p>}
    </form>
  );
}

/** An invite or a join link: sign in (the code goes along), or, signed in, accept it. */
function Join({ api, me, code }: { api: RoomApi; me: Me | null; code: string }) {
  const [problem, setProblem] = useState<string | null>(null);
  // Signed in already: try a fresh token from Firebase in this browser; without one, sign in again.
  const [needSignIn, setNeedSignIn] = useState(me === null);
  const [working, setWorking] = useState(me !== null);

  const done = (result: SignedIn) => {
    if (result.joined) location.assign(canvasPath(result.joined));
    else setProblem(result.inviteProblem ?? 'That invite did not work.');
  };

  useEffect(() => {
    if (me === null) return;
    let live = true;
    void (async () => {
      const { freshIdToken } = await import('../../auth/firebase.ts');
      const idToken = await freshIdToken();
      if (!live) return;
      if (!idToken) {
        setWorking(false);
        setNeedSignIn(true);
        return;
      }
      const answer = await api.acceptInvite(code, idToken);
      if (!live) return;
      setWorking(false);
      if (answer.ok) location.assign(canvasPath(answer.value.joined));
      else setProblem(answer.reason);
    })();
    return () => {
      live = false;
    };
  }, [api, code, me]);

  return (
    <AccountPage title="Join" foot={me ? <SignedInAs api={api} me={me} /> : undefined}>
      {problem ? (
        <>
          <p className="account-problem" role="alert">{problem}</p>
          <p className="account-quiet">
            <a href="/">Your projects</a>
          </p>
        </>
      ) : working ? (
        <p className="account-quiet" role="status">Joining</p>
      ) : needSignIn ? (
        <SignIn
          api={api}
          intro={me ? 'Sign in again to join.' : `${WHAT} Sign in to join.`}
          invite={code}
          onSignedIn={done}
        />
      ) : null}
    </AccountPage>
  );
}

/** A Mac asking to share its lanes: say plainly what agreeing means, pick a canvas, agree. */
function LinkMac({ api, me, code, onSignedIn }: { api: RoomApi; me: Me | null; code: string; onSignedIn(): void }) {
  const [host, setHost] = useState<{ name: string; createdAt?: number } | { problem: string } | null>(null);
  // The local canvas sends its project's name along: the destination is picked from it where that is clear.
  const [suggested] = useState(() => suggestedProject(location.search));
  // The project's committed file names the canvas its repository shares to.
  const [wanted] = useState(() => suggestedCanvas(location.search));
  // Where this page was opened from, read once: the one-click page is only for a link from this Mac's own canvas.
  const [cameFrom] = useState(() => document.referrer);
  // Sent by the Mac when this project goes to a canvas of its own (its repository is not the one its canvas holds).
  const [own] = useState(() => new URLSearchParams(location.search).get('new') === '1');
  // Sent by the Mac for a worktree joining its project's canvas: that canvas only, never another or a new one. The Mac
  // keeps the link only if it went there (share-link.ts `only`).
  const [laneOnly] = useState(() => new URLSearchParams(location.search).get('lane') === '1' && !!suggestedCanvas(location.search));
  // How the asking project fits each canvas, as the room says it; the room refuses a misfit whatever is picked here.
  const [fit, setFit] = useState<Record<string, Fit> | undefined>(undefined);
  const [claim, setClaim] = useState<'roots' | 'none' | 'shallow' | 'unknown' | 'old' | undefined>(undefined);
  const [replacing, setReplacing] = useState<string | null>(null);
  const first = destination(me?.canvases ?? [], suggested, wanted, undefined, own);
  const [pick, setPick] = useState<string>(first.pick);
  const [choose, setChoose] = useState(first.choose);
  const [name, setName] = useState(first.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<CanvasSummary | null>(null);

  useEffect(() => {
    if (!me) return;
    const chosen = destination(me.canvases, suggested, wanted);
    setPick(chosen.pick);
    setChoose(chosen.choose);
    setName((n) => n || chosen.name);
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(code)) {
      setHost({ problem: 'This link has no code from a Mac. Open Share in your local Avec canvas and try again.' });
      return;
    }
    void api.linkInfo(code).then((answer) => {
      setHost(answer.ok ? { name: answer.value.hostName, ...(answer.value.createdAt ? { createdAt: answer.value.createdAt } : {}) } : { problem: answer.reason });
      if (answer.ok && answer.value.fit) {
        setFit(answer.value.fit);
        setClaim(answer.value.claim);
        const fitted = destination(me.canvases, suggested, wanted, answer.value.fit, own);
        setPick(fitted.pick);
        setChoose((c) => c || fitted.choose);
      }
      // A link someone else started, an old one, or one from anywhere but this Mac's canvas: the full page, with the choice.
      if (!answer.ok || !quickApproval({ referrer: cameFrom, search: location.search, ...(answer.value.createdAt ? { createdAt: answer.value.createdAt } : {}) })) setChoose(true);
    });
  }, [api, code, me, suggested, wanted, cameFrom, own]);

  if (!me) {
    return (
      <AccountPage title="Share a Mac">
        <SignIn api={api} intro="Your Mac asks to share a project. Sign in to connect it." onSignedIn={onSignedIn} />
      </AccountPage>
    );
  }

  const agree = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    let canvas = me.canvases.find((c) => c.id === (laneOnly ? wanted : pick));
    if (!laneOnly && pick === 'new') {
      const made = await api.createCanvas(name.trim());
      if (!made.ok) {
        setBusy(false);
        setProblem(made.reason);
        return;
      }
      canvas = made.value;
    }
    if (!canvas) {
      setBusy(false);
      return;
    }
    const answer = await api.approveLink(code, canvas.id, replacing === canvas.id);
    setBusy(false);
    if (answer.ok) setDone(canvas);
    else setProblem(answer.reason);
  };

  const only = laneOnly ? me.canvases.find((c) => c.id === wanted) : undefined;
  const picked = laneOnly ? (only?.name ?? 'its project') : pick === 'new' ? name.trim() || 'the new project' : (me.canvases.find((c) => c.id === pick)?.name ?? 'the project you pick');

  if (done) {
    return (
      <AccountPage title="Your Mac is connected." foot={<SignedInAs api={api} me={me} />}>
        <p className="account-lead">The Mac now syncs your project to {done.name}. Screens fill in while you send the link.</p>
        <InviteLink api={api} canvasId={done.id} />
        <p>
          <a className="account-button" href={canvasPath(done.id)}>
            Open {done.name}
          </a>
        </p>
      </AccountPage>
    );
  }

  return (
    <AccountPage title="Link a Mac?" foot={<SignedInAs api={api} me={me} />}>
      {host === null ? (
        <p className="account-quiet" role="status">Looking up the Mac</p>
      ) : 'problem' in host ? (
        <p className="account-problem" role="alert">{host.problem}</p>
      ) : (
        <form className="account-form" onSubmit={(e) => void agree(e)}>
          {/* The name is whatever the asking Mac typed, so it is shown as its words, not as ours. */}
          <p className="account-lead">
            Only approve if you just pressed Share on your own Mac.
          </p>
          <p className="account-lead">
            A Mac that calls itself “{host.name}” asked {host.createdAt ? ago(host.createdAt) : 'in the last few minutes'}. Once approved, it acts as you on {picked}: it posts and asks agents as you. If someone else sent you this link, do not approve it.
          </p>
          <p className="account-quiet">Everyone on that project sees what the Mac sends. You can unlink it later.</p>
          {first.notOn && !laneOnly && <p className="account-quiet">This project already shares to a project you’re not on. Ask whoever shared it for an invite, or choose one of yours.</p>}
          {laneOnly ? (
            only
              ? <p className="account-label">Adds this worktree to {only.name}, as a lane of its project.</p>
              : <p className="account-problem" role="alert">This worktree joins its project’s canvas, and you are not on it. Ask whoever shares that project for an invite.</p>
          ) : !choose ? (
            pick === 'new' ? (
              <label className="account-label">
                Creates a new project named
                <input className="account-input" aria-label="Name of the new project" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
              </label>
            ) : (
              <p className="account-label">Shares to your project {picked}.</p>
            )
          ) : (
          <fieldset className="account-choices">
            <legend className="account-label">To which project</legend>
            {me.canvases.map((c) => {
              // A canvas that holds another repository is not an ordinary choice: the room would refuse it.
              const misfit = !fits(fit, c.id) && replacing !== c.id;
              return (
                <label key={c.id} className="account-choice" data-misfit={misfit || undefined}>
                  <input type="radio" name="canvas" value={c.id} checked={pick === c.id} disabled={misfit} onChange={() => setPick(c.id)} />
                  <span>{c.name}</span>
                  {misfit ? <span className="account-quiet">{misfitReason(fit?.[c.id], claim)}</span> : c.role !== 'owner' && <span className="account-quiet">Not yours</span>}
                  {misfit && fit?.[c.id] === 'other' && claim === 'roots' && c.role === 'owner' && (
                    <button type="button" className="link" onClick={() => { setReplacing(c.id); setPick(c.id); }}>Replace…</button>
                  )}
                </label>
              );
            })}
            <label className="account-choice">
              <input type="radio" name="canvas" value="new" checked={pick === 'new'} onChange={() => setPick('new')} />
              <span>A new project</span>
            </label>
            {pick === 'new' && (
              <input className="account-input" aria-label="Name of the new project" placeholder="A name, such as the app's" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
            )}
          </fieldset>
          )}
          {replacing && pick === replacing && (
            <div className="account-warning" role="alert">
              <p><strong>{me.canvases.find((c) => c.id === replacing)?.name} holds another repository.</strong> If it holds this one instead, every Mac sharing that other repository to it is refused from its next share, and has to share to a canvas of its own. What they already sent stays, and nothing is deleted.</p>
              <p>Only do this if this project really replaced that one, for example after its history was rewritten.</p>
              <button type="button" className="link" onClick={() => { setReplacing(null); setPick('new'); }}>Keep it as it is</button>
            </div>
          )}
          <div className="account-row">
            <button type="submit" className="account-button" disabled={busy || (laneOnly ? !only : pick === 'new' && !name.trim())}>
              {busy ? 'Approving' : replacing && pick === replacing ? 'Replace its repository and approve' : 'Approve this Mac'}
            </button>
          </div>
          {problem && <p className="account-problem" role="alert">{problem}</p>}
        </form>
      )}
    </AccountPage>
  );
}

/** The project's join link, copied in one click: anyone signed in who opens it can comment. */
function InviteLink({ api, canvasId }: { api: RoomApi; canvasId: string }) {
  const [said, setSaid] = useState<string | null>(null);
  const copy = async () => {
    const roster = await api.members(canvasId);
    const link = roster.ok ? roster.value.joinLink : undefined;
    if (!link) { setSaid('No link yet. Open the project and use People to invite someone.'); return; }
    try { await navigator.clipboard.writeText(link); setSaid('Link copied. Anyone you send it to can comment.'); }
    catch { setSaid(link); }
  };
  return (
    <p className="account-row">
      <button type="button" className="account-button" onClick={() => void copy()}>Copy invite link</button>
      {said && <span className="account-quiet" role="status">{said}</span>}
    </p>
  );
}

/**
 * A shared canvas that would not open: not signed in (sign in, then the page opens again), signed in but not on
 * it, or the room not answering. Never a blank page.
 */
export function RoomGate({ api, canvasId }: { api: RoomApi; canvasId: string }) {
  const [state, setState] = useState<'asking' | 'out' | 'not-member' | 'down'>('asking');
  useEffect(() => {
    void api.me().then((answer) => setState(answer.ok ? answer.value.canvases.some(c => c.id === canvasId) ? 'down' : 'not-member' : answer.status === 401 ? 'out' : 'down'));
  }, [api, canvasId]);
  if (state === 'asking') return null;
  if (state === 'out') {
    return (
      <AccountPage title="Sign in">
        <SignIn api={api} intro={WHAT} onSignedIn={() => location.reload()} />
      </AccountPage>
    );
  }
  if (state === 'not-member') {
    return (
      <AccountPage title="You are not on this canvas">
        <p className="account-lead">Ask someone on it for an invite.</p>
        <p className="account-quiet">
          <a href="/">Your projects</a>
        </p>
      </AccountPage>
    );
  }
  // The canvas already shows the connection failure and retry action.
  return null;
}
