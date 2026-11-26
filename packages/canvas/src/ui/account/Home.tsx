// Home on avec.dev, signed in: every canvas as a card with its app's latest screen in a phone, who is in it now,
// and how to start with Avec in Claude Code.
import { useEffect, useState, type CSSProperties } from 'react';
import type { CanvasCover, Me, RoomApi } from '../../auth/api.ts';
import type { ProjectCard } from '../../model/project-cards.ts';
import { hereLine, screenRatio, shortAgo } from '../../model/cards.ts';
import { directoryOf } from '../../model/people.ts';
import { CopyIcon, CheckIcon } from '../icons.tsx';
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
  const people = (me?.canvases ?? []).flatMap((c) => c.here ?? []);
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
          </span> : <span className="home-me">On this Mac <a className="link" href={local?.sharedHome ?? "https://avec.dev"} target="_blank" rel="noopener">All shared projects ↗</a></span>}
        </header>

        <div className="home-column">
          <div className="home-head">
            <h1 className="home-title">Projects</h1>
            {local && <a className="account-button" data-quiet href="#start-title">New project</a>}
            {api && !local && !first && !making && (
              <button type="button" className="account-button" data-quiet onClick={() => setMaking(true)}>
                New project
              </button>
            )}
          </div>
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

          <GettingStarted />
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
  return (
    <li>
      <a className="card" href={canvas.href}>
        <div className="card-stage">
          <Phone web={canvas.platform === 'web'} key={canvas.cover?.hash ?? "empty"} imageBase={canvas.imageBase} cover={canvas.cover} />
          {others.length > 0 && (
            <span className="card-faces" aria-hidden="true">
              {others.slice(0, 4).map((p) => (
                <Avatar key={p.id} id={p.id} name={p.name} size={26} />
              ))}
            </span>
          )}
        </div>
        <div className="card-text">
          <span className="card-name">{canvas.name}</span>
          <span className="card-meta">
            {[canvas.detail, when, who].filter(Boolean).join(' · ')}
            {(canvas.listening ?? 0) > 0 && (
              <span className="card-agent">
                <span className="card-dot" aria-hidden="true" />
                Agent listening
              </span>
            )}
          </span>
        </div>
      </a>
      <a className="project-card-open" href={canvas.href} target="_blank" rel="noopener" aria-label={`Open ${canvas.name} in new tab`}>Open in new tab ↗</a>
    </li>
  );
}

/** The app's latest screen in a phone, rising from the bottom of the card. */
function Phone({ imageBase, cover, web }: { web?: boolean; imageBase: string; cover: CanvasCover | undefined }) {
  const [broken, setBroken] = useState(false);
  const ratio = cover ? screenRatio(cover) : 0.46;
  return (
    <div className={web ? "phone web-card" : "phone"} style={{ '--ratio': ratio } as CSSProperties}>
      <div className="phone-screen">
        {cover && !broken ? (
          <img src={`${imageBase}/images/${cover.hash}?w=640`} alt={`${cover.lane}: ${cover.title}`} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />
        ) : (
          <span className="phone-empty">No screens yet</span>
        )}
        {!web && <span className="phone-island" aria-hidden="true" />}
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
