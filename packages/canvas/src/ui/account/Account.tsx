import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { CanvasSummary, Me, RoomApi } from '../../auth/api.ts';
import type { Route } from '../../route.ts';
import { SignIn, type SignedIn } from './SignIn.tsx';

/** What a friend reads first, on the sign-in screen. */
const WHAT = 'Avec shows every branch of an app as it runs, with its agent and the people working on it.';

const canvasPath = (id: string) => `/c/${encodeURIComponent(id)}`;

/** Signs out of ours and of Firebase, then back to the start. */
export async function signOut(api: RoomApi): Promise<void> {
  await api.signOut();
  const { signOutFirebase } = await import('../../auth/firebase.ts');
  await signOutFirebase();
  location.assign('/');
}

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

function SignedInAs({ api, me }: { api: RoomApi; me: Me }) {
  return (
    <>
      <span>Signed in as {me.person.name}</span>
      <button type="button" className="link" onClick={() => void signOut(api)}>
        Sign out
      </button>
    </>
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
  if (!me) {
    return (
      <AccountPage title="Sign in">
        <SignIn api={api} intro={WHAT} onSignedIn={() => void reload()} />
      </AccountPage>
    );
  }
  return <Home api={api} me={me} list={route.list} />;
}

/** Your canvases, and a new one. With only one, it opens straight away. */
function Home({ api, me, list }: { api: RoomApi; me: Me; list: boolean }) {
  const only = me.canvases.length === 1 && !list ? me.canvases[0] : undefined;
  useEffect(() => {
    if (only) location.replace(canvasPath(only.id));
  }, [only]);
  if (only) return <AccountPage title={only.name}>{<p className="account-quiet">Opening</p>}</AccountPage>;
  return (
    <AccountPage title="Your canvases" foot={<SignedInAs api={api} me={me} />}>
      {me.canvases.length > 0 ? (
        <ul className="account-list">
          {me.canvases.map((c) => (
            <li key={c.id}>
              <a href={canvasPath(c.id)}>
                <span>{c.name}</span>
                {c.role === 'owner' && <span className="account-quiet">Yours</span>}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="account-lead">No canvases yet. Make one, then share a Mac to it with avec share.</p>
      )}
      <NewCanvas api={api} onMade={(c) => location.assign(canvasPath(c.id))} />
    </AccountPage>
  );
}

function NewCanvas({ api, onMade, label = 'New canvas' }: { api: RoomApi; onMade(c: CanvasSummary): void; label?: string }) {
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

/** An invite: sign in with the address it was sent to (the code goes along), or, signed in, accept it. */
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
    <AccountPage title="An invite" foot={me ? <SignedInAs api={api} me={me} /> : undefined}>
      {problem ? (
        <>
          <p className="account-problem" role="alert">{problem}</p>
          <p className="account-quiet">
            <a href="/">Your canvases</a>
          </p>
        </>
      ) : working ? (
        <p className="account-quiet" role="status">Joining</p>
      ) : needSignIn ? (
        <SignIn
          api={api}
          intro={me ? 'Sign in again with the address the invite was sent to.' : `${WHAT} Sign in with the address the invite was sent to.`}
          invite={code}
          onSignedIn={done}
        />
      ) : null}
    </AccountPage>
  );
}

/** A Mac asking to share its lanes: say plainly what agreeing means, pick a canvas, agree. */
function LinkMac({ api, me, code, onSignedIn }: { api: RoomApi; me: Me | null; code: string; onSignedIn(): void }) {
  const [host, setHost] = useState<{ name: string } | { problem: string } | null>(null);
  const [pick, setPick] = useState<string>(me?.canvases.find((c) => c.role === 'owner')?.id ?? me?.canvases[0]?.id ?? 'new');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<CanvasSummary | null>(null);

  useEffect(() => {
    if (!me) return;
    setPick((p) => (p === 'new' ? (me.canvases.find((c) => c.role === 'owner')?.id ?? me.canvases[0]?.id ?? 'new') : p));
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(code)) {
      setHost({ problem: 'This link has no code from a Mac. Run avec share on the Mac again.' });
      return;
    }
    void api.linkInfo(code).then((answer) => setHost(answer.ok ? { name: answer.value.hostName } : { problem: answer.reason }));
  }, [api, code, me]);

  if (!me) {
    return (
      <AccountPage title="Share a Mac">
        <SignIn api={api} intro="A Mac asks to share its lanes. Sign in to say yes." onSignedIn={onSignedIn} />
      </AccountPage>
    );
  }

  const agree = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    let canvas = me.canvases.find((c) => c.id === pick);
    if (pick === 'new') {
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
    const answer = await api.approveLink(code, canvas.id);
    setBusy(false);
    if (answer.ok) setDone(canvas);
    else setProblem(answer.reason);
  };

  if (done) {
    return (
      <AccountPage title="Done. Go back to the terminal." foot={<SignedInAs api={api} me={me} />}>
        <p className="account-lead">The Mac now sends its lanes and stills to {done.name}.</p>
        <p>
          <a className="account-button" href={canvasPath(done.id)}>
            Open {done.name}
          </a>
        </p>
      </AccountPage>
    );
  }

  return (
    <AccountPage title={host && 'name' in host ? `Share from ${host.name}?` : 'Share a Mac'} foot={<SignedInAs api={api} me={me} />}>
      {host === null ? (
        <p className="account-quiet" role="status">Looking up the Mac</p>
      ) : 'problem' in host ? (
        <p className="account-problem" role="alert">{host.problem}</p>
      ) : (
        <form className="account-form" onSubmit={(e) => void agree(e)}>
          <p className="account-lead">
            Agreeing lets this Mac send its lanes and their stills to the canvas you pick. Everyone on that canvas sees them, and can comment and ask its agents. You can unlink the Mac later.
          </p>
          <fieldset className="account-choices">
            <legend className="account-label">To which canvas</legend>
            {me.canvases.map((c) => (
              <label key={c.id} className="account-choice">
                <input type="radio" name="canvas" value={c.id} checked={pick === c.id} onChange={() => setPick(c.id)} />
                <span>{c.name}</span>
                {c.role !== 'owner' && <span className="account-quiet">Not yours</span>}
              </label>
            ))}
            <label className="account-choice">
              <input type="radio" name="canvas" value="new" checked={pick === 'new'} onChange={() => setPick('new')} />
              <span>A new canvas</span>
            </label>
            {pick === 'new' && (
              <input className="account-input" aria-label="Name of the new canvas" placeholder="A name, such as the app's" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
            )}
          </fieldset>
          <div className="account-row">
            <button type="submit" className="account-button" disabled={busy || (pick === 'new' && !name.trim())}>
              {busy ? 'Sharing' : 'Share this Mac'}
            </button>
          </div>
          {problem && <p className="account-problem" role="alert">{problem}</p>}
        </form>
      )}
    </AccountPage>
  );
}

/**
 * A shared canvas that would not open: not signed in (sign in, then the page opens again), signed in but not on
 * it, or the room not answering. Never a blank page.
 */
export function RoomGate({ api }: { api: RoomApi }) {
  const [state, setState] = useState<'asking' | 'out' | 'not-member' | 'down'>('asking');
  useEffect(() => {
    void api.me().then((answer) => setState(answer.ok ? 'not-member' : answer.status === 401 ? 'out' : 'down'));
  }, [api]);
  if (state === 'asking') return <div className="account" aria-busy="true" />;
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
          <a href="/?list">Your canvases</a>
        </p>
      </AccountPage>
    );
  }
  return (
    <AccountPage title="This canvas did not answer">
      <p className="account-lead">Try again in a moment.</p>
      <p>
        <button type="button" className="account-button" data-quiet onClick={() => location.reload()}>
          Try again
        </button>
      </p>
    </AccountPage>
  );
}
