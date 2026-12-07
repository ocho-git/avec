// avec.dev for someone not signed in: what Avec is and why you would want it, a prompt that sets it up from inside
// Claude Code, a sample canvas to look around in, one change from comment to new version, and a way to sign in.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { RoomApi } from '../../auth/api.ts';
import { releaseNotes, VERSION } from '../../release.ts';
import { PANE, STORY } from './demo-story.ts';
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
2. Run \`avec setup claude\` in this project, then \`avec open\`. That adds this project and opens its canvas.
3. Make this app canvas-ready by following the canvas-ready skill that came with the Avec plugin.
4. Tell me to click Share in the project's canvas when I want others to see it.`;

/**
 * The demo is Coin, a made-up money app (examples/coin), on a canvas built by fixtures/demo.ts. The full canvas opens
 * on the balance thread the pane tells: Michel asking for a bigger balance, Jip handing it to Claude, and the change.
 */
const DEMO = `/demo#thread=${PANE[0]!.thread.id}`;
/** The full canvas for each branch of the drawn one. */
const FULL: Record<string, string> = { main: DEMO, 'send-redesign': '/demo#lane=lane_coin_send', 'activity-list': '/demo#lane=lane_coin_activity' };
/** How long Claude "works" in the drawn canvas before its reply and the new still land. */
const WORK_MS = 2800;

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
          <p className="landing-sub">From the same canvas. You ask on the screen itself; Claude changes the code on the Mac that runs the branch and updates the screenshots in Avec.</p>
          <div className="landing-steps">
            <Shot src={STORY.before} label="Before" />
            <div className="landing-thread">
              <Bubble who={STORY.who} text={STORY.ask} />
              <Bubble who={STORY.tag.who} text={STORY.tag.text} />
              <Bubble who="Claude" agent text={STORY.reply} />
              <p className="landing-thread-note">The reply is one line, with the before and after attached.</p>
            </div>
            <Shot src={STORY.after} label="After" />
          </div>
        </section>

        <footer className="landing-foot">
          <span>♥ Make AI collaborative again. By <a href="https://ocho.so">Ocho</a>.</span>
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
 * the right. The canvas is drawn, not the real one: three of Coin's screens per branch at a size you can read, and the
 * one thread asked on that branch. Send it to Claude and the conversation on the left runs, the reply lands in the
 * thread and the screen changes to its next version. The real canvas is one link away. On a phone the conversation
 * goes, and the canvas sits in a Safari window of its own.
 */
type Step = 'asked' | 'working' | 'done';

