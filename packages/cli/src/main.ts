#!/usr/bin/env node
// The `avec` command. Run it in an app's checkout: it starts the daemon if needed and makes the checkout a lane.
import './node-version.ts';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { logEvents, redactReport } from './report.ts';
import { dirname, join, resolve } from 'node:path';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { avecHome, defaultPort, downloadRelease, freshUpdateLine, latestRelease, newer, notHereLine, OWNER_HEADER, readOwnerKey, sourceAdvice, startDaemon, thisInstall, updateLine } from '@avec/daemon';
import type { Lane } from '@avec/protocol';
import { CODEX_VERSION } from '../../daemon/src/codex/rpc.ts';
import { claudePluginInstalled, claudePluginVersion, codexPluginInstalled, installedPluginCopies, pinPluginNode, stableNode } from './plugin-node.ts';
import { hold, held, lockDaemon, release as releaseHold } from './hold.ts';
import { setAutoUpdate } from '../../daemon/src/update.ts';
import { timingLines } from '../../daemon/src/timings.ts';
import { RELEASE_PUBLIC_KEY } from '../../daemon/src/release-key.ts';
import { adoptPrevious, swapReleases } from './release-links.ts';
import { agentSpecFor, clearRestarts, installLaunchAgent, launchAgentCurrent, launchAgentFile, launchAgentServes, loadLaunchAgent, pauseBeforeRestart, removeLaunchAgent, removeOldLaunchAgent, runByLaunchd, unloadLaunchAgent, type AgentSpec } from './launch-agent.ts';
import { codexReady } from '../../daemon/src/codex/fetch.ts';

/** The same line the daemon says wherever a new project's gate is met. */
const FIRST_BUILD_WAITS = 'Its first build waits for your yes on the canvas, in your own browser.';
const port = Number(process.env.AVEC_PORT ?? (process.env.AVEC_DAEMON ? new URL(process.env.AVEC_DAEMON).port : undefined)) || defaultPort;
const base = `http://127.0.0.1:${port}`;
const home = avecHome();
const pidFile = join(home, 'daemon.pid');
const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(here, '..', '..', 'plugin');

type Health = { seq: number; lanes: number; listening?: number; timings?: Parameters<typeof timingLines>[0]; pid?: number; keptAlive?: boolean; update?: { available?: boolean; latest?: string; notHere?: boolean; arch?: string } };
const health = async (): Promise<Health | undefined> => {
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? ((await res.json()) as Health) : undefined;
  } catch {
    return undefined;
  }
};
/**
 * Waits for a daemon's process to be gone, not only its server: it holds `daemon.lock` until it exits, and a daemon
 * started before then (launchd's, right after a stop) would find the lock held and leave.
 */
const exited = async (pid: number | undefined, ms = 10_000): Promise<boolean> => {
  if (!pid) return true;
  const until = Date.now() + ms;
  for (;;) {
    try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true; }
    if (Date.now() > until) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
};
/** How long a start waits for Avec to answer: it ends sooner when it does, or when the daemon started exits. */
const START_WAIT_MS = 60_000;
/**
 * Waits until Avec answers (`up`) or stops answering, for at most `ms`, or until `gone` says there is nothing left to
 * wait on (the daemon it started exited). A daemon from source on a busy Mac can take many seconds to start, so the
 * limit is generous and the wait ends as soon as the answer is in.
 */
const waitFor = async (up: boolean, ms: number, gone: () => boolean = () => false): Promise<boolean> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    if (!!(await health()) === up) return true;
    if (gone()) return !!(await health()) === up;
  }
  return false;
};

/** The daemon gets a clean environment: nothing of the agent shell `avec` may have been run from. */
function daemonEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    // XPC_SERVICE_NAME: launchd's name for the daemon that ran this, never passed to one started by hand.
    if (name === 'XPC_SERVICE_NAME' || name === 'CLAUDECODE' || name === 'AVEC_SESSION' || name === 'CODEX_THREAD_ID' || name.startsWith('CLAUDE_CODE_') || name.startsWith('CODEX_')) continue;
    env[name] = value;
  }
  return env;
}

async function ensureDaemon(): Promise<boolean> {
  // Any command that starts Avec on purpose lifts a stop; an update's hold stays until the update ends.
  if (held(home) === 'stopped') releaseHold(home);
  if (await health()) return false;
  mkdirSync(home, { recursive: true });
  // With the LaunchAgent installed, launchd runs the daemon, so a crash restarts it.
  if (launchAgentServes(home, port) && loadLaunchAgent({ home, port }) && await waitFor(true, START_WAIT_MS)) return true;
  const log = openSync(join(home, 'daemon.log'), 'a');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'daemon'], { detached: true, stdio: ['ignore', log, log], env: daemonEnv() });
  child.unref();
  let exited = false;
  child.once('exit', () => { exited = true; });
  if (await waitFor(true, START_WAIT_MS, () => exited)) return true;
  throw new Error(`Avec did not start. See ${join(home, 'daemon.log')}.`);
}

/** Stops the daemon: by asking it, or else by its pid, but only when that pid is the daemon that answers. */
/**
 * Stops Avec. `forUpdate`: an update or rollback asked by hand, so Avec notes the previews that run, for the version
 * that starts next to start them again, as after an update it makes by itself. Asked by hand, it stops even when busy.
 */
async function stopDaemon(forUpdate = false): Promise<'stopped' | 'not running'> {
  // launchd starts a crashed daemon again, not one that stopped cleanly. A stop by hand unloads it too; for an update
  // it stays loaded, and the new version's start asks launchd to run it again.
  const unload = () => { if (!forUpdate && launchAgentServes(home, port)) unloadLaunchAgent({ home, port }); };
  const running = await health();
  if (!running) {
    unload();
    rmSync(pidFile, { force: true });
    return 'not running';
  }
  try {
    const res = await fetch(`${base}/stop`, { method: 'POST', headers: { ...ownerHeaders(), 'content-type': 'application/json' }, body: JSON.stringify(forUpdate ? { reason: 'update', now: true } : {}), signal: AbortSignal.timeout(5000) });
    if (res.ok && await waitFor(false, 10_000) && await exited(running.pid)) { unload(); return 'stopped'; }
  } catch { /* Fall back to the pid. */ }
  let pid: number | undefined;
  try { pid = Number(readFileSync(pidFile, 'utf8').trim()) || undefined; } catch { pid = undefined; }
  if (pid && running.pid === pid) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* Gone already. */ }
    if (await waitFor(false, 10_000) && await exited(pid)) { unload(); return 'stopped'; }
  }
  unload();
  if (!(await health())) return 'stopped';
  throw new Error('Avec is running but did not stop. Run avec open to check it is this Avec, or quit it from Activity Monitor.');
}

