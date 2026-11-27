// An optional LaunchAgent that starts the daemon at login and again if it crashes. A clean stop stays stopped.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const LABEL = 'dev.avec.daemon';

export function launchAgentFile(): string {
  return join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const service = () => `gui/${process.getuid?.() ?? 501}/${LABEL}`;
const domain = () => `gui/${process.getuid?.() ?? 501}`;

export interface AgentSpec {
  node: string;
  script: string;
  home: string;
  port: number;
  path: string;
}

export function launchAgentPlist(spec: AgentSpec): string {
  const env: Record<string, string> = { PATH: spec.path, AVEC_HOME: spec.home, AVEC_PORT: String(spec.port) };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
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
  <key>StandardOutPath</key><string>${xml(join(spec.home, 'daemon.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(join(spec.home, 'daemon.log'))}</string>
</dict>
</plist>
`;
}

/** Writes the LaunchAgent and loads it, replacing an older one. */
export function installLaunchAgent(spec: AgentSpec): void {
  const file = launchAgentFile();
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(spec.home, { recursive: true });
  if (existsSync(file)) unloadLaunchAgent();
  writeFileSync(file, launchAgentPlist(spec));
  loadLaunchAgent();
}

/** True when the installed LaunchAgent is exactly this one. */
export function launchAgentCurrent(spec: AgentSpec): boolean {
  try { return readFileSync(launchAgentFile(), 'utf8') === launchAgentPlist(spec); } catch { return false; }
}

/** True when the installed LaunchAgent runs the daemon for this data folder and port. */
export function launchAgentServes(home: string, port: number): boolean {
  try {
    const text = readFileSync(launchAgentFile(), 'utf8');
    return text.includes(`<key>AVEC_HOME</key><string>${xml(home)}</string>`) && text.includes(`<key>AVEC_PORT</key><string>${port}</string>`);
  } catch {
    return false;
  }
}

/** Loads it if it is not loaded, then starts it if it is not running. */
export function loadLaunchAgent(): boolean {
  const loaded = spawnSync('launchctl', ['bootstrap', domain(), launchAgentFile()], { stdio: 'ignore' }).status === 0;
  return spawnSync('launchctl', ['kickstart', service()], { stdio: 'ignore' }).status === 0 || loaded;
}

/** Unloads it, which also stops the daemon it started. It still loads at the next login. */
export function unloadLaunchAgent(): boolean {
  return spawnSync('launchctl', ['bootout', service()], { stdio: 'ignore' }).status === 0;
}

/** Unloads it and removes it, so nothing starts the daemon at login. */
export function removeLaunchAgent(): boolean {
  const file = launchAgentFile();
  if (!existsSync(file)) return false;
  unloadLaunchAgent();
  rmSync(file, { force: true });
  return true;
}
