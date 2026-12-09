// The signed-in avec.dev page's side column: what Avec is and what to do next, for where this person is. Someone only
// invited can look and comment right away; someone with nothing linked starts by installing; someone with a Mac linked
// sees what comes after. Short steps, each one line; the detail sits behind a quiet disclosure.
import type { Me } from '../../auth/api.ts';
import { behindLine, macsLine, startState } from '../../model/start-guide.ts';
import { releaseNotes, VERSION } from '../../release.ts';
import { INSTALL } from './Landing.tsx';
import { Command } from './Home.tsx';

const canvasPath = (id: string) => `/c/${encodeURIComponent(id)}`;
// The same prompt the Mac's own page shows: everything the agent needs is in docs/SETUP.md.
const SETUP_PROMPT = 'Set up Avec for this app: follow docs/SETUP.md in the ocho-git/avec repository.';

export function StartGuide({ me }: { me: Me }) {
  const state = startState(me, VERSION);
  if (state.kind === 'linked') return <Linked macs={state.macs} behind={state.behind} />;
  if (state.kind === 'invited') {
    return (
      <section className="start" aria-labelledby="start-title">
        <h2 id="start-title" className="start-title">Nothing to install to join in</h2>
        <p className="start-text">
          Open <a href={canvasPath(state.project.id)}>{state.project.name}</a> and comment on any screen, here in the browser.
          {state.owner ? ` ${state.owner}’s Mac runs it; you need no Mac of your own for that.` : ' You need no Mac of your own for that.'}
        </p>
        <details className="start-more">
          <summary>Share a project of your own</summary>
          <Install />
        </details>
      </section>
    );
  }
  return (
    <section className="start" aria-labelledby="start-title">
      <h2 id="start-title" className="start-title">Start with Avec</h2>
      <Install />
    </section>
  );
}

/** From nothing to a shared project: what Avec is, then three steps. */
function Install() {
  return (
    <>
      <p className="start-text">
        Avec puts your app’s screens on a canvas here in the browser. A small app on your Mac shares your project to it, and your agent keeps
        working in Claude Code or Codex as before.
      </p>
      <ol className="start-steps">
        <li>
          <span className="start-step">Install Avec on your Mac, in Terminal:</span>
          <Command text={INSTALL} />
          <details className="start-more">
            <summary>What it needs and does</summary>
            <p className="start-text">
              An Apple silicon Mac with git, and Claude Code or Codex signed in. It installs into ~/.local/share/avec, adds <code>avec</code> to your PATH, starts
              it at login and adds the Claude plugin, saying each as it goes. Open a new Terminal window after.
            </p>
          </details>
        </li>
        <li>
          <span className="start-step">
            Add your app: type <code>/avec</code> in its Claude Code chat, or run <code>avec open</code> in its folder.
          </span>
        </li>
        <li>
          <span className="start-step">Press Share on its canvas, then approve the Mac on the page that opens here.</span>
        </li>
      </ol>
      <details className="start-more">
        <summary>Or let your agent do it</summary>
        <p className="start-text">Paste this into your app’s chat. It follows the same steps and tells you what is left.</p>
        <Command text={SETUP_PROMPT} />
      </details>
    </>
  );
}

function Linked({ macs, behind }: { macs: string[]; behind: { name: string; version: string }[] }) {
  return (
    <section className="start" aria-labelledby="start-title">
      <h2 id="start-title" className="start-title">{macsLine(macs)} {macs.length > 1 ? 'are' : 'is'} linked</h2>
      {behind.length > 0 && (
        <p className="start-behind" role="status">
          {behind.map(behindLine).join(' ')} The newest is{' '}
          <a href={releaseNotes(VERSION)} target="_blank" rel="noopener noreferrer">{VERSION}</a>: run <code>avec update</code>.
        </p>
      )}
      <p className="start-text">What you can do next:</p>
      <ul className="start-steps start-next">
        <li>
          <span className="start-step">
            Share another app: run <code>avec open</code> in its folder, then press Share.
          </span>
        </li>
        <li>
          <span className="start-step">Invite someone from a project’s Share tab, by email or with its link.</span>
        </li>
        <li>
          <span className="start-step">
            To open a project on your Mac itself, where you approve its builds and tools: <code>avec open</code> in its folder.
          </span>
        </li>
        {behind.length === 0 && (
          <li>
            <span className="start-step">
              Avec updates itself when nothing is running. To update now: <code>avec update</code>. The newest is{' '}
              <a href={releaseNotes(VERSION)} target="_blank" rel="noopener noreferrer">{VERSION}</a>.
            </span>
          </li>
        )}
      </ul>
    </section>
  );
}
