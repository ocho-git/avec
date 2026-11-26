#!/usr/bin/env node
// The `avec` command. Run it in an app's checkout: it starts the daemon if needed and makes the checkout a lane.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { avecHome, defaultPort, startDaemon } from '@avec/daemon';
import type { Lane } from '@avec/protocol';
import { codexCLI, CODEX_VERSION } from '../../daemon/src/codex/rpc.ts';

const port = Number(process.env.AVEC_PORT ?? (process.env.AVEC_DAEMON ? new URL(process.env.AVEC_DAEMON).port : undefined)) || defaultPort;
const base = `http://127.0.0.1:${port}`;
const home = avecHome();
const pidFile = join(home, 'daemon.pid');
const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(here, '..', '..', 'plugin');

const health = async (): Promise<{ seq: number; lanes: number; listening?: number } | undefined> => {
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? ((await res.json()) as { seq: number; lanes: number; listening?: number }) : undefined;
  } catch {
    return undefined;
  }
};

async function ensureDaemon(): Promise<boolean> {
  if (await health()) return false;
  mkdirSync(home, { recursive: true });
  const log = openSync(join(home, 'daemon.log'), 'a');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'daemon'], { detached: true, stdio: ['ignore', log, log], env: process.env });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await health()) return true;
  }
  throw new Error(`The daemon did not start. See ${join(home, 'daemon.log')}.`);
}

const option = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
async function api(path: string, body?: object): Promise<any> {
  const response = await fetch(`${base}${path}`, { ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(90_000) });
  const result = await response.json() as any;
  if (!response.ok) throw new Error(result.error ?? result.reason ?? `Avec answered ${response.status}.`);
  return result;
}
async function startProjectWeb(lane: Lane): Promise<void> {
  if (!(lane.platforms ?? [lane.platform]).includes('web')) return;
  try {
    const preview = await api(`/projects/${lane.id}/web/start`, {});
    console.log(`Web preview: ${preview.origin}`);
  } catch (error) { console.log(`Web preview needs attention: ${error instanceof Error ? error.message : error}`); }
}
async function showReadiness(): Promise<void> {
  const report = await api(`/setup?cwd=${encodeURIComponent(process.cwd())}`);
  if (process.argv.includes('--json')) { console.log(JSON.stringify(report, null, 2)); return; }
  for (const check of report.checks) console.log(`${check.ok ? '✓' : '○'} ${check.name}: ${check.detail}`);
  console.log(report.ready ? 'Project checks passed. Keep the linked chat and Avec running.' : 'Setup is not yet verified end to end. Complete the checks above, then run avec doctor again.');
}

