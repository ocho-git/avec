// A person signed in before Avec kept checked emails has a session but no checked email, and a Mac cannot tell who
// its owner is without one. Their page sends a fresh Firebase token of the same account, once per page load, with no
// UI: the room reads the email from the token itself (POST /api/me/email). When this browser no longer holds that
// Firebase sign-in, the page asks them to sign in again.
import type { Answer, Me } from './api.ts';

export type EmailCheck = 'known' | 'sent' | 'sign-in' | 'failed';

export interface EmailCheckDeps {
  /** A fresh ID token for whoever is signed in to Firebase here, or null. */
  token(): Promise<string | null>;
  send(idToken: string): Promise<Answer<{ emailChecked: boolean }>>;
}

let once: Promise<EmailCheck> | undefined;
/** Where the answer is kept for this browser session: an email Firebase never checked, or a room before migration 0008, would otherwise refresh a token and post on every page. */
export const ASKED_KEY = 'avec-email-check';
const ANSWERS: readonly EmailCheck[] = ['known', 'sent', 'sign-in', 'failed'];

/** Once per browser session at most: later calls, and later pages, get the first one's answer. */
export function checkEmail(me: Pick<Me, 'emailChecked'>, deps: EmailCheckDeps, session: Pick<Storage, 'getItem' | 'setItem'> | undefined = sessionOrNone()): Promise<EmailCheck> {
  return (once ??= (async () => {
    if (me.emailChecked !== false) return 'known';
    const kept = session?.getItem(ASKED_KEY) as EmailCheck | null | undefined;
    if (kept && ANSWERS.includes(kept)) return kept;
    const answer = await run(me, deps);
    try { session?.setItem(ASKED_KEY, answer); } catch { /* Asked again next page. */ }
    return answer;
  })());
}

function sessionOrNone(): Storage | undefined {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage; } catch { return undefined; }
}

/** For tests: forget this page's answer. */
export function forgetEmailCheck(): void { once = undefined; }

/** The check itself, for tests: `checkEmail` keeps it to once per page. */
export async function run(me: Pick<Me, 'emailChecked'>, deps: EmailCheckDeps): Promise<EmailCheck> {
  // An older room says nothing: nothing to do.
  if (me.emailChecked !== false) return 'known';
  const idToken = await deps.token();
  if (!idToken) return 'sign-in';
  const answer = await deps.send(idToken);
  if (answer.ok) return answer.value.emailChecked ? 'sent' : 'failed';
  // The token was not this person's, or was refused: signing in again sets it right.
  return answer.status === 401 || answer.status === 403 ? 'sign-in' : 'failed';
}
