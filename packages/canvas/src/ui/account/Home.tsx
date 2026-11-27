// Home on avec.dev, signed in: every canvas as a card with its app's latest screen in a phone, who is in it now,
// and how to start with Avec in Claude Code.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { CanvasCover, Me, RoomApi } from '../../auth/api.ts';
import type { ProjectCard } from '../../model/project-cards.ts';
import { deviceFor, hereLine, screenRatio, shortAgo, tabletRatio } from '../../model/cards.ts';
import { directoryOf } from '../../model/people.ts';
import { CloudIcon, CopyIcon, CheckIcon, LaptopIcon, OpenOutIcon } from '../icons.tsx';
import { SimDevice } from '../SimDevice.tsx';
import { BEZEL_K, RIM_K } from '../sim-hooks.ts';
import { Logo } from '../Logo.tsx';
import { Avatar, PeopleDirectory } from '../People.tsx';
import { NewCanvas, signOut } from './Account.tsx';

const canvasPath = (id: string) => `/c/${encodeURIComponent(id)}`;

export function Home({ api, me, local }: { api?: RoomApi; me?: Me; local?: { projects: ProjectCard[]; sharedHome: string; note?: string } }) {
  const [now, setNow] = useState(Date.now);
  const [making, setMaking] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const people = (me?.canvases ?? []).flatMap((c) => [...(c.here ?? []), ...(c.owner ? [c.owner] : [])]);
  const dir = directoryOf(people, me?.profile ?? null);
  const projects: ProjectCard[] = local?.projects ?? (me?.canvases ?? []).map((c) => ({ ...c, href: canvasPath(c.id), imageBase: canvasPath(c.id) }));
  const first = projects.length === 0;
  return (
    <PeopleDirectory.Provider value={dir}>
      <main className="home">
        <header className="home-bar">
          <a href={local ? "/?local" : "/"} className="home-logo" aria-label="Avec">
            <Logo />
          </a>
          {me && api ? <span className="home-me">
            <Avatar id={me.person.id} name={me.person.name} size={24} />
            <span className="home-me-name">{me.profile?.name ?? me.person.name}</span>
            <button type="button" className="link" onClick={() => void signOut(api)}>
              Sign out
            </button>
          </span> : <span className="home-me">
            <span className="home-scope">
              <LaptopIcon />
              Showing only local projects
            </span>
            <a className="text-button rail-share" href={local?.sharedHome ?? "https://avec.dev"} target="_blank" rel="noopener">
              All projects
              <OpenOutIcon />
            </a>
          </span>}
        </header>

        <div className="home-column">
          <div className="home-head">
            <h1 className="home-title">Projects</h1>
            {api && !local && !first && !making && (
              <button type="button" className="account-button" data-quiet onClick={() => setMaking(true)}>
                New project
              </button>
            )}
          </div>
         <div className="home-body">
         <div className="home-main">
          {api && !local && (first || making) && (
            <div className="home-new">
              <NewCanvas api={api} onMade={(c) => location.assign(canvasPath(c.id))} label={first ? 'Make your first project' : 'New project'} />
            </div>
          )}

          {local?.note && <p className="account-quiet" role="status">{local.note}</p>}
          {local && first && <p className="account-quiet">Run <code>avec open</code> in a project folder to add it here.</p>}
          {!first && (
            <ul className="cards">
              {projects.map((c) => (
                <Card key={`${c.local ? "local" : "shared"}:${c.id}`} canvas={c} now={now} me={me?.person.id ?? "p_local"} />
              ))}
            </ul>
          )}

         </div>
         <aside className="home-side">
          <GettingStarted />
         </aside>
         </div>
        </div>
      </main>
    </PeopleDirectory.Provider>
  );
}

