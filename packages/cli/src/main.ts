#!/usr/bin/env node
// The `avec` command. Run it in an app's checkout: it starts the daemon if needed and makes the checkout a lane.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { avecHome, defaultPort, startDaemon } from '@avec/daemon';
import type { Lane } from '@avec/protocol';

const port = Number(process.env.AVEC_PORT) || defaultPort;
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

const [command = 'open'] = process.argv.slice(2);
try {
  switch (command) {
    case 'open': {
      const started = await ensureDaemon();
      const res = await fetch(`${base}/lanes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: process.cwd() }) });
      const body = (await res.json()) as Lane & { error?: string };
      if (!res.ok) throw new Error(body.error ?? 'Could not register this folder.');
      console.log(`${started ? 'Started the daemon. ' : ''}Lane "${body.title}" on branch ${body.branch}.`);
      console.log(`Canvas: ${base}`);
      console.log(`Claude Code: start it here with  claude --plugin-dir "${pluginDir}"`);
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
    case 'capture': {
      // avec capture <simulator UDID>: build this lane's app, walk the map's flows, add the stills to the canvas.
      const device = process.argv[3] ?? process.env.AVEC_SIMULATOR ?? '';
      await ensureDaemon();
      // A capture of a whole app takes minutes, and `fetch` gives up on an answer after five. So: a plain request.
      const sent = JSON.stringify({ cwd: process.cwd(), device });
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
      writeFileSync(join(home, 'share.json'), JSON.stringify({ url: rooms, canvasId: linked.canvas, host: linked.host, token: linked.token }, null, 2), { mode: 0o600 });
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
      console.log('Usage: avec [open | capture <simulator UDID> | share [address] | unshare | status | stop | daemon]\n  open    (default) start the daemon if needed and make this checkout a lane\n  capture build the app, walk the flows of the screen map in that simulator, add the stills\n  share   link this Mac to a shared canvas; you agree in a signed-in browser\n  unshare stop sharing from this Mac\n  status  show whether the daemon runs\n  stop    stop the daemon\n  daemon  run the daemon in the foreground');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