const option = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
/** The owner key, sent on every route: agent routes take it as well as the agent key. */
const ownerHeaders = (): Record<string, string> => {
  const key = readOwnerKey(home);
  return key ? { [OWNER_HEADER]: key } : {};
};
/** The agent session this command runs in: a reply must name one the daemon knows in the thread's lane. */
const agentSession = (agent: string): string | undefined =>
  agent === 'codex' ? (process.env.CODEX_THREAD_ID ? `codex:${process.env.CODEX_THREAD_ID}` : undefined) : process.env.AVEC_SESSION ?? process.env.CLAUDE_CODE_SESSION_ID;
async function api(path: string, body?: object): Promise<any> {
  const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...ownerHeaders() };
  const response = await fetch(`${base}${path}`, { ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), headers, signal: AbortSignal.timeout(90_000) });
  const result = await response.json() as any;
  if (!response.ok) throw new Error(result.error ?? result.reason ?? `Avec answered ${response.status}.`);
  return result;
}
/** The canvas, through a link that gives this browser the owner's cookie: its code works once, for a minute. */
async function canvasLink(laneId: string, role: 'owner' | 'viewer' = 'owner'): Promise<string> {
  const to = `/?local&project=${encodeURIComponent(laneId)}`;
  try {
    const { code } = await api('/open/code', { role }) as { code?: unknown };
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(code)) throw new Error('No code.');
    return `${base}/open?code=${code}&to=${encodeURIComponent(to)}`;
  } catch {
    return `${base}${to}`; // An older daemon: the page asks for the owner as before.
  }
}
/** What the LaunchAgent runs: see agentSpecFor. */
const agentSpec = (): AgentSpec => agentSpecFor(thisInstall(), { node: stableNode(), script: fileURLToPath(import.meta.url) }, { home, port, path: process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin' });
/** Installs the LaunchAgent, or brings it up to date; a daemon started by hand gives way to the one launchd runs. */
async function keepAlive(): Promise<boolean> {
  const spec = agentSpec();
  const running = await health();
  const byHand = !!running && !running.keptAlive;
  if (launchAgentCurrent(spec) && !byHand && !removeOldLaunchAgent(spec)) return false;
  if (byHand) await stopDaemon();
  installLaunchAgent(spec);
  return true;
}
async function confirm(question: string, yes: boolean): Promise<boolean> {
  if (!process.stdin.isTTY) return yes;
  process.stdout.write(`${question} ${yes ? '[Y/n]' : '[y/N]'} `);
  const answer = await new Promise<string>((done) => process.stdin.once('data', (d) => done(String(d).trim().toLowerCase())));
  process.stdin.pause();
  return answer === '' ? yes : answer === 'y' || answer === 'yes';
}
async function startProjectWeb(lane: Lane): Promise<void> {
  if (!(lane.platforms ?? [lane.platform]).includes('web')) return;
  try {
    const preview = await api(`/projects/${lane.id}/web/start`, {});
    console.log(`Web preview: ${preview.origin}`);
  } catch (error) { console.log(`Web preview needs attention: ${error instanceof Error ? error.message : error}`); }
}
/**
 * The simulator for this checkout when none is named: the one its last capture used, else the one that is booted.
 * Web lanes need none; the daemon says so if an iOS lane is left without one.
 */
async function chosenSimulator(): Promise<string> {
  const lane = (await api('/lanes', { cwd: process.cwd() })) as Lane;
  if (lane.platform === 'web') return '';
  try {
    const stored = (JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as { devices?: Record<string, string> }).devices?.[lane.id];
    if (stored) return stored;
  } catch { /* No settings yet. */ }
  const listed = spawnSync('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], { encoding: 'utf8' });
  const booted = Object.values((JSON.parse(listed.stdout || '{}') as { devices?: Record<string, { udid: string; state: string }[]> }).devices ?? {}).flat().find((d) => d.state === 'Booted');
  if (!booted) throw new Error('No simulator is booted. Open Simulator and boot one, or run avec capture <simulator-id>.');
  console.log(`Using the booted simulator ${booted.udid}.`);
  return booted.udid;
}

/** One line when the daemon has seen a newer Avec (or one not out for this kind of Mac yet). */
const cachedNewer = (state: Health | undefined): string | undefined =>
  typeof state?.update?.latest !== 'string' ? undefined
    : state.update.available ? updateLine(state.update.latest)
    : state.update.notHere ? notHereLine(state.update.latest, state.update.arch)
    : undefined;
/** The same, asked of GitHub afresh (a few seconds at most), the daemon's answer when it does not answer. */
const newerAvec = (state: Health | undefined): Promise<string | undefined> => freshUpdateLine(cachedNewer(state));
/**
 * The last check of `avec doctor`: Avec pings this checkout's linked Claude chat down its open stream and waits for
 * the answer. Undefined where the daemon is older or the folder is no lane.
 */
async function chatRoundTrip(): Promise<{ answered: boolean; ms?: number } | 'older' | 'failed'> {
  try {
    const res = await fetch(`${base}/native/ping`, { method: 'POST', headers: { ...ownerHeaders(), 'content-type': 'application/json' }, body: JSON.stringify({ cwd: process.cwd() }), signal: AbortSignal.timeout(20_000) });
    // An Avec older than the check has no such route; it takes it for one it does not know.
    if (res.status === 404 || res.status === 405) return 'older';
    const answer = await res.json() as { answered?: unknown; ms?: unknown };
    return typeof answer.answered === 'boolean' ? { answered: answer.answered, ...(typeof answer.ms === 'number' ? { ms: answer.ms } : {}) } : 'failed';
  } catch { return 'failed'; }
}
async function showReadiness(roundTrip = false): Promise<void> {
  const report = await api(`/setup?cwd=${encodeURIComponent(process.cwd())}`);
  const chat = roundTrip ? await chatRoundTrip() : undefined;
  if (process.argv.includes('--json')) { console.log(JSON.stringify({ ...report, ...(roundTrip ? { chat } : {}) }, null, 2)); return; }
  for (const check of report.checks) console.log(`${check.ok ? '✓' : '○'} ${check.name}: ${check.detail}`);
  if (roundTrip) {
    console.log(chat === 'older' ? '○ Claude chat: not checked: this Avec is too old for the check. Run avec update.'
      : chat === 'failed' ? '○ Claude chat: could not be checked. Run avec doctor again.'
      : chat?.answered ? `✓ Claude chat: answered Avec in ${chat.ms} ms`
      : '○ Claude chat: no linked chat answered within 10 s. Open a Claude chat in this project and send it a message.');
  }
  // A warning, never a failure.
  const update = await newerAvec(await health());
  if (update) console.log(`○ ${update}`);
  const answered = typeof chat === 'object' && chat.answered;
  if (report.ready && (answered || !roundTrip)) console.log(roundTrip ? 'Working: the canvas and the linked Claude chat reach each other.' : 'Project checks passed.');
  else console.log(report.ready ? 'Not working yet: no Claude chat answered. Open one in this project and send it a message, then run avec doctor again.' : 'Not working yet. Do what the lines above say, then run avec doctor again.');
}

/**
 * `avec doctor --report`: one file to send when something is wrong. What runs where (versions), the project checks,
 * and the end of Avec's log as times and event names only, with key-shaped strings taken out and the home folder as ~.
 */
async function writeReport(): Promise<string> {
  const run = (cmd: string, args: string[]) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000 }); return (r.stdout || r.stderr || '').trim() || `(${cmd} did not answer)`; };
  const running = await health();
  let checks = 'Avec is not running.';
  if (running) try { checks = JSON.stringify(await api(`/setup?cwd=${encodeURIComponent(process.cwd())}`), null, 2); } catch (error) { checks = `The checks did not answer: ${error instanceof Error ? error.message : error}`; }
  let log = '';
  try { log = logEvents(readFileSync(join(home, 'daemon.log'), 'utf8').split('\n').slice(-300)); } catch { log = '(no daemon.log)'; }
  const text = [
    `Avec report, ${new Date().toISOString()}`,
    `Avec: ${thisInstall().version ?? 'from source'} · running: ${running ? `yes, pid ${running.pid ?? '?'}, ${running.lanes} projects` : 'no'}`,
    `macOS: ${run('/usr/bin/sw_vers', ['-productVersion'])} · Node: ${process.version} · git: ${run('/usr/bin/git', ['--version'])}`,
    `Claude Code: ${run('claude', ['--version'])} · Avec plugin: ${claudePluginVersion() ?? 'none listed by Claude Code'}, ${installedPluginCopies().length} copies on disk`,
    `Codex: ${CODEX_VERSION} pinned`,
    '', '## Project checks', checks,
    '', '## The end of Avec\'s log, as times and event names (none of its text)', log,
  ].join('\n');
  const clean = redactReport(text, homedir());
  // Outside the project, so it is never committed by mistake: a folder of its own in the temporary folder.
  const file = join(mkdtempSync(join(tmpdir(), 'avec-report-')), `avec-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`);
  writeFileSync(file, clean + '\n', { mode: 0o600 });
  return file;
}