function Card({ canvas, now, me }: { canvas: ProjectCard; now: number; me: string }) {
  const here = canvas.here ?? [];
  const others = here.filter((p) => p.id !== me);
  const when = canvas.activeAt ? shortAgo(canvas.activeAt, now) : '';
  const who = hereLine(here, me);
  // A laptop in front of the name says it is on this Mac, so the line need not.
  const detail = canvas.detail?.replace(/^On this Mac · /, '');
  const owner = canvas.local ? undefined : canvas.owner;
  return (
    <li className="card-item">
      <a className="card" href={canvas.href}>
        <div className="card-stage">
          <Phone web={canvas.platform === 'web'} key={canvas.cover?.hash ?? "empty"} imageBase={canvas.imageBase} cover={canvas.cover} name={canvas.name} />
          {/* A notch cut out of the picture's top right corner, with rounded corners all round, for the open icon. */}
          <svg className="card-notch" width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
            <path d="M0 0H44V44A12 12 0 0 0 32 32H24A12 12 0 0 1 12 20V12A12 12 0 0 0 0 0Z" />
          </svg>
          {others.length > 0 && (
            <span className="card-faces" aria-hidden="true">
              {others.slice(0, 4).map((p) => (
                <Avatar key={p.id} id={p.id} name={p.name} size={26} />
              ))}
            </span>
          )}
        </div>
        <div className="card-text">
          <span className="card-name">
            <span className="card-local" title={canvas.local ? 'On this Mac' : 'Shared'}>
              {canvas.local ? <LaptopIcon /> : <CloudIcon />}
            </span>
            <span className="card-title">{canvas.name}</span>
          </span>
          <span className="card-meta">
            <span className="card-meta-text">
              {owner && (
                <span className="card-owner">
                  <Avatar id={owner.id} name={owner.name} size={16} />
                  by {owner.id === me ? 'you' : owner.name}
                </span>
              )}
              {[detail, when, who].filter(Boolean).map((part, i) => (
                <Fragment key={i}>
                  {(owner || i > 0) && ' · '}
                  {part}
                </Fragment>
              ))}
            </span>
            {(canvas.listening ?? 0) > 0 && (
              <span className="card-agent">
                <span className="card-dot" aria-hidden="true" />
                Agent listening
              </span>
            )}
          </span>
        </div>
      </a>
      <a className="project-card-open" href={canvas.href} target="_blank" rel="noopener" aria-label={`Open ${canvas.name} in a new tab`} title="Open in a new tab">
        <OpenOutIcon />
      </a>
    </li>
  );
}

/** What share of the card's width the phone's screen takes, and a tablet's. */
const PHONE_K = 0.44;
const TABLET_K = 0.6;

/**
 * The app's latest screen in the device it was made for, standing in the middle of the card and running off its
 * bottom, so the top of the screen shows: the simulator's phone (`SimDevice`) for a phone, a slimmer-cornered one
 * without side buttons for a tablet, and a browser window for a page. The device follows the screen's own shape.
 * Measured in whole pixels from the card, so the frame's edges stay sharp.
 */
function Phone({ imageBase, cover, web, name }: { web?: boolean; imageBase: string; cover: CanvasCover | undefined; name: string }) {
  const [broken, setBroken] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setStage(el.clientWidth);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const picture =
    cover && !broken ? (
      <img src={`${imageBase}/images/${cover.hash}?w=640`} alt={`${cover.lane}: ${cover.title}`} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />
    ) : (
      <span className="phone-empty">No screens yet</span>
    );
  const device = deviceFor(cover, web === true);
  if (device === 'browser') {
    return (
      <div className="phone" ref={box}>
        <BrowserWindow address={name}>{picture}</BrowserWindow>
      </div>
    );
  }
  const tablet = device === 'tablet';
  const ratio = cover ? (tablet ? tabletRatio(cover) : screenRatio(cover)) : 0.46;
  const width = Math.round(stage * (tablet ? TABLET_K : PHONE_K));
  const height = Math.round(width / ratio);
  // A tablet's bezel is wider, its corners much tighter, and it has no buttons on the side.
  const rim = Math.max(2, Math.round(width * (tablet ? 0.008 : RIM_K)));
  const bezel = Math.max(4, Math.round(width * (tablet ? 0.04 : BEZEL_K)));
  const left = Math.floor((stage - (width + (rim + bezel) * 2)) / 2);
  return (
    <div className="phone" ref={box}>
      {stage > 0 && (
        <div style={{ marginLeft: left }}>
          <SimDevice width={width} height={height} rim={rim} bezel={bezel} {...(tablet ? { radius: Math.round(width * 0.03), buttons: false } : {})}>
            <div className="phone-screen">
              {picture}
              {!tablet && <span className="phone-island" aria-hidden="true" />}
            </div>
          </SimDevice>
        </div>
      )}
    </div>
  );
}