function Demo() {
  const [branch, setBranch] = useState(0);
  const [step, setStep] = useState<Step>('asked');
  const [open, setOpen] = useState(true);
  const lane = PANE[branch]!;
  const thread = lane.thread;
  // Your reply types itself into the field; you only send it.
  const [typed, setTyped] = useState(0);
  const [pressing, setPressing] = useState(false);
  // Typing waits until the canvas is on screen, so it is not over before anyone looks.
  const [seen, setSeen] = useState(false);
  const mc = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = mc.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && (setSeen(true), io.disconnect()), { threshold: 0.5 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const reply = thread.tag?.text ?? '';
  useEffect(() => {
    if (step !== 'asked' || !open || !reply || !seen) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setTyped(reply.length);
    setTyped(0);
    setPressing(false);
    let n = 0;
    // Typed, a beat, then Send is pressed for you.
    const send = () => {
      setPressing(true);
      t = setTimeout(() => setStep('working'), 160);
    };
    let t = setTimeout(function next() {
      setTyped(++n);
      t = n < reply.length ? setTimeout(next, 45) : setTimeout(send, 800);
    }, 700);
    return () => clearTimeout(t);
  }, [step, open, reply, seen]);
  useEffect(() => {
    if (step !== 'working') return;
    const t = setTimeout(() => setStep('done'), WORK_MS);
    return () => clearTimeout(t);
  }, [step]);
  // Once the new version is in, a divider slides to the middle: before on the left, after on the right, yours to drag.
  const [split, setSplit] = useState(0);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    setSplit(0);
    if (step !== 'done') return;
    const t = setTimeout(() => setSplit(50), 900);
    return () => clearTimeout(t);
  }, [step, branch]);
  // The stills a branch can show, loaded before they are needed so a switch or a change never waits on the network.
  useEffect(() => {
    for (const l of PANE) for (const src of [...l.screens.map((s) => s.src), l.thread.before]) new Image().src = src;
  }, []);
  const choose = (i: number) => {
    setBranch(i);
    setStep('asked');
    setOpen(true);
  };
  const screen = PANE[branch]!.screens[thread.screen]!.title;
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
              <span className="lw-title">Set up Avec for coin</span>
              <Ico d={CHEVRON} small />
              <span className="lw-grow" />
              <span className="lw-ico">
                <Ico d={SHARE} />
                <Ico d={LIST} />
              </span>
            </div>
            <div className="lw-chat" aria-live="polite">
              <p className="lw-you">Set up Avec for this app.</p>
              <p className="lw-claude">Avec is running, and your canvas is open in the browser tab.</p>
              <p className="lw-tool">
                Ran 2 commands <Ico d={CHEVRON_RIGHT} small />
              </p>
              {step !== 'asked' && (
                <Fragment key={`ask-${branch}`}>
                  <p className="lw-you lw-in">
                    <span className="lw-who">
                      {thread.who}, on {screen}
                    </span>
                    {thread.ask}
                  </p>
                  {thread.tag && (
                    <p className="lw-you lw-in">
                      <span className="lw-who">{thread.tag.who}</span>
                      {thread.tag.text}
                    </p>
                  )}
                </Fragment>
              )}
              {step === 'working' && <Working />}
              {step === 'done' && (
                <>
                  <p className="lw-tool lw-in">
                    Edited app.js and styles.css <Ico d={CHEVRON_RIGHT} small />
                  </p>
                  <p className="lw-claude lw-in">{thread.reply}</p>
                </>
              )}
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
            <div className="lw-safari" aria-hidden="true">
              <span className="lw-safari-url">
                <Ico d={LOCK} small />
                avec.dev
              </span>
            </div>
            <div className="mc" ref={mc}>
              <div className="mc-bar">
                <span className="mc-app">
                  <Logo />
                  <span>Coin</span>
                </span>
                <div className="mc-branches" role="radiogroup" aria-label="Branch">
                  {PANE.map((l, i) => (
                    <button key={l.branch} type="button" role="radio" aria-checked={i === branch} className="mc-branch" onClick={() => choose(i)}>
                      {l.branch}
                    </button>
                  ))}
                </div>
                <a className="mc-full" href={FULL[lane.branch]}>
                  Open the canvas
                </a>
              </div>
              <div className="mc-stage" key={lane.branch}>
                {lane.screens.map((s, i) => {
                  const asked = i === thread.screen;
                  const after = asked && step === 'done';
                  return (
                    <figure className="mc-screen" key={s.title} data-asked={asked || undefined} data-changed={after || undefined}>
                      <figcaption>
                        {s.title}
                        {asked && <span className="mc-version">{after ? 'New version' : step === 'working' ? 'Claude is working' : ''}</span>}
                      </figcaption>
                      <div className="mc-phone" data-dragging={(asked && dragging) || undefined}>
                        <img src={asked ? thread.before : s.src} alt={`Coin, ${s.title}`} draggable={false} />
                        {asked && <img src={s.src} alt="" aria-hidden={!after} className="mc-after" data-on={after || undefined} draggable={false} style={after ? { clipPath: `inset(0 0 0 ${split}%)` } : undefined} />}
                        {after && (
                          <>
                            <span className="mc-split-line" data-shown={split > 0 || undefined} style={{ left: `${split}%` }} aria-hidden="true">
                              <span className="mc-split-knob" />
                            </span>
                            <span className="mc-split-tag" data-side="before" data-shown={split > 0 || undefined}>
                              Before
                            </span>
                            <span className="mc-split-tag" data-side="after" data-shown={split > 0 || undefined}>
                              After
                            </span>
                            <input
                              type="range"
                              className="mc-split"
                              min={0}
                              max={100}
                              value={split}
                              aria-label="Before and after"
                              onChange={(e) => setSplit(Number(e.target.value))}
                              onPointerDown={() => setDragging(true)}
                              onPointerUp={() => setDragging(false)}
                              onBlur={() => setDragging(false)}
                            />
                          </>
                        )}
                        {asked && (
                          <button
                            type="button"
                            className="mc-pin"
                            style={{ left: `${thread.pin.x * 100}%`, top: `${thread.pin.y * 100}%` }}
                            data-open={open || undefined}
                            aria-label={`${thread.who}'s comment on ${s.title}`}
                            aria-expanded={open}
                            onClick={() => setOpen(!open)}
                          >
                            {thread.who[0]}
                          </button>
                        )}
                        {asked && open && (
                          <div className="mc-thread" data-side={i === lane.screens.length - 1 ? 'left' : 'right'} style={{ top: `${thread.pin.y * 100}%` }}>
                            <p className="mc-comment">
                              <span className="mc-who">{thread.who}</span>
                              <Mention text={thread.ask} />
                            </p>
                            {thread.tag && step !== 'asked' && (
                              <p className="mc-comment lw-in">
                                <span className="mc-who">{thread.tag.who}</span>
                                <Mention text={thread.tag.text} />
                              </p>
                            )}
                            {step === 'asked' && thread.tag && (
                              <div className="mc-compose">
                                <p className="mc-field" aria-label={`'s reply`}>
                                  <Mention text={reply.slice(0, typed)} />
                                  {typed < reply.length && <span className="mc-caret" aria-hidden="true" />}
                                </p>
                                <button type="button" className="mc-send-round" data-pressing={pressing || undefined} aria-label="Send" disabled={typed < reply.length} onClick={() => setStep('working')}>
                                  <Ico d={ARROW_UP} heavy small />
                                </button>
                              </div>
                            )}
                            {step === 'asked' && !thread.tag && (
                              <button type="button" className="mc-send" onClick={() => setStep('working')}>
                                Send to Claude
                              </button>
                            )}
                            {step === 'working' && <p className="mc-working">Claude is changing the code on your Mac…</p>}
                            {step === 'done' && (
                              <>
                                <p className="mc-comment mc-reply">
                                  <span className="mc-who">Claude</span>
                                  {thread.reply}
                                </p>
                                <button type="button" className="mc-again" onClick={() => setStep('asked')}>
                                  Show it again
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </figure>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** A comment with its @mention set apart, as the canvas does. */
/** Claude at work, as Claude draws it: four dots taking turns, the step shimmering, and the seconds so far. */
function Working() {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <p className="lw-tool lw-in lw-working">
      <span className="lw-dots" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      <span className="lw-shimmer">Editing app.js and styles.css</span>
      <span className="lw-time">{secs}s</span>
      <Ico d={CHEVRON_RIGHT} small />
    </p>
  );
}

function Mention({ text }: { text: string }) {
  const parts = text.split(/(@claude)/);
  return <>{parts.map((p, i) => (p === '@claude' ? <span key={i} className="mc-mention">{p}</span> : p))}</>;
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
const ARROW_UP = 'M12 19V5 M6 11l6-6 6 6';
const PLUS = 'M12 5v14 M5 12h14';
const RELOAD = 'M20 12a8 8 0 11-2.6-5.9 M20 4v5h-5';
const SCREEN = 'M4 6a2 2 0 012-2h12a2 2 0 012 2v9a2 2 0 01-2 2H6a2 2 0 01-2-2z M9 21h6';
const EXPAND = 'M14 4h6v6 M10 20H4v-6 M20 4l-7 7 M4 20l7-7';
const PANEL_RIGHT = 'M6 4h12a3 3 0 013 3v10a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3z M15 4v16';
const POINTER = 'M5 4.8l14 6.5-6 2-2.2 6z';
const PANEL_TOP = 'M6 4h12a3 3 0 013 3v10a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3z M3 10h18';
const DOTS = 'M5 12h.01 M12 12h.01 M19 12h.01';
const LOCK = 'M7 11h10a1 1 0 011 1v7a1 1 0 01-1 1H7a1 1 0 01-1-1v-7a1 1 0 011-1z M9 11V8a3 3 0 016 0v3';
const MIC = 'M12 15a3 3 0 003-3V6a3 3 0 00-6 0v6a3 3 0 003 3z M6 11a6 6 0 0012 0 M12 17v4';

function Shot({ src, label }: { src: string; label: string }) {
  return (
    <figure className="landing-shot">
      <div className="landing-phone">
        <img src={src} alt={`Coin's home screen, ${label.toLowerCase()}`} loading="lazy" decoding="async" draggable={false} />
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
