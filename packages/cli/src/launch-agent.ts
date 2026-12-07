// The LaunchAgent `avec start` installs and `avec stop` removes: launchd starts the daemon at login and again if it
// stops unexpectedly, after a pause that grows when it keeps failing. A clean stop stays stopped.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_LABEL, launchctlBinary, launchLabel } from '../../daemon/src/launch-label.ts';

/** Which daemon a LaunchAgent serves: its data folder and port, which also decide its label (see launchLabel). */
export interface Serves { home: string; port: number }

export const label = (at: Serves): string => launchLabel(at.home, at.port);

export function launchAgentFile(at: Serves): string {
  return join(homedir(), 'Library', 'LaunchAgents', `${label(at)}.plist`);
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const domain = () => `gui/${process.getuid?.() ?? 501}`;
const service = (at: Serves) => `${domain()}/${label(at)}`;
const launchctl = (...args: string[]) => spawnSync(launchctlBinary(), args, { stdio: 'ignore' }).status === 0;

export interface AgentSpec extends Serves {
  /** A Node that lasts: the release's `current/bin/node`, or the stable path of the Node `avec start` ran with. */
  node: string;
  /** The CLI by a path that lasts: the release's `current/...`, or this checkout's own `main.ts`. */
  script: string;
  path: string;
}

/**
 * What the LaunchAgent runs, by paths that outlast an update or a rollback: a release's `current` link (never the
 * versioned folder it points at) with its own Node; from source, the checkout's CLI with the Node it ran with.
 */
export function agentSpecFor(install: { kind: 'release' | 'source'; prefix?: string }, source: { node: string; script: string }, rest: Pick<AgentSpec, 'home' | 'port' | 'path'>): AgentSpec {
  if (install.kind === 'release' && install.prefix) {
    const current = join(install.prefix, 'current');
    return { node: join(current, 'bin', 'node'), script: join(current, 'packages', 'cli', 'src', 'main.ts'), ...rest };
  }
  return { ...source, ...rest };
}

export function launchAgentPlist(spec: AgentSpec): string {
  const env: Record<string, string> = { PATH: spec.path, HOME: homedir(), AVEC_HOME: spec.home, AVEC_PORT: String(spec.port) };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label(spec))}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(spec.node)}</string>
    <string>${xml(spec.script)}</string>
    <string>daemon</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${k}</key><string>${xml(v)}</string>`).join('\n')}
  </dict>
  <key>WorkingDirectory</key><string>${xml(spec.home)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(join(spec.home, 'daemon.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(join(spec.home, 'daemon.log'))}</string>
</dict>
</plist>
`;
}

/** Writes the LaunchAgent and loads it, replacing an older one. */
export function installLaunchAgent(spec: AgentSpec): void {
  launchctlBinary(); // Refused under the test guard: before anything is written.
  const file = launchAgentFile(spec);
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(spec.home, { recursive: true });
  removeOldLaunchAgent(spec);
  if (existsSync(file)) unloadLaunchAgent(spec);
  writeFileSync(file, launchAgentPlist(spec));
  loadLaunchAgent(spec);
}

/**
 * Before labels came from the data folder (December 2026) every install used `dev.avec.daemon`. One on another folder
 * or port now has a label of its own, so its old job is unloaded and its file removed, but only when that file serves
 * exactly this folder and port: the owner's own job is never touched from here.
 */
export function removeOldLaunchAgent(at: Serves): boolean {
  if (label(at) === DEFAULT_LABEL) return false;
  const file = join(homedir(), 'Library', 'LaunchAgents', `${DEFAULT_LABEL}.plist`);
  if (!servesIn(file, at.home, at.port)) return false;
  launchctlBinary();
  launchctl('bootout', `${domain()}/${DEFAULT_LABEL}`);
  rmSync(file, { force: true });
  return true;
}

/** True when the installed LaunchAgent is exactly this one. */
export function launchAgentCurrent(spec: AgentSpec): boolean {
  try { return readFileSync(launchAgentFile(spec), 'utf8') === launchAgentPlist(spec); } catch { return false; }
}

/** True when the installed LaunchAgent runs the daemon for this data folder and port. */
export function launchAgentServes(home: string, port: number): boolean {
  return servesIn(launchAgentFile({ home, port }), home, port);
}
function servesIn(file: string, home: string, port: number): boolean {
  try {
    const text = readFileSync(file, 'utf8');
    return text.includes(`<key>AVEC_HOME</key><string>${xml(home)}</string>`) && text.includes(`<key>AVEC_PORT</key><string>${port}</string>`);
  } catch {
    return false;
  }
}

/** Loads it if it is not loaded, then starts it if it is not running. */
export function loadLaunchAgent(at: Serves): boolean {
  const loaded = launchctl('bootstrap', domain(), launchAgentFile(at));
  return launchctl('kickstart', service(at)) || loaded;
}

/** Unloads it, which also stops the daemon it started. It still loads at the next login. */
export function unloadLaunchAgent(at: Serves): boolean {
  return launchctl('bootout', service(at));
}

/** Unloads it and removes it, so nothing starts the daemon at login. */
export function removeLaunchAgent(at: Serves): boolean {
  const old = removeOldLaunchAgent(at);
  const file = launchAgentFile(at);
  if (!existsSync(file)) return old;
  unloadLaunchAgent(at);
  rmSync(file, { force: true });
  return true;
}

/** True in a daemon launchd started from this LaunchAgent: launchd names the job in XPC_SERVICE_NAME. */
export const runByLaunchd = (at: Serves, env: NodeJS.ProcessEnv = process.env): boolean => env.XPC_SERVICE_NAME === label(at);

export const RESTART_WINDOW_MS = 10 * 60_000;
/**
 * How long a daemon launchd starts again waits first, from its recent starts: none for the first three in ten
 * minutes, then 10 s, doubling, at most 5 minutes. launchd's own 10 s pause comes on top. A clean stop clears them.
 */
export function restartDelay(starts: number[], now: number): { delayMs: number; starts: number[] } {
  const recent = [...starts.filter((t) => Number.isFinite(t) && now - t < RESTART_WINDOW_MS && t <= now), now];
  const extra = recent.length - 3;
  return { delayMs: extra <= 0 ? 0 : Math.min(300_000, 10_000 * 2 ** (extra - 1)), starts: recent };
}

const STARTS_FILE = 'launchd-starts.json';
/** Notes this start and waits as long as `restartDelay` says. */
export async function pauseBeforeRestart(home: string, log: (line: string) => void, now = Date.now()): Promise<void> {
  let starts: number[] = [];
  try { const read = JSON.parse(readFileSync(join(home, STARTS_FILE), 'utf8')); if (Array.isArray(read)) starts = read.filter((t) => typeof t === 'number'); } catch { /* None yet. */ }
  const next = restartDelay(starts, now);
  writeFileSync(join(home, STARTS_FILE), JSON.stringify(next.starts) + '\n', { mode: 0o600 });
  if (!next.delayMs) return;
  log(`launchd started Avec ${next.starts.length} times in ten minutes; waiting ${next.delayMs / 1000} s before this start.`);
  await new Promise((r) => setTimeout(r, next.delayMs));
}
export function clearRestarts(home: string): void {
  rmSync(join(home, STARTS_FILE), { force: true });
}