/**
 * A Safari window, reduced to its address field. It is wider than the card and runs off its right edge and its bottom,
 * so most of the page shows but the window reads as bigger than the card.
 */
function BrowserWindow({ address, children }: { address: string; children: ReactNode }) {
  return (
    <div className="browser">
      <div className="browser-window">
        <div className="browser-bar" aria-hidden="true">
          <span className="browser-address">
            <span className="browser-lock" />
            <span className="browser-host">{address}</span>
          </span>
        </div>
        <div className="phone-screen">{children}</div>
      </div>
    </div>
  );
}

const SETUP_PROMPT = `Set up Avec for this app and connect this conversation to its canvas. Use the existing Avec installation if present; otherwise install from the private ocho-git/avec repository (I need access). Follow its README and docs/USING-AVEC.md. Run avec setup for your agent from this app’s checkout, connect THIS chat, and run avec doctor. Use the CLI context/reply fallback if new plugin tools have not loaded. Detect the platform: for iOS prepare deterministic previews and simulator capture; for web configure app.web and route/viewport recipes in .avec/map.json, start the live preview, and verify Browse and Comment modes. Keep stable element identifiers on both platforms. Tell me before any required direct app action. Verify a comment-to-chat-to-reply round trip and the first screen capture. Report exactly which checks passed and what remains.`;
const STEPS: { title: string; text: string; command?: string }[] = [
  { title: 'Paste this into your app’s chat', text: 'Works with Claude Code or Codex. Your agent handles setup and shows any remaining app steps.', command: SETUP_PROMPT },
  { title: 'Check the first screens', text: 'Your agent prepares native previews for iOS, or live routes and breakpoints for web, then verifies the first canvas frames.' },
  { title: 'Comment where you want a change', text: 'Tag @claude or @codex once. Follow-up replies stay with that agent; quick comments are collected into batches.' },
  { title: 'Keep using the same chat', text: 'Use chat for planning, private context and approvals. Canvas feedback arrives there with clear screen names and links.' },
  { title: 'Review the result', text: 'Check the canvas reply and the refreshed screen version. If a capture fails, Avec keeps the previous screens visible and tells you.' },
];

function GettingStarted() {
  return (
    <section className="start" aria-labelledby="start-title">
      <h2 id="start-title" className="start-title">
        Avec in Claude Code or Codex
      </h2>
      <ol className="start-steps">
        {STEPS.map((step, i) => (
          <li key={step.title} className="start-step">
            <span className="start-n" aria-hidden="true">
              {i + 1}
            </span>
            <div className="start-body">
              <span className="start-step-title">{step.title}</span>
              <span className="start-text">{step.text}</span>
              {step.command && <Command text={step.command} />}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Not allowed here: the text can still be selected by hand.
    }
  };
  return (
    <span className="start-command">
      <code>{text}</code>
      <button type="button" className="start-copy" onClick={() => void copy()} aria-label={copied ? 'Copied' : 'Copy'} title={copied ? 'Copied' : 'Copy'}>
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
    </span>
  );
}