/** One entry per command: how to call it and what it does. `--help` after a command prints its entry and runs nothing. */
const HELP: Record<string, string> = {
  open: 'avec open [--no-browser] [--no-start] [--view] [--codex]\n  Start Avec if needed, add this project and open its canvas with a link that works once, for a minute.\n  --no-start adds the project without starting its web preview, so none of its own commands run.\n  --view makes a link that shows the canvas and takes comments but cannot answer anything for you.',
  setup: 'avec setup [claude|codex] [--no-launch-agent] [--no-project]\n  Add this project, start Avec at login, and install the plugin for Claude Code or Codex.\n  --no-project does all but add a project, as the one-line install does.',
  start: 'avec start [--no-keep-alive]\n  Start Avec and have launchd keep it running: at login, and again if it stops unexpectedly. Also lifts an avec stop.\n  --no-keep-alive starts it once, without launchd.',
  stop: 'avec stop\n  Stop Avec. It stays off, even for open Claude chats, until avec start.',
  status: 'avec status\n  Say whether Avec is running.',
  capture: 'avec capture [simulator-id] [--web]\n  Build the app and take its screens, or save web pages, and add them to the canvas.\n  Without an id: the simulator this project used last, else the booted one.',
  picks: 'avec picks [restore <time>]\n  The takes picked into this project that Avec can take back, newest first.\n  restore puts the files a pick changed back as they were; it refuses if any of them changed since.',
  web: 'avec web start|stop|status|discover|install\n  The project\'s live web preview. install prepares the browser Avec takes snapshots with.',
  share: 'avec share [address]\n  Link this Mac to a shared canvas; you agree in a signed-in browser.',
  unshare: 'avec unshare\n  Stop sharing from this Mac.',
  pull: 'avec pull [project]\n  Run another person\'s build of a project in a simulator here.',
  devices: 'avec devices [--remove <id>]\n  The browsers that may approve for you on this Mac. Trust one from the canvas (avec open).',
  doctor: 'avec doctor [--json | --report]\n  Check this project\'s setup, then check that the linked Claude chat answers.\n  --report writes one file to send when something is wrong: versions, the checks and the end of Avec\'s log, with no keys.',
  update: 'avec update [--check | --off | --on]\n  Install the newest version after checking the download. Avec also does this by itself when nothing is running.\n  --check only reports. --off stops the updates it makes by itself; --on starts them again.',
  rollback: 'avec rollback\n  Go back to the version installed before this one.',
  connect: 'avec connect codex [chat-id] | avec connect claude\n  Link this project to a Codex chat. avec connect claude, run from inside a Claude chat, makes that chat the one comments reach.',
  context: 'avec context <thread> [--agent claude|codex]\n  Read a comment thread, as the plugin\'s tool does.',
  reply: 'avec reply <thread> --receipt <receipt> --status done|partly|not_done|question --text "One line" [--agent claude|codex]\n  Answer a comment thread, as the plugin\'s tool does.',
  pause: 'avec pause [claude|codex]\n  Hold canvas comments from reaching the chat.',
  resume: 'avec resume [claude|codex]\n  Let paused canvas comments reach the chat again.',
  'uninstall-agent': 'avec uninstall-agent\n  Stop starting Avec at login.',
  daemon: 'avec daemon\n  Run Avec in the foreground.',
  version: 'avec --version\n  Say which Avec this is.',
};
const [command = 'open'] = process.argv.slice(2);
// Which Avec this is, and how it was installed.
if (command === '--version' || command === '-v' || command === 'version') {
  const install = thisInstall();
  console.log(`Avec ${install.version ?? 'from source'}${install.kind === 'source' ? ` (from source, ${install.root})` : ''}`);
  process.exit(0);
}
const wantsHelp = process.argv.slice(2).some((a) => a === '--help' || a === '-h' || a === 'help');
if (wantsHelp) {
  const entry = HELP[command];
  console.log(entry ?? `Avec. Commands:\n${Object.values(HELP).map((h) => `  ${h.split('\n')[0]}`).join('\n')}\nAdd --help after a command for more.`);
  process.exit(0);
}
try {
  switch (command) {
    case 'open': {
      const started = await ensureDaemon();
      const agent = process.argv.includes('--codex') ? 'codex' : 'claude';
      const body = (await api('/lanes', { cwd: process.cwd(), agent })) as Lane;
      console.log(`${started ? 'Started Avec. ' : ''}Project "${body.title}" on branch ${body.branch}.`);
      // --no-start: register only. A project's map holds its own commands, so a checkout Avec has not seen before
      // runs none of them until its owner says yes (the Claude plugin's /avec asks).
      const waits = (body as Lane & { firstBuildWaits?: boolean }).firstBuildWaits === true;
      // A new project runs none of its own commands until its owner says yes on the canvas; this never says it for them.
      if (waits) console.log(FIRST_BUILD_WAITS);
      else if (!process.argv.includes('--no-start')) await startProjectWeb(body);
      // The link works once, for a minute, so it is asked for last, just before the browser opens it.
      // --view: a link for a pane Claude can drive. It shows the canvas and takes comments, and answers nothing for you.
      const url = await canvasLink(body.id, process.argv.includes('--view') ? 'viewer' : 'owner');
      console.log(`Canvas: ${url} (works once, for a minute)`);
      if (!process.argv.includes('--no-browser')) spawn('open', [url], { stdio: 'ignore' }).on('error', () => {});
      console.log(claudePluginInstalled() ? 'Claude Code: the Avec plugin is installed. A chat in this project links by itself.' : `Claude Code: run avec setup claude, or start it here with  claude --plugin-dir "${pluginDir}"`);
      console.log('Codex: use its circle in the canvas to link your Codex app chat. Install the plugin with avec setup codex.');
      const update = await newerAvec(await health());
      if (update) console.log(update);
      break;
    }
    case 'setup': {
      const agent = process.argv.slice(3).find((a) => !a.startsWith('--')) ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude');
      if (!['claude', 'codex'].includes(agent)) throw new Error('Usage: avec setup [claude|codex] [--no-launch-agent]');
      if (!process.argv.includes('--no-launch-agent') && await confirm('Keep Avec running at login?', true)) {
        // The daemon then runs under launchd. One started by hand gives way to it.
        if (held(home) === 'stopped') releaseHold(home);
        if (await keepAlive()) console.log(`Avec now starts at login and again if it stops unexpectedly (${launchAgentFile({ home, port })}). avec stop turns it off until avec start.`);
      }
      await ensureDaemon();
      // --no-project: the one-line install, run outside any checkout. Avec and the plugin only; /avec adds projects.
      const project = !process.argv.includes('--no-project');
      if (project) await startProjectWeb(await api('/lanes', { cwd: process.cwd(), agent }));
      if (agent === 'codex') {
        await installCodexPlugin();
        pinInstalledPlugin();
        if (process.env.CODEX_THREAD_ID) await api('/connect', { cwd: process.cwd(), thread: process.env.CODEX_THREAD_ID });
        console.log('Installed for Codex. Review Avec’s hooks in Codex. If tools are missing in this chat, use avec context/reply now; reload or open a new chat to load the plugin.');
      } else {
        installClaudePlugin();
        pinInstalledPlugin();
        console.log(`Installed the Avec plugin in Claude Code. To remove it: claude plugin uninstall avec@avec${project ? '. Open a Claude chat in this project: it links when you send it a message.' : ''}`);
      }
      if (!project) break; // The one-line install says the next step itself, once.
      console.log('Open the canvas with avec open.');
      await showReadiness();
      break;
    }
    case 'connect': {
      await ensureDaemon();
      if (process.argv[3] === 'claude') {
        // Run by the chat itself: Claude Code gives the commands it runs the chat's id. Without it, nothing is linked.
        if (!process.env.CLAUDE_CODE_SESSION_ID) throw new Error('Run avec connect claude from inside the Claude chat you want linked: ask the chat to run it.');
        const linked = await api('/connect/claude', { cwd: process.cwd(), session: process.env.CLAUDE_CODE_SESSION_ID }) as { lane: string; paused: boolean };
        console.log(`Linked ${linked.lane} to this Claude chat: comments reach it now.${linked.paused ? ' Comments are paused: avec resume lets them through.' : ''}`);
        break;
      }
      const thread = process.argv[4] ?? process.env.CODEX_THREAD_ID;
      if (!thread) throw new Error('Run avec connect codex from your Codex chat, or pass its chat ID.');
      await api('/connect', { cwd: process.cwd(), thread: thread.replace(/^codex:\/\/threads\//, '') });
      console.log('Linked this project to your Codex chat.');
      break;
    }
    case 'context': {
      const thread = process.argv[3];
      if (!thread) throw new Error('Usage: avec context <thread> [--agent claude|codex]');
      const agent = option('--agent') ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude');
      const session = agentSession(agent);
      console.log(JSON.stringify(await api(`/tools/context?thread=${encodeURIComponent(thread)}&agent=${agent}${session ? `&session=${encodeURIComponent(session)}` : ''}`), null, 2));
      break;
    }
    case 'reply': {
      const thread = process.argv[3], receipt = option('--receipt'), text = option('--text');
      if (!thread || !receipt || !text) throw new Error('Usage: avec reply <thread> --receipt <receipt> --status done|partly|not_done|question --text "One line" [--agent claude|codex]');
      const agent = option('--agent') ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude');
      console.log(JSON.stringify(await api('/tools/reply', { thread, receipt, text, status: option('--status') ?? 'done', agent, ...(agentSession(agent) ? { session: agentSession(agent) } : {}) })));
      break;
    }
    case 'pause':
    case 'resume': {
      await api('/delivery', { cwd: process.cwd(), action: command, agent: process.argv[3] ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude') });
      console.log(command === 'pause' ? 'Canvas delivery paused. Work already in your chat can be stopped there.' : 'Canvas delivery resumed. Unfinished work stays in its original chat.');
      break;
    }
    case 'codex': {
      const result = spawnSync(process.execPath, [await codexReady(), ...process.argv.slice(3)], { stdio: 'inherit', env: { ...process.env, AVEC_DAEMON: base, AVEC_AGENT: 'codex' } });
      process.exitCode = result.status ?? 1;
      break;
    }
    case 'doctor': {
      if (process.argv.includes('--report')) { console.log(`Wrote ${await writeReport()}. Send it to whoever helps you. It holds versions, the project checks, and the end of Avec’s log as times, event names and counts, none of the log’s own text; keys are taken out and your home folder is written as ~.`); break; }
      if (!process.argv.includes('--json')) console.log(`Avec Codex runtime: ${CODEX_VERSION} (pinned)`);
      if (!await health()) throw new Error('Avec is not running. Run avec start.');
      await showReadiness(true);
      break;
    }
    case 'daemon': {
      // Only this daemon's own pid file is removed: another may have written its own since.
      const done = () => {
        try { if (readFileSync(pidFile, 'utf8').trim() === String(process.pid)) rmSync(pidFile, { force: true }); } catch { /* Gone already. */ }
        clearRestarts(home);
        process.exit(0);
      };
      // The lock comes before anything is opened: of two daemons started at once, one opens the store, one leaves.
      mkdirSync(home, { recursive: true });
      // launchd starts a daemon that died again and again; each start after the third in ten minutes waits longer.
      if (runByLaunchd({ home, port })) await pauseBeforeRestart(home, (line) => console.log(`${new Date().toISOString()} ${line}`));
      const unlock = lockDaemon(home);
      if (!unlock) { console.log(`${new Date().toISOString()} another avec daemon is starting or running; this one leaves.`); break; }
      process.on('exit', unlock);
      const daemon = await startDaemon({ port, onStop: done });
      writeFileSync(pidFile, String(process.pid));
      // Where the plugin's hooks find this daemon: they read no environment, so a daemon on another port says so here.
      writeFileSync(join(home, 'address'), `http://127.0.0.1:${daemon.port}\n`, { mode: 0o600 });
      console.log(`${new Date().toISOString()} avec daemon on ${base}, data in ${daemon.store.dir}`);
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void daemon.close().then(done));
      break;
    }
    case 'start': {
      // --no-keep-alive: start it once, as the plugin does, without setting launchd up.
      if (held(home) === 'stopped') releaseHold(home);
      const kept = !process.argv.includes('--no-keep-alive') && await keepAlive();
      const started = await ensureDaemon() || kept;
      console.log(started ? `Avec is running on ${base}.` : `Avec was already running on ${base}.`);
      if (kept) console.log(`launchd now keeps it running: at login, and again if it stops unexpectedly (${launchAgentFile({ home, port })}). avec stop turns it off until avec start.`);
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
    case 'picks': {
      await ensureDaemon();
      const lane = await api('/lanes', { cwd: process.cwd() });
      if (process.argv[3] === 'restore') {
        const time = Number(process.argv[4]);
        if (!Number.isSafeInteger(time)) throw Error('Usage: avec picks restore <time>, with a time from avec picks.');
        await api(`/projects/${lane.id}/picks/restore`, { time });
        console.log('The files that pick changed are back as they were.');
        break;
      }
      if (process.argv[3] !== undefined) throw Error('Usage: avec picks [restore <time>]');
      const { picks } = await api(`/projects/${lane.id}/picks`) as { picks: { time: number; files: string[] }[] };
      if (!picks.length) console.log('No picks Avec can take back in this project.');
      for (const pick of picks) console.log(`${pick.time}  ${new Date(pick.time).toLocaleString()}  ${pick.files.length} file${pick.files.length === 1 ? '' : 's'}: ${pick.files.slice(0, 4).join(', ')}${pick.files.length > 4 ? ' …' : ''}`);
      break;
    }
    case 'capture': {
      // avec capture <simulator UDID>: build this lane's app, walk the map's flows, add the stills to the canvas.
      // --refresh: Avec's own simulator for the project is copied again from that one (shut it down first), with the
      // logins and permissions set up there since.
      await ensureDaemon();
      const given = process.argv.slice(3).find((a) => !a.startsWith('--')) ?? process.env.AVEC_SIMULATOR;
      const device = process.argv.includes('--web') ? '' : given ?? await chosenSimulator();
      // A capture of a whole app takes minutes, and `fetch` gives up on an answer after five. So: a plain request.
      const sent = JSON.stringify({ cwd: process.cwd(), device, ...(process.argv.includes('--web') ? { runtime: 'web' } : {}), ...(process.argv.includes('--refresh') ? { refresh: true } : {}) });
      const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = request(`${base}/capture`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(sent), ...ownerHeaders() } }, (res) => {
          let text = '';
          res.setEncoding('utf8').on('data', (chunk) => (text += chunk)).on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        });
        req.on('error', reject).end(sent);
      });
      const body = JSON.parse(text) as { frames?: number; problems?: string[]; seconds?: number; error?: string };
      if (status !== 200) throw new Error(body.error ?? 'The capture failed.');
      console.log(`${body.frames} screens taken in ${body.seconds} s.`);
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
      await stopDaemon();
      await ensureDaemon();
      console.log(`This Mac now shares its projects as ${linked.owner.name}:\n  ${rooms}/c/${linked.canvas}`);
      break;
    }
    case 'pull': {
      // avec pull [lane] [simulator UDID]: run another lane's newest build in a simulator here, with no build on this Mac.
      await ensureDaemon();
      const { builds } = (await api('/builds')) as { builds: { lane: string; title?: string; mine: boolean; versionId: string; warning?: string; bytes: number }[] };
      const others = builds.filter((b) => !b.mine);
      const wanted = process.argv[3];
      const pick = wanted ? others.find((b) => b.lane === wanted || b.title === wanted) : others.length === 1 ? others[0] : undefined;
      if (!pick) {
        console.log(others.length ? `Which project?\n${others.map((b) => `  avec pull ${b.title ?? b.lane}`).join('\n')}` : 'No project on another Mac has a build to pull yet.');
        break;
      }
      // The one question this command asks, about this build only: it runs someone else's code here, as you.
      if (!pick.mine) {
        console.log(`"${pick.title ?? pick.lane}" was built on another person's Mac. ${pick.warning ?? 'This runs their code on your Mac with your access.'}`);
        if (!process.stdin.isTTY || !await confirm(`Run this build (${pick.versionId})?`, false)) { console.log('Not run.'); break; }
      }
      const res = await fetch(`${base}/pull`, { method: 'POST', headers: { 'content-type': 'application/json', ...ownerHeaders() }, body: JSON.stringify({ lane: pick.lane, ...(pick.mine ? {} : { trust: pick.versionId }), ...(process.argv[4] ? { device: process.argv[4] } : {}) }) });
      const answer = (await res.json()) as { running?: string; seconds?: number; error?: string; needsTrust?: boolean };
      if (answer.needsTrust) throw new Error('A newer build arrived while you were asked. Run avec pull again to see it.');
      if (!res.ok) throw new Error(answer.error ?? 'The build could not be run.');
      console.log(`Running ${answer.running} after ${answer.seconds} s.`);
      break;
    }
    case 'devices': {
      // avec devices [--remove <id>]: browsers that may answer for you on this Mac from the shared canvas.
      await ensureDaemon();
      // Trusting takes a click in the canvas on this Mac: a key in a terminal is not enough (trust-asks.ts).
      if (process.argv.indexOf('--trust') > 0) {
        console.log('Trust a browser from the canvas on this Mac: run `avec open` and choose Trust this device on its notice.');
        break;
      }
      const flag = process.argv.indexOf('--remove') > 0 ? '--remove' : undefined;
      if (flag) {
        const id = process.argv[process.argv.indexOf(flag) + 1];
        if (!id) throw new Error(`Usage: avec devices ${flag} <id>`);
        await api(`/devices/${encodeURIComponent(id)}/remove`, {});
        console.log('No longer trusted. Answers from that browser no longer count on this Mac.');
        break;
      }
      const { devices } = (await api('/devices')) as { devices: { id: string; name: string; code: string; trusted: boolean; owner: boolean }[] };
      if (!devices.length) { console.log('No browser has offered itself yet. Open the shared canvas in your browser first.'); break; }
      for (const d of devices) console.log(`${d.trusted ? '✓' : '○'} ${d.name} · ${d.code}${d.owner ? '' : ' (someone else’s)'}  ${d.id}`);
      if (devices.some((d) => !d.trusted)) console.log('Trust one whose code matches what that browser shows from the canvas on this Mac (avec open).');
      break;
    }
    case 'unshare': {
      rmSync(join(home, 'share.json'), { force: true });
      if (await health()) {
        await stopDaemon();
        await ensureDaemon();
      }
      console.log('This Mac no longer shares its projects. What it already sent stays on avec.dev.');
      break;
    }
    case 'status': {
      const state = await health();
      console.log(state ? `Running on ${base}: ${state.lanes} project${state.lanes === 1 ? '' : 's'}. ${state.listening ? 'A chat is listening for comments.' : 'No chat is listening: open Claude Code in a project to pick up comments.'}` : 'Not running.');
      const agent = launchAgentServes(home, port);
      console.log(state?.keptAlive ? 'Kept running: launchd starts it at login and again if it stops unexpectedly.'
        : state ? `Not kept running${agent ? ': launchd is set up but this Avec was started by hand' : ''}. avec start hands it to launchd.`
        : agent ? `launchd is set to keep it running; if it is not back within a minute, see ${join(home, 'daemon.log')}.`
        : 'Not kept running. avec start runs it and has launchd keep it running.');
      const update = await newerAvec(state);
      if (update) console.log(update);
      for (const line of timingLines(state?.timings)) console.log(line);
      const stills = state ? ((await fetch(`${base}/stills`, { headers: ownerHeaders(), signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : undefined), () => undefined)) as { stills: number; tiles: number; bytes: number; files: number; keepDays: number | null; old: { stills: number; bytes: number }; git?: { bytes: number; repos: number } } | undefined) : undefined;
      if (stills) {
        const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
        console.log(`Screens: ${stills.stills} kept, ${mb(stills.bytes)}.${stills.files ? ` ${stills.files} still to move over.` : ''}`);
        if (stills.git?.repos) console.log(`Avec’s copies of your projects’ versions: ${mb(stills.git.bytes)} for ${stills.git.repos} project${stills.git.repos === 1 ? '' : 's'}. Each project keeps its last 50 versions and what a card, a take or a screen still needs; the rest is cleared every 6 hours.`);
        if (stills.old.stills) console.log(stills.keepDays ? `Screens older than ${stills.keepDays} days that nothing shows any more are cleared daily; ${stills.old.stills} are waiting (${mb(stills.old.bytes)}).` : `${stills.old.stills} screens are older than 30 days and shown nowhere; clearing them would free ${mb(stills.old.bytes)}. To clear such screens daily, set "keepStillsDays": 30 in settings.json.`);
      }
      break;
    }
    case 'update': {
      if (process.argv.includes('--off') || process.argv.includes('--on')) {
        mkdirSync(home, { recursive: true });
        const on = process.argv.includes('--on');
        setAutoUpdate(home, { on });
        console.log(on ? 'Avec updates itself again, at an idle moment. avec rollback goes back one version.' : 'Avec no longer updates itself. avec update installs a new version by hand; avec update --on turns it back on.');
        break;
      }
      if (process.argv.includes('--finish')) { await finishUpdate(); break; }
      await update(process.argv.includes('--check'));
      break;
    }
    case 'rollback': {
      await rollback();
      break;
    }
    case 'stop': {
      // A stop on purpose sticks: an open Claude chat does not start Avec again until avec start.
      mkdirSync(home, { recursive: true });
      hold(home, 'stopped');
      const was = await stopDaemon();
      // Off until avec start: nothing starts it at login either.
      removeLaunchAgent({ home, port });
      console.log(was === 'stopped' ? 'Stopped. Avec stays off until avec start.' : 'Not running. Avec stays off until avec start.');
      break;
    }
    case 'uninstall-agent': {
      console.log(removeLaunchAgent({ home, port }) ? 'Avec no longer starts at login, and is stopped. avec start --no-keep-alive runs it without launchd; avec start sets launchd up again.' : 'Avec was not set to start at login.');
      break;
    }
    default:
      console.log(`Avec. Commands:\n${Object.values(HELP).map((h) => `  ${h.split('\n')[0]}`).join('\n')}\nAdd --help after a command for more.`);
      if (command !== 'help') process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

/** Points the installed plugin copies at this Node, so hooks and tools work without Homebrew on PATH. */
function pinInstalledPlugin(): void {
  const node = agentSpec().node;
  for (const copy of installedPluginCopies()) pinPluginNode(copy, { claude: node, codex: node });
}

/** Where the plugin marketplaces point: a release's `current` link, which an update moves, or the checkout. */
function marketplaceRoot(): string {
  const install = thisInstall();
  return install.prefix ? join(install.prefix, 'current') : join(here, '..', '..', '..');
}

function installClaudePlugin(): void {
  const result = spawnSync('claude', ['plugin', 'install', 'avec', '--marketplace', marketplaceRoot()], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('The Claude plugin did not install. Install Claude Code, then run avec setup claude again.');
}

async function installCodexPlugin(): Promise<void> {
  const codexCLIPath = await codexReady();
  for (const args of [['plugin', 'marketplace', 'add', marketplaceRoot()], ['plugin', 'add', 'avec@avec-local']]) {
    const result = spawnSync(process.execPath, [codexCLIPath, ...args], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('Codex plugin installation did not finish. Run setup again to repair it.');
  }
}

/** `avec update`: download the newest release, check it, install it beside this one, then hand over to it. */
/**
 * `avec update`: by hand, or with `--auto [--to <version>]` as Avec starts it at an idle moment. The auto run installs
 * only a signed version, asks Avec to stop for the update (it refuses while a turn or a capture runs, and the run gives
 * up quietly to try again later), and goes back to the version before by itself if the new one does not start.
 */
async function update(checkOnly: boolean): Promise<void> {
  const auto = process.argv.includes('--auto'), to = option('--to');
  const say = (line: string) => { if (!auto) console.log(line); };
  const install = thisInstall();
  if (install.kind === 'source' && !checkOnly) { say(sourceAdvice(install.root)); return; }
  let release: Awaited<ReturnType<typeof latestRelease>>;
  try {
    release = await latestRelease(undefined, undefined, undefined, auto ? 10_000 : 5000);
  } catch (error) {
    // Offline: what the daemon last heard, said as that.
    const cached = checkOnly ? cachedNewer(await health()) : undefined;
    if (cached) { console.log(`GitHub did not answer, so this is what Avec last heard: ${cached}`); return; }
    throw new Error(`GitHub did not answer (${error instanceof Error ? error.message : error}). Try again when online.`);
  }
  if (!release || !newer(release.version, install.version)) { say(`Avec ${install.version} is the newest version.`); return; }
  if (to && release.version !== to) return; // Asked for one version; the newest is another: the next check decides.
  // Out, but with no download for this kind of Mac yet: said plainly, and nothing to install.
  if (install.kind === 'release' && !release.archive) { say(notHereLine(release.version)); return; }
  const notes = release.notes ? ` Notes: ${release.notes}` : '';
  if (checkOnly || install.kind === 'source') {
    console.log(`Avec ${release.version} is available (this is ${install.version}).${notes}`);
    console.log(install.kind === 'source' ? sourceAdvice(install.root) : 'Run `avec update` to install it.');
    return;
  }
  const script = join(install.root, 'scripts', 'install-release.sh');
  if (!existsSync(script)) throw new Error(`This install cannot update itself. Download Avec ${release.version} from ${release.notes ?? 'GitHub'} and install it by hand.`);
  const prefix = install.prefix!;
  const temp = mkdtempSync(join(tmpdir(), 'avec-update-'));
  // Held for the whole update, so no chat starts the old daemon halfway; what was there before comes back after.
  const before = held(home);
  hold(home, 'updating');
  try {
    say(`Downloading Avec ${release.version}…`);
    const archive = await downloadRelease(release, temp, undefined, undefined, { required: auto });
    // Said plainly: with no release key yet, the download was checked against its checksum, not its signature.
    if (!RELEASE_PUBLIC_KEY) say('Installing on the checksum alone: Avec has no release key yet, so who made this version is not checked.');
    // Checked against its checksum (and signature) above; install-release.sh checks the checksum again.
    const running = !!(await health());
    if (running) {
      if (auto) {
        // Checked again right before the switch: Avec refuses to stop for an update while something is running.
        const stopped = await fetch(`${base}/stop`, { method: 'POST', headers: { ...ownerHeaders(), 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'update' }), signal: AbortSignal.timeout(5000) }).catch(() => undefined);
        if (stopped?.status === 409) { setAutoUpdate(home, { tried: undefined }); return; }
        if (!stopped?.ok || !await waitFor(false, 10_000)) throw new Error('Avec did not stop for the update.');
      } else await stopDaemon(true);
    }
    const installed = spawnSync('/bin/sh', [script, archive, prefix], { stdio: ['ignore', 'ignore', 'inherit'] });
    if (installed.status !== 0) {
      if (running) await ensureDaemon();
      throw new Error('The new version did not install. Avec is unchanged.');
    }
    // The rest runs as the new version: its plugin, its daemon.
    const finish = spawnSync(join(prefix, 'bin', 'avec'), ['update', '--finish', '--from', install.version, ...(release.notes ? ['--notes', release.notes] : []), ...(running ? ['--start'] : [])], { stdio: auto ? 'ignore' : 'inherit', env: daemonEnv() });
    // A new version that does not answer within 20 s is rolled back from, by itself, and that is said.
    if (running && !(await waitFor(true, 20_000))) {
      const { from: failedDir } = swapReleases(prefix);
      // The version that did not start is removed, so `avec rollback` can never land on it.
      rmSync(join(prefix, 'previous'), { force: true });
      rmSync(failedDir, { recursive: true, force: true });
      setAutoUpdate(home, { failed: release.version });
      // The version before finishes as it does after any update: its own plugins pinned again, its daemon started.
      spawnSync(join(prefix, 'bin', 'avec'), ['update', '--finish', '--from', release.version, '--start'], { stdio: 'ignore', env: daemonEnv() });
      throw new Error(`Avec ${release.version} did not start, so Avec went back to ${install.version}.`);
    }
    setAutoUpdate(home, { failed: undefined });
    if (finish.status !== 0) throw new Error('Avec was updated, but its plugins need attention. Run avec doctor.');
  } finally {
    rmSync(temp, { recursive: true, force: true });
    if (before) hold(home, before); else releaseHold(home);
  }
}

/**
 * Back to the release before this one: the install keeps it as `previous`. Avec is held while the links swap, so no
 * chat starts the old daemon halfway, and the plugins are pinned again by the release that is now current.
 */
async function rollback(): Promise<void> {
  const install = thisInstall();
  if (install.kind !== 'release') { console.log(sourceAdvice(install.root)); return; }
  const prefix = install.prefix!;
  adoptPrevious(prefix); // An update by Avec 0.4.1 kept no `previous`: the release it left is still there.
  if (!existsSync(join(prefix, 'previous'))) throw new Error('There is no earlier version to go back to.');
  const before = held(home);
  hold(home, 'updating');
  try {
    const running = !!(await health());
    if (running) await stopDaemon(true);
    let back: string;
    try { ({ back } = swapReleases(prefix)); } catch (error) { if (running) await ensureDaemon(); throw error; }
    // A version rolled back from is not installed again by itself.
    setAutoUpdate(home, { tried: install.version });
    const finish = spawnSync(join(prefix, 'bin', 'avec'), ['update', '--finish', '--from', install.version, ...(running ? ['--start'] : [])], { stdio: 'inherit', env: daemonEnv() });
    if (finish.status !== 0) throw new Error('Avec went back a version, but its plugins need attention. Run avec doctor.');
    void back;
    console.log(`Avec will not update itself to ${install.version} again. avec update still installs it by hand, or a newer one when there is one.`);
  } finally {
    if (before) hold(home, before); else releaseHold(home);
  }
}

/** The second half of `avec update`, run by the new release: re-pin the plugins and start the daemon again. */
async function finishUpdate(): Promise<void> {
  const install = thisInstall(), from = option('--from');
  // Run by the new release after an older one installed it: Avec 0.4.1's installer keeps no `previous`.
  if (install.kind === 'release' && install.prefix && from) adoptPrevious(install.prefix, from);
  const root = marketplaceRoot();
  const problems: string[] = [];
  if (claudePluginInstalled()) {
    const claude = (...args: string[]) => spawnSync('claude', args, { stdio: ['ignore', 'ignore', 'inherit'] }).status === 0;
    claude('plugin', 'marketplace', 'update', 'avec');
    claude('plugin', 'update', 'avec@avec');
    // An install from an older Avec points its marketplace at that release's own folder: point it at `current`.
    if (claudePluginVersion() !== install.version) {
      claude('plugin', 'marketplace', 'remove', 'avec');
      if (!claude('plugin', 'install', 'avec', '--marketplace', root)) problems.push('The Claude plugin did not update. Run avec setup claude.');
    }
  }
  if (codexPluginInstalled()) {
    try {
      spawnSync(process.execPath, [await codexReady(), 'plugin', 'marketplace', 'remove', 'avec-local'], { stdio: 'ignore' });
      await installCodexPlugin();
    } catch { problems.push('The Codex plugin did not update. Run avec setup codex.'); }
  }
  pinInstalledPlugin();
  if (process.argv.includes('--start')) {
    try { await ensureDaemon(); } catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
  }
  const notes = option('--notes');
  const back = !!from && newer(from, install.version);
  console.log(back ? `Back on Avec ${install.version}.` : `Updated Avec ${from ? `${from} to ` : 'to '}${install.version}.${notes ? ` What changed: ${notes}` : ''}`);
  for (const problem of problems) console.log(problem);
  // Claude Code keeps an open chat on the plugin copy it started with (the docs: a copied plugin's hooks keep the old
  // path until /reload-plugins, which reloads hooks and commands; the old copy stays 14 days). Said once, plainly.
  console.log(`Open Claude chats keep the plugin they started with: open a new chat, or type /reload-plugins in one, to use ${back ? 'this version’s' : 'the new'} plugin.`);
  if (problems.length) process.exitCode = 1;
}
