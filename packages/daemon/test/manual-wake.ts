// A throwaway daemon for trying "wake" from the canvas: `node packages/daemon/test/manual-wake.ts <home> <repo> [real]`.
// It serves the built canvas on port 4799 and makes <repo> a lane. Without `real`, each woken turn's prompt is
// logged instead of run. With `real`, Claude Code runs it on Haiku (cheap), talking to this daemon.
import { startDaemon } from '../src/server.ts';
import { claudeTurn } from '../src/wake.ts';

const [home, repo, real] = process.argv.slice(2);
// The plugin's tools find the daemon here, so a real turn talks to this one and not to the Mac's own.
process.env.AVEC_DAEMON = 'http://127.0.0.1:4799';
const daemon = await startDaemon({
  port: 4799, home, tidyStills: false, share: undefined,
  wakeRun: real
    ? (run) => {
        console.log(`woken turn (real): resume=${run.resume ?? '-'} fork=${run.fork} session=${run.sessionId}`);
        return claudeTurn({ ...run, model: 'claude-haiku-5-5' });
      }
    : async ({ prompt, resume, sessionId }) => {
        console.log(`woken turn: resume=${resume ?? '-'} session=${sessionId}\n${prompt}\n`);
        await new Promise((r) => setTimeout(r, 3000));
      },
});
const res = await fetch('http://127.0.0.1:4799/lanes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: repo }) });
console.log('lane', res.status, ((await res.json()) as { title?: string; id?: string }).id);
process.on('SIGTERM', () => void daemon.close().then(() => process.exit(0)));
