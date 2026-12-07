// avec.dev for someone not signed in: what Avec is and why you would want it, a prompt that sets it up from inside
// Claude Code, a real canvas to look around in, one change from comment to new version, and a way to sign in.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RoomApi } from '../../auth/api.ts';
import { releaseNotes, VERSION } from '../../release.ts';
import { isEmailSignInLink } from '../../route.ts';
import { CheckIcon, CloseIcon } from '../icons.tsx';
import { Logo } from '../Logo.tsx';
import { SignIn } from './SignIn.tsx';

const GITHUB = 'https://github.com/ocho-git/avec';
const X = 'https://x.com/jipvandervelde';

/** The one-line install, the same as docs/SETUP.md. */
export const INSTALL = 'curl -fsSL https://github.com/ocho-git/avec/releases/latest/download/install.sh | sh';

/** Pasted into Claude Code in the app's folder: the same steps as docs/SETUP.md, in the same order. */
export const PROMPT = `Set up Avec for this app.

1. Install Avec: run \`${INSTALL}\`. It downloads the newest version, checks the download, adds avec to the PATH in ~/.zshrc, starts it at login and installs the Claude plugin. It says each of these as it does it.
2. Tell me to type /avec in this chat. It adds this project and opens its canvas.
3. Make this app canvas-ready by following the canvas-ready skill that came with the Avec plugin.
4. Tell me to click Share in the project's canvas when I want others to see it.`;

/** One real change on the demo canvas: zwaailicht's AMBER alert, before and after Claude. */
/** The demo opens on a real thread: Jip and Claude going back and forth over one screen, five versions long. */
const DEMO = '/demo#thread=th_ZbAFpih5sunWOj74';
/** On a narrower page the frame is too small for a thread beside the screens: it opens on all of them instead. */
const DEMO_WIDE = '(min-width: 1100px)';
const BEFORE = '/demo/images/c1e5d19040456b8fa9717e28a9189637';
const AFTER = '/demo/images/9d85b9bdc56db20a10560bbe61d8217d';

export function Landing({ api, onSignedIn }: { api: RoomApi; onSignedIn(): void }) {
  // Back from a sign-in link sent by email: the sheet opens by itself, so the sign-in can finish.
  const [signingIn, setSigningIn] = useState(() => isEmailSignInLink(location.search));
  return (
    <main className="home landing">
      <header className="home-bar">
        <a href="/" className="home-logo" aria-label="Avec">
          <Logo />
        </a>
        <nav className="landing-links" aria-label="Elsewhere">
          <a href={GITHUB} className="landing-icon" aria-label="Avec on GitHub" title="GitHub">
            <GitHubIcon />
          </a>
          <a href={X} className="landing-icon" aria-label="Jip on X" title="@jipvandervelde on X">
            <XIcon />
          </a>
          <button type="button" className="landing-signin-link" onClick={() => setSigningIn(true)}>
            Sign in
          </button>
        </nav>
      </header>

      <div className="landing-column">
        <section className="landing-hero">
          <div className="landing-pitch">
            <h1 className="landing-title">A canvas for you and your agents.</h1>
            <p className="landing-lead">
              Every branch of your app runs on one canvas, each with its own coding agent. Friends comment on real screens and tag @claude; the
              change happens on your Mac, and you decide what it may run.
            </p>
            <Prompt />
          </div>

        </section>

        <Demo />

        <section className="landing-change" aria-labelledby="change-title">
          <h2 id="change-title" className="landing-h2">
            One change, start to finish
          </h2>
          <p className="landing-sub">From the same canvas. Jip asked on the screen itself; Claude changed the code on his Mac and took the screen again.</p>
          <div className="landing-steps">
            <Shot src={BEFORE} label="Before" />
            <div className="landing-thread">
              <Bubble who="Jip" text="Make the background full color with the text white @claude" />
              <Bubble who="Claude" agent text="Changed background to full orange and all text to white (title bold, description at 85% opacity)." />
              <p className="landing-thread-note">The reply is one line, with the before and after attached.</p>
            </div>
            <Shot src={AFTER} label="After" />
          </div>
        </section>

        <footer className="landing-foot">
          <span>Made by Jip van der Velde, for a few friends.</span>
          <span className="landing-foot-links">
            <a href={GITHUB}>GitHub</a>
            <a href={X}>@jipvandervelde</a>
          </span>
        </footer>
      </div>
      {signingIn && (
        <Sheet title="Sign in" onClose={() => setSigningIn(false)}>
          <SignIn api={api} dev={false} intro="To your projects, or the one you were invited to." onSignedIn={() => onSignedIn()} />
        </Sheet>
      )}
    </main>
  );
}

/** A sheet over the page, on the browser's own modal dialog: focus stays inside, Escape and a click outside close it. */
function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="landing-sheet"
      aria-labelledby="sheet-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <div className="landing-sheet-head">
        <h2 id="sheet-title" className="landing-sheet-title">
          {title}
        </h2>
        <button type="button" className="landing-sheet-close" aria-label="Close" onClick={() => ref.current?.close()}>
          <CloseIcon />
        </button>
      </div>
      {children}
    </dialog>
  );
}

