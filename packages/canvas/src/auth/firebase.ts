// Firebase, auth only, loaded the first time sign-in is needed, so a canvas does not carry it. Each function
// answers with a fresh ID token to post to /api/session, or a reason in plain words.
import { firebaseConfig, firebaseReady } from './config.ts';

type AuthModule = typeof import('firebase/auth');
let loading: Promise<{ auth: import('firebase/auth').Auth; m: AuthModule }> | null = null;

function load() {
  loading ??= (async () => {
    const [{ initializeApp }, m] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
    const auth = m.getAuth(initializeApp(firebaseConfig));
    auth.useDeviceLanguage();
    return { auth, m };
  })();
  return loading;
}

export type TokenResult = { ok: true; idToken: string; email: string | null } | { ok: false; reason: string };

const NOT_SET_UP: TokenResult = { ok: false, reason: 'Sign-in is not set up yet.' };
const EMAIL_KEY = 'avec.signInEmail';

function reasonOf(error: unknown): string {
  const code = (error as { code?: string })?.code ?? '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'Sign-in was closed before it finished.';
  if (code === 'auth/popup-blocked') return 'The browser blocked the sign-in window. Allow pop-ups for this page and try again.';
  if (code === 'auth/invalid-email') return 'That is not an email address.';
  if (code === 'auth/invalid-action-code' || code === 'auth/expired-action-code') return 'That sign-in link has been used or has run out. Ask for a new one.';
  if (code === 'auth/network-request-failed') return 'No connection. Try again.';
  if (code === 'auth/operation-not-allowed') return 'Sign-in by email link is not switched on yet. Use Google for now.';
  if (code === 'auth/unauthorized-domain') return `Sign-in is not allowed on ${location.hostname} yet.`;
  return 'Sign-in did not work. Try again.';
}

export async function signInWithGoogle(): Promise<TokenResult> {
  if (!firebaseReady) return NOT_SET_UP;
  try {
    const { auth, m } = await load();
    const { user } = await m.signInWithPopup(auth, new m.GoogleAuthProvider());
    return { ok: true, idToken: await user.getIdToken(), email: user.email };
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

/** Sends a sign-in link to an address. The link comes back to `returnTo` on this site. */
export async function sendEmailLink(email: string, returnTo: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!firebaseReady) return NOT_SET_UP as { ok: false; reason: string };
  try {
    const { auth, m } = await load();
    await m.sendSignInLinkToEmail(auth, email, { url: returnTo, handleCodeInApp: true });
    try {
      localStorage.setItem(EMAIL_KEY, email);
    } catch {
      // Without storage the address is asked for again when the link is opened.
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

/** The address a sign-in link was sent to from this browser, if it remembers. */
export function rememberedEmail(): string | null {
  try {
    return localStorage.getItem(EMAIL_KEY);
  } catch {
    return null;
  }
}

/** Finishes a sign-in link opened on this page, with the address it was sent to. */
export async function finishEmailLink(email: string, href: string): Promise<TokenResult> {
  if (!firebaseReady) return NOT_SET_UP;
  try {
    const { auth, m } = await load();
    if (!m.isSignInWithEmailLink(auth, href)) return { ok: false, reason: 'That is not a sign-in link.' };
    const { user } = await m.signInWithEmailLink(auth, email, href);
    try {
      localStorage.removeItem(EMAIL_KEY);
    } catch {
      // Nothing kept.
    }
    return { ok: true, idToken: await user.getIdToken(), email: user.email };
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

/** A fresh ID token for whoever is signed in to Firebase in this browser, or null when nobody is. */
export async function freshIdToken(): Promise<string | null> {
  if (!firebaseReady) return null;
  try {
    const { auth } = await load();
    await auth.authStateReady();
    return (await auth.currentUser?.getIdToken(true)) ?? null;
  } catch {
    return null;
  }
}

/** Signs out of Firebase too, so a sign-in kept in this browser does not come back. */
export async function signOutFirebase(): Promise<void> {
  if (!firebaseReady) return;
  try {
    const { auth, m } = await load();
    await m.signOut(auth);
  } catch {
    // Signed out of ours regardless.
  }
}