const [command = 'open'] = process.argv.slice(2);
try {
  switch (command) {
    case 'open': {
      const started = await ensureDaemon();
      const agent = process.argv.includes('--codex') ? 'codex' : 'claude';
      const res = await fetch(`${base}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: process.cwd(), agent }) });
      const body = (await res.json()) as Lane & { error?: string };
      if (!res.ok) throw new Error(body.error ?? 'Could not register this folder.');
      console.log(`${started ? 'Started the daemon. ' : ''}Lane "${body.title}" on branch ${body.branch}.`);
      const url = `${base}/?local&project=${encodeURIComponent(body.id)}`;
      await startProjectWeb(body);
      console.log(`Canvas: ${url}`);
      if (!process.argv.includes('--no-browser')) spawn('open', [url], { stdio: 'ignore' }).on('error', () => {});
      console.log(`Claude Code: start it here with  claude --plugin-dir "${pluginDir}"`);
      console.log('Codex: use its circle in the canvas to link your Codex app chat. Install the plugin with avec setup codex.');
      break;
    }
    case 'setup': {
      const agent = process.argv[3] ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude');
      if (!['claude', 'codex'].includes(agent)) throw new Error('Usage: avec setup [claude|codex]');
      await ensureDaemon();
      const lane = await api('/lanes', { cwd: process.cwd(), agent });
      await startProjectWeb(lane);
      const root = join(here, '..', '..', '..');
      if (agent === 'codex') {
        for (const args of [['plugin', 'marketplace', 'add', root], ['plugin', 'add', 'avec@avec-local']]) {
          const result = spawnSync(process.execPath, [codexCLI(), ...args], { stdio: 'inherit' });
          if (result.status !== 0) throw new Error('Codex plugin installation did not finish. Run setup again to repair it.');
        }
        if (process.env.CODEX_THREAD_ID) await api('/connect', { cwd: process.cwd(), thread: process.env.CODEX_THREAD_ID });
        console.log('Installed for Codex. Review Avec’s hooks in Codex. If tools are missing in this chat, use avec context/reply now; reload or open a new chat to load the plugin.');
      } else {
        const result = spawnSync('claude', ['plugin', 'install', 'avec', '--marketplace', root], { stdio: 'inherit' });
        if (result.status !== 0) throw new Error('Claude plugin installation did not finish. Install Claude Code, then run setup again.');
        console.log('Installed for Claude. Type /reload-plugins directly in Claude, then /avec-connect. Plugin MCP tools may need a new chat; avec context/reply work immediately.');
      }
      console.log(`Canvas: ${base}/?local&project=${encodeURIComponent(lane.id)}`);
      await showReadiness();
      break;
    }
    case 'connect': {
      await ensureDaemon();
      if (process.argv[3] === 'claude') { console.log('In the Claude chat you want to use, type /avec-connect.'); break; }
      const thread = process.argv[4] ?? process.env.CODEX_THREAD_ID;
      if (!thread) throw new Error('Run avec connect codex from your Codex chat, or pass its chat ID.');
      await api('/connect', { cwd: process.cwd(), thread: thread.replace(/^codex:\/\/threads\//, '') });
      console.log('Connected this project to your Codex chat.');
      break;
    }
    case 'context': {
      const thread = process.argv[3];
      if (!thread) throw new Error('Usage: avec context <thread> [--agent claude|codex]');
      const agent = option('--agent') ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude');
      const session = process.env.CODEX_THREAD_ID && agent === 'codex' ? `codex:${process.env.CODEX_THREAD_ID}` : undefined;
      console.log(JSON.stringify(await api(`/tools/context?thread=${encodeURIComponent(thread)}&agent=${agent}${session ? `&session=${encodeURIComponent(session)}` : ''}`), null, 2));
      break;
    }
    case 'reply': {
      const thread = process.argv[3], receipt = option('--receipt'), text = option('--text');
      if (!thread || !receipt || !text) throw new Error('Usage: avec reply <thread> --receipt <receipt> --status done|partly|not_done|question --text "One line" [--agent claude|codex]');
      const agent = option('--agent') ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude');
      console.log(JSON.stringify(await api('/tools/reply', { thread, receipt, text, status: option('--status') ?? 'done', agent, ...(process.env.CODEX_THREAD_ID && agent === 'codex' ? { session: `codex:${process.env.CODEX_THREAD_ID}` } : {}) })));
      break;
    }
    case 'pause':
    case 'resume': {
      await api('/delivery', { cwd: process.cwd(), action: command, agent: process.argv[3] ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude') });
      console.log(command === 'pause' ? 'Canvas delivery paused. Work already in your chat can be stopped there.' : 'Canvas delivery resumed. Unfinished work stays in its original chat.');
      break;
    }
    case 'codex': {
      const result = spawnSync(process.execPath, [codexCLI(), ...process.argv.slice(3)], { stdio: 'inherit', env: { ...process.env, AVEC_DAEMON: base, AVEC_AGENT: 'codex' } });
      process.exitCode = result.status ?? 1;
      break;
    }
    case 'doctor': {
      if (!process.argv.includes('--json')) console.log(`Avec Codex runtime: ${CODEX_VERSION} (pinned)`);
      if (!await health()) throw new Error('Avec is not running. Run avec setup in your app checkout.');
      await showReadiness();
      break;
    }
    case 'daemon': {
      const daemon = await startDaemon({ port });
      writeFileSync(pidFile, String(process.pid));
      console.log(`${new Date().toISOString()} avec daemon on ${base}, data in ${daemon.store.dir}`);
      for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.on(signal, () => void daemon.close().then(() => { rmSync(pidFile, { force: true }); process.exit(0); }));
      }
      break;
    }
    case 'web': {
      if (process.argv[3] === 'install') { const { prepareBrowser } = await import('../../daemon/src/capture/web.ts'); await prepareBrowser(); console.log('Web snapshot browser ready.'); break; }
      await ensureDaemon();
      const lane = await api('/lanes', { cwd: process.cwd() });
      const action = process.argv[3] ?? 'status';
      if (!['start', 'stop', 'status', 'discover'].includes(action)) throw Error('Usage: avec web start|stop|status|discover|install');
      console.log(JSON.stringify(await api(`/projects/${lane.id}/web${action === 'status' ? '' : '/' + action}`, action === 'status' ? undefined : {}), null, 2));
      break;
    }
    case 'capture': {
      // avec capture <simulator UDID>: build this lane's app, walk the map's flows, add the stills to the canvas.
      const device = process.argv[3] ?? process.env.AVEC_SIMULATOR ?? '';
      await ensureDaemon();
      // A capture of a whole app takes minutes, and `fetch` gives up on an answer after five. So: a plain request.
      const sent = JSON.stringify({ cwd: process.cwd(), device, ...(process.argv.includes('--web') ? { runtime: 'web' } : {}) });
      const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = request(`${base}/capture`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(sent) } }, (res) => {
          let text = '';
          res.setEncoding('utf8').on('data', (chunk) => (text += chunk)).on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        });
        req.on('error', reject).end(sent);
      });
      const body = JSON.parse(text) as { frames?: number; problems?: string[]; seconds?: number; error?: string };
      if (status !== 200) throw new Error(body.error ?? 'The capture failed.');
      console.log(`${body.frames} stills captured in ${body.seconds} s.`);
      for (const problem of body.problems ?? []) console.log(`Problem: ${problem}`);
      break;
    }
    case 'share': {
      await ensureDaemon();
      const sharingLane = await api('/lanes', { cwd: process.cwd() }) as Lane;
      // avec share [address]: link this Mac to a shared canvas. Its owner agrees in a signed-in browser;
      // this Mac is then handed a secret of its own, kept in the daemon's folder and readable only by them.
      const rooms = (process.argv[3] ?? process.env.AVEC_ROOMS ?? 'https://avec.dev').replace(/\/+$/, '');
      const ask = async (path: string, sent: unknown) => fetch(`${rooms}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sent), signal: AbortSignal.timeout(15_000) });
      const started = await ask('/api/link/start', { name: hostname().replace(/\.local$/, '') });
      if (!started.ok) throw new Error(`${rooms} did not answer (${started.status}).`);
      const link = (await started.json()) as { device: string; user: string; url: string; expires: number };
      console.log(`Open this in a browser where you are signed in, and choose the canvas to share:\n  ${link.url}\nWaiting for you to agree…`);
      if (!process.env.AVEC_NO_OPEN) spawn('open', [link.url], { stdio: 'ignore', detached: true }).unref();
      let linked: { host: string; token: string; canvas: string; owner: { name: string } } | undefined;
      while (!linked && Date.now() < link.expires) {
        await new Promise((r) => setTimeout(r, 2000));
        const answer = await ask('/api/link/collect', { device: link.device });
        if (answer.status === 200) linked = (await answer.json()) as typeof linked;
        else if (answer.status !== 202) throw new Error('The link ran out or was used. Run `avec share` again.');
      }
      if (!linked) throw new Error('Nobody agreed in time. Run `avec share` again.');
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'share.json'), JSON.stringify({ laneId: sharingLane.id, url: rooms, canvasId: linked.canvas, host: linked.host, token: linked.token }, null, 2), { mode: 0o600 });
      chmodSync(join(home, 'share.json'), 0o600);
      // The daemon reads this when it starts.
      if (existsSync(pidFile)) {
        try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGTERM'); } catch { /* Not running. */ }
        await new Promise((r) => setTimeout(r, 800));
      }
      await ensureDaemon();
      console.log(`This Mac now shares its lanes as ${linked.owner.name}:\n  ${rooms}/c/${linked.canvas}`);
      break;
    }
    case 'pull': {
      // avec pull [lane] [simulator UDID]: run another lane's newest build in a simulator here, with no build on this Mac.
      await ensureDaemon();
      const { builds } = (await (await fetch(`${base}/builds`)).json()) as { builds: { lane: string; title?: string; mine: boolean; trusted: boolean; bytes: number }[] };
      const others = builds.filter((b) => !b.mine);
      const wanted = process.argv[3];
      const pick = wanted ? others.find((b) => b.lane === wanted || b.title === wanted) : others.length === 1 ? others[0] : undefined;
      if (!pick) {
        console.log(others.length ? `Which lane?\n${others.map((b) => `  avec pull ${b.title ?? b.lane}`).join('\n')}` : 'No lane on another Mac has a build to pull yet.');
        break;
      }
      let trust = pick.trusted;
      if (!trust) {
        // The one question this command asks: it is about running someone else's code here.
        process.stdout.write(`"${pick.title ?? pick.lane}" was built on another person's Mac. Running it runs their code on this Mac, in the simulator, with no sandbox.\nRun builds from them? [y/N] `);
        const answer = await new Promise<string>((resolve) => process.stdin.once('data', (d) => resolve(String(d).trim().toLowerCase())));
        process.stdin.pause();
        if (answer !== 'y' && answer !== 'yes') { console.log('Not run.'); break; }
        trust = true;
      }
      const res = await fetch(`${base}/pull`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lane: pick.lane, trust, ...(process.argv[4] ? { device: process.argv[4] } : {}) }) });
      const answer = (await res.json()) as { running?: string; seconds?: number; error?: string };
      if (!res.ok) throw new Error(answer.error ?? 'The build could not be run.');
      console.log(`Running ${answer.running} after ${answer.seconds} s.`);
      break;
    }
    case 'unshare': {
      rmSync(join(home, 'share.json'), { force: true });
      if (existsSync(pidFile)) {
        try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGTERM'); } catch { /* Not running. */ }
        await new Promise((r) => setTimeout(r, 800));
        await ensureDaemon();
      }
      console.log('This Mac no longer shares its lanes. What it already sent stays in the room.');
      break;
    }
    case 'status': {
      const state = await health();
      console.log(state ? `Running on ${base}: ${state.lanes} lane${state.lanes === 1 ? '' : 's'}, ${state.seq} log entries. ${state.listening ? 'An agent is listening for comments.' : 'No agent is listening: open Claude Code in the lane to pick up comments.'}` : 'Not running.');
      const stills = state ? ((await fetch(`${base}/stills`, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : undefined), () => undefined)) as { stills: number; tiles: number; bytes: number; files: number; keepDays: number | null; old: { stills: number; bytes: number } } | undefined) : undefined;
      if (stills) {
        const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
        console.log(`Stills: ${stills.stills} kept as ${stills.tiles} shared tiles, ${mb(stills.bytes)}.${stills.files ? ` ${stills.files} still to move over.` : ''}`);
        if (stills.old.stills) console.log(stills.keepDays ? `Stills older than ${stills.keepDays} days that nothing shows any more are cleared daily; ${stills.old.stills} are waiting (${mb(stills.old.bytes)}).` : `${stills.old.stills} stills are older than 30 days and shown nowhere; clearing them would free ${mb(stills.old.bytes)}. To clear such stills daily, set "keepStillsDays": 30 in settings.json.`);
      }
      break;
    }
    case 'stop': {
      if (!existsSync(pidFile)) { console.log('Not running.'); break; }
      process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGTERM');
      console.log('Stopped.');
      break;
    }
    default:
      console.log('Web: avec web start|stop|status (routes and sizes live in .avec/map.json)\nSetup: avec setup [claude|codex] | avec connect codex | avec doctor [--json] | avec context <thread> | avec reply <thread> | avec pause|resume [claude|codex]');
      console.log('Usage: avec [open | capture <simulator UDID> | share [address] | unshare | status | stop | daemon]\n  open    (default) start the daemon if needed and make this checkout a lane\n  web     start|stop|status the project’s live web preview; install prepares its snapshot browser\n  capture [--web] save web snapshots, or build the app, walk the flows of the screen map in that simulator, add the stills\n  share   link this Mac to a shared canvas; you agree in a signed-in browser\n  unshare stop sharing from this Mac\n  status  show whether the daemon runs\n  stop    stop the daemon\n  daemon  run the daemon in the foreground');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