/**
 * One button: it copies the setup prompt, then opens the Claude app on a new Claude Code session with the same prompt
 * filled in (`claude://code/new?q=`, which the app handles). Where the app is not installed nothing opens, and the
 * copy is what is left to paste.
 */
function Prompt() {
  const [copied, setCopied] = useState(false);
  const go = async () => {
    try {
      await navigator.clipboard.writeText(PROMPT);
      setCopied(true);
      setTimeout(() => setCopied(false), 2400);
    } catch {
      // Not allowed here: the app still opens with the prompt in it.
    }
    location.assign(`claude://code/new?q=${encodeURIComponent(PROMPT)}`);
  };
  return (
    <div className="landing-prompt">
      <button type="button" className="landing-start" onClick={() => void go()}>
        {copied ? <CheckIcon /> : null}
        {copied ? 'Prompt copied' : 'Open Claude to paste prompt'}
      </button>
      <a className="landing-version" href={releaseNotes(VERSION)} title="What is new in this version">
        Version {VERSION}
      </a>
    </div>
  );
}

/**
 * Avec inside the Claude app, drawn to its proportions: the conversation on the left, the canvas in a browser tab on
 * the right. The conversation is Jip's own (a real thread on the canvas, and Claude's real reply); the canvas is live.
 * It takes the pointer only once asked, so the page still scrolls past it; on a phone it opens on its own page.
 */
