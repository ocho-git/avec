// A throwaway daemon for trying "wake" from the canvas without Claude: `node packages/daemon/test/manual-wake.ts <home> <repo>`.
// It serves the built canvas on port 4799, makes <repo> a lane, and logs each woken turn's prompt instead of running it.
import { startDaemon } from '../src/server.ts';

const [home, repo] = process.argv.slice(2);
const daemon = await startDaemon({
  port: 4799, home, tidyStills: false, share: undefined,
  wakeRun: async ({ prompt, resume, sessionId }) => {
    console.log(`woken turn: resume=${resume ?? '-'} session=${sessionId}\n${prompt}\n`);
    await new Promise((r) => setTimeout(r, 3000));
  },
});
const res = await fetch('http://127.0.0.1:4799/lanes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: repo }) });
console.log('lane', res.status, ((await res.json()) as { title?: string }).title);
process.on('SIGTERM', () => void daemon.close().then(() => process.exit(0)));
