#!/usr/bin/env node
// The `avec` command. Run it in an app's checkout: it starts the daemon if needed and makes the checkout a lane.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { avecHome, defaultPort, startDaemon } from '@avec/daemon';
import type { Lane } from '@avec/protocol';

const port = Number(process.env.AVEC_PORT) || defaultPort;
const base = `http://127.0.0.1:${port}`;
const home = avecHome();
const pidFile = join(home, 'daemon.pid');
const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(here, '..', '..', 'plugin');

const health = async (): Promise<{ seq: number; lanes: number } | undefined> => {
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? ((await res.json()) as { seq: number; lanes: number }) : undefined;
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
      const res = await fetch(`${base}/capture`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: process.cwd(), device }) });
      const body = (await res.json()) as { frames?: number; problems?: string[]; seconds?: number; error?: string };
      if (!res.ok) throw new Error(body.error ?? 'The capture failed.');
      console.log(`${body.frames} stills captured in ${body.seconds} s.`);
      for (const problem of body.problems ?? []) console.log(`Problem: ${problem}`);
      break;
    }
    case 'status': {
      const state = await health();
      console.log(state ? `Running on ${base}: ${state.lanes} lane${state.lanes === 1 ? '' : 's'}, ${state.seq} log entries.` : 'Not running.');
      break;
    }
    case 'stop': {
      if (!existsSync(pidFile)) { console.log('Not running.'); break; }
      process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGTERM');
      console.log('Stopped.');
      break;
    }
    default:
      console.log('Usage: avec [open | capture <simulator UDID> | status | stop | daemon]\n  open    (default) start the daemon if needed and make this checkout a lane\n  capture build the app, walk the flows of the screen map in that simulator, add the stills\n  status  show whether the daemon runs\n  stop    stop the daemon\n  daemon  run the daemon in the foreground');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
