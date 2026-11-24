import { useEffect, useRef, useState, type FormEvent } from 'react';
import { firebaseReady } from '../../auth/config.ts';
import type { RoomApi } from '../../auth/api.ts';
import { AtIcon, PaperPlaneIcon } from '../icons.tsx';
import { isEmailSignInLink, isLocalHost, withoutSignInParams } from '../../route.ts';

/** What signing in came to: the Worker's answer to the session, for the page to carry on from. */
export interface SignedIn {
  joined?: string | undefined;
  inviteProblem?: string | undefined;
}

interface SignInProps {
  api: RoomApi;
  /** One line under the title: why signing in is asked for here. */
  intro: string;
  /** An invite to use in the same step. */
  invite?: string | undefined;
  /** Whether to offer the development sign-in on this Mac (default yes; the front page leaves it out). */
  dev?: boolean;
  onSignedIn(result: SignedIn): void;
}

/**
 * The first thing a friend sees: what this is, and two ways in (Google, or a link by email; no passwords). On
 * this machine only, a development sign-in as well. Firebase is loaded only when one of the two is used.
 */
export function SignIn({ api, intro, invite, dev = true, onSignedIn }: SignInProps) {
  const [busy, setBusy] = useState<'google' | 'email' | 'link' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  // A sign-in link opened in a browser that does not remember the address it went to: ask for it.
  const [confirm, setConfirm] = useState(false);
  const [devName, setDevName] = useState('');
  const started = useRef(false);

  const finish = async (idToken: string) => {
    const answer = await api.session(idToken, invite);
    if (!answer.ok) {
      setBusy(null);
      setProblem(answer.reason);
      return;
    }
    history.replaceState(history.state, '', withoutSignInParams(location));
    onSignedIn({ joined: answer.value.joined, inviteProblem: answer.value.inviteProblem });
  };

  const finishLink = async (address: string) => {
    setBusy('link');
    setProblem(null);
    const { finishEmailLink } = await import('../../auth/firebase.ts');
    const result = await finishEmailLink(address, location.href);
    if (!result.ok) {
      setBusy(null);
      setProblem(result.reason);
      return;
    }
    await finish(result.idToken);
  };

  // Back from a sign-in link sent by email.
  useEffect(() => {
    if (started.current || !isEmailSignInLink(location.search)) return;
    started.current = true;
    void (async () => {
      const { rememberedEmail } = await import('../../auth/firebase.ts');
      const address = rememberedEmail();
      if (address) await finishLink(address);
      else setConfirm(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const google = async () => {
    setBusy('google');
    setProblem(null);
    const { signInWithGoogle } = await import('../../auth/firebase.ts');
    const result = await signInWithGoogle();
    if (!result.ok) {
      setBusy(null);
      setProblem(result.reason);
      return;
    }
    await finish(result.idToken);
  };

  const sendLink = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!address) return;
    if (confirm) {
      await finishLink(address);
      return;
    }
    setBusy('email');
    setProblem(null);
    const { sendEmailLink } = await import('../../auth/firebase.ts');
    const result = await sendEmailLink(address, `${location.origin}${withoutSignInParams(location)}`);
    setBusy(null);
    if (result.ok) setSentTo(address);
    else setProblem(result.reason);
  };

  const devSignIn = (e: FormEvent) => {
    e.preventDefault();
    // With an invite, the development sign-in uses it on the way in: then on to your canvases, not back to it.
    const to = invite ? '/' : withoutSignInParams(location);
    const params = new URLSearchParams({ name: devName.trim() || 'Someone', to });
    if (invite) params.set('invite', invite);
    location.assign(`/dev/login?${params}`);
  };

  const local = dev && isLocalHost(location.hostname);
  const ready = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());

  return (
    <div className="signin">
      <p className="account-lead">{intro}</p>

      {sentTo ? (
        <div className="account-note" role="status">
          <p>Check your email. The link we sent to <strong>{sentTo}</strong> signs you in here.</p>
          <button type="button" className="link" onClick={() => setSentTo(null)}>
            Use another way
          </button>
        </div>
      ) : (
        <>
          {!confirm && (
            <button type="button" className="account-button" onClick={() => void google()} disabled={!firebaseReady || busy !== null}>
              <GoogleMark />
              {busy === 'google' ? 'Signing in' : 'Continue with Google'}
            </button>
          )}
          <form className="account-form" onSubmit={(e) => void sendLink(e)}>
            <label className="account-label" htmlFor="signin-email">
              {confirm ? 'To finish, the address the link was sent to' : 'Or a sign-in link by email'}
            </label>
            <div className="invite-group signin-email">
              <div className="invite-row">
                <span className="invite-lead">
                  <AtIcon />
                </span>
                <input
                  id="signin-email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={!firebaseReady || busy !== null}
                  required
                />
                <button
                  type="submit"
                  className="invite-send"
                  data-ready={(ready && firebaseReady && busy === null) || undefined}
                  disabled={!firebaseReady || busy !== null || !email.trim()}
                  aria-label={confirm ? 'Sign in' : busy === 'email' ? 'Sending' : 'Email me a link'}
                  title={confirm ? 'Sign in' : 'Email me a link'}
                >
                  <PaperPlaneIcon />
                </button>
              </div>
            </div>
          </form>
          {busy === 'link' && !confirm && <p className="account-quiet" role="status">Signing in</p>}
        </>
      )}

      {!firebaseReady && <p className="account-quiet">Sign-in by Google or email is not set up yet.</p>}
      {problem && (
        <p className="account-problem" role="alert">
          {problem}
        </p>
      )}

      {local && (
        <form className="account-form account-dev" onSubmit={devSignIn}>
          <label className="account-label" htmlFor="signin-dev">
            Development sign-in, on this Mac only
          </label>
          <div className="account-row">
            <input id="signin-dev" className="account-input" placeholder="A name" value={devName} onChange={(e) => setDevName(e.target.value)} autoComplete="off" />
            <button type="submit" className="account-button" data-quiet>
              Sign in
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Google's mark, in its colours, as its own guidelines ask for the button. */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}