function Demo() {
  const [live, setLive] = useState(false);
  const [src] = useState(() => (matchMedia(DEMO_WIDE).matches ? DEMO : '/demo'));
  const open = () => {
    if (matchMedia('(max-width: 900px), (pointer: coarse)').matches) location.assign(DEMO);
    else setLive(true);
  };
  return (
    <section className="landing-demo" aria-label="Avec inside Claude">
      <div className="landing-app">
        <div className="lw">
          <div className="lw-left">
            <div className="lw-bar" aria-hidden="true">
              <span className="lw-lights">
                <i data-c="red" />
                <i data-c="yellow" />
                <i data-c="green" />
              </span>
              <span className="lw-ico">
                <Ico d={SIDEBAR} />
                <Ico d={BACK} />
                <Ico d={FORWARD} dim />
              </span>
              <span className="lw-title">Set up Avec for zwaailicht</span>
              <Ico d={CHEVRON} small />
              <span className="lw-grow" />
              <span className="lw-ico">
                <Ico d={SHARE} />
                <Ico d={LIST} />
              </span>
            </div>
            <div className="lw-chat">
              <p className="lw-you">Set up Avec for this app.</p>
              <p className="lw-claude">Avec is running, and your canvas is open in the browser tab.</p>
              <p className="lw-tool">
                Ran 2 commands <Ico d={CHEVRON_RIGHT} small />
              </p>
              <p className="lw-you">
                <span className="lw-who">Jip, on Incident</span>
                this feels cramped @claude
              </p>
              <p className="lw-tool">
                Edited IncidentDetail.swift <Ico d={CHEVRON_RIGHT} small />
              </p>
              <p className="lw-claude">Increased vertical padding from m to l so the strip has more breathing room.</p>
            </div>
            <div className="lw-compose" aria-hidden="true">
              <Ico d={PLUS} />
              <span className="lw-placeholder">Reply</span>
              <Ico d={MIC} />
            </div>
            <div className="lw-model" aria-hidden="true">
              <span>
                Opus 5.5 <span className="lw-faint">Medium</span>
              </span>
              <span>Auto</span>
              <i className="lw-ring" />
            </div>
          </div>
          <div className="lw-right">
            <div className="lw-tabs" aria-hidden="true">
              <span className="lw-tab">
                <Ico d={GLOBE} />
                Avec
              </span>
              <Ico d={PLUS} />
              <span className="lw-grow" />
              <span className="lw-ico">
                <Ico d={SCREEN} />
                <Ico d={EXPAND} />
                <Ico d={PANEL_RIGHT} />
              </span>
            </div>
            <div className="lw-toolbar" aria-hidden="true">
              <span className="lw-ico">
                <Ico d={BACK} />
                <Ico d={FORWARD} dim />
                <Ico d={RELOAD} />
              </span>
              <span className="lw-url">avec.dev</span>
              <span className="lw-ico">
                <Ico d={POINTER} />
                <Ico d={PANEL_TOP} />
                <Ico d={DOTS} heavy />
              </span>
            </div>
            <div className="landing-window" data-live={live || undefined}>
              <iframe src={src} title="A real canvas: zwaailicht" loading="lazy" tabIndex={live ? 0 : -1} />
              {!live && (
                <button type="button" className="landing-window-cover" onClick={open}>
                  <span className="landing-window-cta">Look around</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** A line icon, 24 units, drawn thin like the app's own. */
function Ico({ d, dim, small, heavy }: { d: string; dim?: boolean; small?: boolean; heavy?: boolean }) {
  return (
    <svg className="lw-i" data-dim={dim || undefined} data-small={small || undefined} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={heavy ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

const SIDEBAR = 'M6 4h12a3 3 0 013 3v10a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3z M9.5 4v16';
const BACK = 'M15 5l-7 7 7 7';
const FORWARD = 'M9 5l7 7-7 7';
const CHEVRON = 'M7 10l5 5 5-5';
const CHEVRON_RIGHT = 'M10 7l5 5-5 5';
const SHARE = 'M12 15V3 M8 7l4-4 4 4 M5 11v7a3 3 0 003 3h8a3 3 0 003-3v-7';
const LIST = 'M9 6h11 M9 12h11 M9 18h11 M4 6h.01 M4 12h.01 M4 18h.01';
const GLOBE = 'M12 3a9 9 0 100 18 9 9 0 000-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18';
const PLUS = 'M12 5v14 M5 12h14';
const RELOAD = 'M20 12a8 8 0 11-2.6-5.9 M20 4v5h-5';
const SCREEN = 'M4 6a2 2 0 012-2h12a2 2 0 012 2v9a2 2 0 01-2 2H6a2 2 0 01-2-2z M9 21h6';
const EXPAND = 'M14 4h6v6 M10 20H4v-6 M20 4l-7 7 M4 20l7-7';
const PANEL_RIGHT = 'M6 4h12a3 3 0 013 3v10a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3z M15 4v16';
const POINTER = 'M5 4.8l14 6.5-6 2-2.2 6z';
const PANEL_TOP = 'M6 4h12a3 3 0 013 3v10a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3z M3 10h18';
const DOTS = 'M5 12h.01 M12 12h.01 M19 12h.01';
const MIC = 'M12 15a3 3 0 003-3V6a3 3 0 00-6 0v6a3 3 0 003 3z M6 11a6 6 0 0012 0 M12 17v4';

function Shot({ src, label }: { src: string; label: string }) {
  return (
    <figure className="landing-shot">
      <div className="landing-phone">
        <img src={src} alt={`zwaailicht, ${label.toLowerCase()}`} loading="lazy" decoding="async" draggable={false} />
      </div>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function Bubble({ who, text, agent }: { who: string; text: string; agent?: boolean }) {
  return (
    <div className="landing-bubble" data-agent={agent || undefined}>
      <span className="landing-bubble-who">{who}</span>
      <span className="landing-bubble-text">{text}</span>
    </div>
  );
}

const GitHubIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 1.95068C17.525 1.95068 22 6.42568 22 11.9507C21.9995 14.0459 21.3419 16.0883 20.1198 17.7902C18.8977 19.4922 17.1727 20.768 15.1875 21.4382C14.6875 21.5382 14.5 21.2257 14.5 20.9632C14.5 20.6257 14.5125 19.5507 14.5125 18.2132C14.5125 17.2757 14.2 16.6757 13.8375 16.3632C16.0625 16.1132 18.4 15.2632 18.4 11.4257C18.4 10.3257 18.0125 9.43818 17.375 8.73818C17.475 8.48818 17.825 7.46318 17.275 6.08818C17.275 6.08818 16.4375 5.81318 14.525 7.11318C13.725 6.88818 12.875 6.77568 12.025 6.77568C11.175 6.77568 10.325 6.88818 9.525 7.11318C7.6125 5.82568 6.775 6.08818 6.775 6.08818C6.225 7.46318 6.575 8.48818 6.675 8.73818C6.0375 9.43818 5.65 10.3382 5.65 11.4257C5.65 15.2507 7.975 16.1132 10.2 16.3632C9.9125 16.6132 9.65 17.0507 9.5625 17.7007C8.9875 17.9632 7.55 18.3882 6.65 16.8757C6.4625 16.5757 5.9 15.8382 5.1125 15.8507C4.275 15.8632 4.775 16.3257 5.125 16.5132C5.55 16.7507 6.0375 17.6382 6.15 17.9257C6.35 18.4882 7 19.5632 9.5125 19.1007C9.5125 19.9382 9.525 20.7257 9.525 20.9632C9.525 21.2257 9.3375 21.5257 8.8375 21.4382C6.8458 20.7752 5.11342 19.502 3.88611 17.799C2.65881 16.096 1.9989 14.0498 2 11.9507C2 6.42568 6.475 1.95068 12 1.95068Z" />
  </svg>
);

const XIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M17.5652 3.25H20.5319L14.0505 10.6628L21.6753 20.75H15.7052L11.0291 14.6322L5.67867 20.75H2.71017L9.64264 12.8212L2.32812 3.25H8.44986L12.6766 8.84192L17.5652 3.25ZM16.524 18.9731H18.1679L7.55662 4.93359H5.79256L16.524 18.9731Z" />
  </svg>
);
