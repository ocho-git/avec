// Home on avec.dev, signed in: every canvas as a card with its app's latest screen in a phone, who is in it now,
// and how to start with Avec in Claude Code.
import { useEffect, useState, type CSSProperties } from 'react';
import type { CanvasCard, CanvasCover, Me, RoomApi } from '../../auth/api.ts';
import { hereLine, screenRatio, shortAgo } from '../../model/cards.ts';
import { directoryOf } from '../../model/people.ts';
import { CopyIcon, CheckIcon } from '../icons.tsx';
import { Logo } from '../Logo.tsx';
import { Avatar, PeopleDirectory } from '../People.tsx';
import { NewCanvas, signOut } from './Account.tsx';

const canvasPath = (id: string) => `/c/${encodeURIComponent(id)}`;

export function Home({ api, me }: { api: RoomApi; me: Me }) {
  const [now, setNow] = useState(Date.now);
  const [making, setMaking] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const people = me.canvases.flatMap((c) => c.here ?? []);
  const dir = directoryOf(people, me.profile ?? null);
  const first = me.canvases.length === 0;
  return (
    <PeopleDirectory.Provider value={dir}>
      <main className="home">
        <header className="home-bar">
          <a href="/" className="home-logo" aria-label="Avec">
            <Logo />
          </a>
          <span className="home-me">
            <Avatar id={me.person.id} name={me.person.name} size={24} />
            <span className="home-me-name">{me.profile?.name ?? me.person.name}</span>
            <button type="button" className="link" onClick={() => void signOut(api)}>
              Sign out
            </button>
          </span>
        </header>

        <div className="home-column">
          <div className="home-head">
            <h1 className="home-title">Canvases</h1>
            {!first && !making && (
              <button type="button" className="account-button" data-quiet onClick={() => setMaking(true)}>
                New canvas
              </button>
            )}
          </div>
          {(first || making) && (
            <div className="home-new">
              <NewCanvas api={api} onMade={(c) => location.assign(canvasPath(c.id))} label={first ? 'Make your first canvas' : 'New canvas'} />
            </div>
          )}

          {!first && (
            <ul className="cards">
              {me.canvases.map((c) => (
                <Card key={c.id} canvas={c} now={now} me={me.person.id} />
              ))}
            </ul>
          )}

          <GettingStarted />
        </div>
      </main>
    </PeopleDirectory.Provider>
  );
}

function Card({ canvas, now, me }: { canvas: CanvasCard; now: number; me: string }) {
  const here = canvas.here ?? [];
  const others = here.filter((p) => p.id !== me);
  const when = canvas.activeAt ? shortAgo(canvas.activeAt, now) : '';
  const who = hereLine(here, me);
  return (
    <li>
      <a className="card" href={canvasPath(canvas.id)}>
        <div className="card-stage">
          <Phone canvasId={canvas.id} cover={canvas.cover} />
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
            {[when, who].filter(Boolean).join(' · ')}
            {(canvas.listening ?? 0) > 0 && (
              <span className="card-agent">
                <span className="card-dot" aria-hidden="true" />
                Agent listening
              </span>
            )}
          </span>
        </div>
      </a>
    </li>
  );
}

/** The app's latest screen in a phone, rising from the bottom of the card. */
function Phone({ canvasId, cover }: { canvasId: string; cover: CanvasCover | undefined }) {
  const [broken, setBroken] = useState(false);
  const ratio = cover ? screenRatio(cover) : 0.46;
  return (
    <div className="phone" style={{ '--ratio': ratio } as CSSProperties}>
      <div className="phone-screen">
        {cover && !broken ? (
          <img src={`${canvasPath(canvasId)}/images/${cover.hash}?w=640`} alt={`${cover.lane}: ${cover.title}`} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />
        ) : (
          <span className="phone-empty">No screens yet</span>
        )}
        <span className="phone-island" aria-hidden="true" />
      </div>
    </div>
  );
}

const STEPS: { title: string; text: string; command?: string }[] = [
  { title: 'Get Avec on your Mac', text: 'For now, from its repository. Needs Node 26, Xcode and Claude Code.', command: 'git clone https://github.com/ocho-git/avec ~/avec && cd ~/avec && npm install && npm run build -w @avec/canvas' },
  { title: 'Make your app a lane', text: 'In your app’s folder. This starts Avec on your Mac.', command: 'npx --prefix ~/avec avec open' },
  { title: 'Start Claude Code with Avec', text: 'In the same folder. Each turn becomes a version on the canvas.', command: 'claude --plugin-dir ~/avec/packages/plugin' },
  { title: 'Share it here', text: 'Pick the canvas in the browser window that opens.', command: 'npx --prefix ~/avec avec share' },
  { title: 'Comment, and tag @claude', text: 'Pin a comment to anything on a screen. Tag @claude to ask for a change; it answers in one line, with the before and after.' },
];

function GettingStarted() {
  return (
    <section className="start" aria-labelledby="start-title">
      <h2 id="start-title" className="start-title">
        Avec in Claude Code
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
