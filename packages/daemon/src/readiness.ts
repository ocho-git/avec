import { own, sameStills } from '@avec/protocol';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Lane } from '@avec/protocol';
import type { Lanes } from './lanes.ts';
import { readMap } from './capture/flows.ts';
import { CODEX_VERSION } from './codex/rpc.ts';
import { claudeApp, laneChat, NO_COMMANDS_LINE, STALE_WORDS, staleChat } from './chat-plugin.ts';

export interface Check { name: string; ok: boolean; detail: string; /** About this Mac, not the project: shown, but never blocks "ready". */ machine?: boolean }

/** The oldest Claude Code known to run the Avec mod ($.prompt.submit, $.clock.every). Measured, not documented. */
export const CLAUDE_MIN_VERSION = '2.1.331';

/** Numeric compare of dotted versions; a pre-release tag after "-" is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

// A daemon started by launchd has a short PATH: also look where installers usually put these tools.
const searchPath = () => [...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin'), join(homedir(), '.npm-global/bin'), join(homedir(), '.claude/local')].filter(Boolean);
const findTool = (name: string) => searchPath().map((dir) => join(dir, name)).find((path) => existsSync(path));
const run = (file: string, args: string[]) => { try { return execFileSync(file, args, { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return undefined; } };
const readJSON = (path: string): any => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } };
const versionIn = (text?: string) => text?.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/)?.[0];
const highest = (versions: string[]) => versions.sort(compareVersions).at(-1);

/** The plugin version this copy of Avec ships. */
const shippedPlugin = () => readJSON(join(import.meta.dirname, '../../plugin/.claude-plugin/plugin.json'))?.version as string | undefined;

/** Read-only checks of the tools on this Mac. Each is one line: ok, or what to do. */
export function machineChecks(options: { ios?: boolean } = {}): Check[] {
  const checks: Check[] = [];
  const shipped = shippedPlugin();
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail, machine: true });

  // Claude Code and its copy of the plugin. Only the Avec entry of the installed list is read.
  const claude = findTool('claude'), claudeVersion = claude ? versionIn(run(claude, ['--version'])) : undefined;
  if (!claude) add('Claude Code', true, 'Not found. Only needed if you use Claude.');
  else {
    add('Claude Code', !!claudeVersion && compareVersions(claudeVersion, CLAUDE_MIN_VERSION) >= 0, !claudeVersion ? 'Could not read its version. Run claude --version.' : compareVersions(claudeVersion, CLAUDE_MIN_VERSION) >= 0 ? claudeVersion : `${claudeVersion} is older than ${CLAUDE_MIN_VERSION}. Update Claude Code.`);
    const installed = readJSON(join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'plugins/installed_plugins.json'))?.plugins ?? {};
    const entries = Object.entries(installed).filter(([key]) => key.split('@')[0] === 'avec').flatMap(([, list]) => Array.isArray(list) ? list : []);
    const version = highest(entries.map((e: any) => String(e?.version ?? '')).filter(Boolean));
    add('Claude plugin', !!entries.length && (!shipped || !version || version === shipped), !entries.length ? 'Not installed. Run avec setup claude in your app checkout.' : version && shipped && version !== shipped ? `Installed ${version}, this Avec ships ${shipped}. Run avec setup claude, then open a new chat.` : `avec ${version ?? 'installed'}`);
  }

  // Codex: its plugin cache, and the CLI and app versions against the runtime Avec pins.
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex'), cache = join(codexHome, 'plugins/cache');
  const codexVersions = (() => { try { return readdirSync(cache).flatMap((market) => { try { return readdirSync(join(cache, market, 'avec')); } catch { return []; } }); } catch { return []; } })();
  let disabled = false;
  try { disabled = /\[plugins\."avec@[^"]*"\][^\[]*enabled\s*=\s*false/.test(readFileSync(join(codexHome, 'config.toml'), 'utf8')); } catch {}
  const cli = findTool('codex'), cliVersion = cli ? versionIn(run(cli, ['--version'])) : undefined;
  const app = ['/Applications/Codex.app', '/Applications/ChatGPT.app', join(homedir(), 'Applications/Codex.app'), join(homedir(), 'Applications/ChatGPT.app')]
    .map((path) => readJSON(join(path, 'Contents/Resources/codex-cli/codex-package.json'))?.version as string | undefined).find(Boolean);
  if (cli || app || codexVersions.length) {
    const version = highest(codexVersions);
    add('Codex plugin', !!version && !disabled && (!shipped || version === shipped), !version ? 'Not installed. Run avec setup codex in your app checkout.' : disabled ? 'Installed but turned off in Codex. Turn Avec on in Codex’s plugins.' : shipped && version !== shipped ? `Installed ${version}, this Avec ships ${shipped}. Run avec setup codex, then open a new chat.` : `avec ${version}`);
    const pin = (what: string, found?: string) => found
      ? add(what, found === CODEX_VERSION, found === CODEX_VERSION ? found : `${found} differs from the ${CODEX_VERSION} Avec is built for. If Codex acts oddly, update Avec or Codex so they match.`)
      : add(what, true, `Not found. Only needed if you use the ${what}.`);
    pin('Codex CLI', cli ? cliVersion ?? 'unknown' : undefined);
    pin('Codex app', app);
  } else add('Codex', true, 'Not found. Only needed if you use Codex.');

  // iOS lanes: the Xcode tools and a simulator to build into.
  if (options.ios) {
    const developer = run('/usr/bin/xcode-select', ['-p']);
    const list = developer ? readJSON0(run('/usr/bin/xcrun', ['simctl', 'list', 'devices', 'available', '-j'])) : undefined;
    const devices = Object.entries(list?.devices ?? {}).filter(([runtime]) => runtime.includes('iOS')).flatMap(([, d]) => d as { state: string }[]);
    const booted = devices.filter((d) => d.state === 'Booted').length;
    add('Xcode', !!developer && devices.length > 0, !developer ? 'Xcode tools not found. Install Xcode, open it once, then run xcode-select --install.' : !list ? 'simctl did not answer. Open Xcode once to finish its setup.' : !devices.length ? 'No iOS simulator. Add one in Xcode › Settings › Components.' : `${booted} booted, ${devices.length} available iOS simulators (xcrun simctl list devices)`);
  }
  return checks;
}
const readJSON0 = (text?: string): any => { try { return text ? JSON.parse(text) : undefined; } catch { return undefined; } };

export function readiness(lanes: Lanes, cwd: string, webStatus?: (lane: Lane) => { running: boolean; note?: string; discovery?: {checks:{title:string;ok:boolean;message?:string}[]} }, machine: (options: { ios?: boolean }) => Check[] = machineChecks) {
  const lane = lanes.laneAt(cwd);
  if (!lane) return { ready: false, checks: [{ name: 'Project', ok: false, detail: 'Run avec setup in your app’s Git checkout.' }, ...machine({ ios: true })] };
  const store = lanes.store, state = store.state;
  const map = readMap(lane.repoRoot);
  const frameIds = Object.values(state.current[lane.id] ?? {});
  const providers = (['claude', 'codex'] as const).map((agent) => {
    // A Claude chat without the mod is linked by typing in it (`binding:`), as one with it is through the mod: linked
    // only while that chat is open (a closed one, or one quiet past its window, is not).
    const linked = agent === 'codex' ? !!store.meta(`codex-desktop:${lane.id}`) : lanes.nativeActive(lane.id, 'claude') || lanes.bindingLive(lane.id, 'claude');
    const work = lanes.work.get(lane.id, agent);
    const replies = Object.values(state.comments).filter((c) => c.author.kind === 'agent' && c.author.agent === agent && own(state.threads, c.threadId)?.anchor.laneId === lane.id && c.reply?.readReceipt && c.reply.commentIds?.some((id) => work?.commentIds.includes(id)));
    const hook = Object.values(state.turns).filter((t) => t.laneId === lane.id && (t.agent ?? 'claude') === agent).at(-1);
    return { agent, linked, delivery: work && lanes.work.finished(work, agent) ? 'replied' : work?.phase ?? 'not tested', replyVerified: replies.length > 0, hookSeen: !!hook, ...(hook ? { hookAt: hook.endedAt ?? hook.startedAt } : {}) };
  });
  const capture = state.captures?.[lane.id];
  const web = map && !('problems' in map) && map.map.app.web ? webStatus?.(lane) : undefined;
  const webTotal = map && !('problems' in map) ? map.map.screens.reduce((n,s) => n+s.states.filter(t=>t.web).length,0) : 0;
  const webCurrent = new Set(Object.values(state.frames).filter(f=>f.laneId===lane.id && f.source==='web' && sameStills(state,state.laneVersions[lane.id]?.at(-1)).includes(f.versionId)).map(f=>JSON.stringify(f.subject))).size;
  const checks: Check[] = [
    { name: 'Project', ok: true, detail: lane.title },
    { name: 'Chat', ok: providers.some((p) => p.linked), detail: providers.filter((p) => p.linked).map((p) => p.agent).join(', ') || 'Send a message in a Claude chat in this project, or run avec connect codex inside your Codex chat.' },
    { name: 'Screen map', ok: !!map && !('problems' in map), detail: !map ? 'Ask your agent to prepare the project’s native previews or web routes in .avec/map.json.' : 'problems' in map ? map.problems.join('; ') : `${map.map.screens.length} screens` },
    ...(web ? [{ name: 'Live web pages', ok: web.running && !web.note, detail: web.note ?? (web.running ? 'Interactive pages connected. History snapshots are captured separately.' : 'Run avec web start.') }] : []),
    ...(web ? [{name:'Application data',ok:!!web.discovery?.checks.length && web.discovery.checks.every(c=>c.ok),detail:web.discovery?.checks.length ? web.discovery.checks.map(c=>`${c.title}: ${c.ok ? 'ready' : c.message ?? 'unavailable'}`).join('; ') : 'Not checked. Ask your agent to configure read-only checks in .avec/pages.json.'}] : []),
    { name: 'Screens', ok: frameIds.length > 0 && capture?.phase === 'ready' && sameStills(state, state.laneVersions[lane.id]?.at(-1)).includes(capture.versionId), detail: capture?.phase === 'failed' ? capture.note ?? 'Refresh failed; older screens remain visible.' : webTotal ? `${webCurrent} of ${webTotal} web states captured for this version; others on demand${capture?.phase === 'updating' ? `; ${capture.note ?? 'updating'}` : ''}` : `${frameIds.length} screens captured${capture?.phase === 'updating' ? '; updating' : capture?.phase !== 'ready' ? '; refresh not yet verified' : ''}` },
    { name: 'Comment round trip', ok: providers.some((p) => p.linked && p.replyVerified), detail: 'Verified only after a linked agent reads a test comment and replies with its receipt.' },
  ];
  const ready = checks.every((c) => c.ok);
  // Said, never blocking: the lane's chat runs a plugin from before an update; or this Mac's Claude runs Avec's
  // hooks but never registered its commands (an older app, or mods turned off).
  const chat = laneChat(store, lane.id);
  if (chat && staleChat(store, chat)) checks.push({ name: 'Claude chat', ok: false, detail: STALE_WORDS.join(' · '), machine: true });
  const app = claudeApp(store);
  if (app.hooks && !app.commands) checks.push({ name: 'Claude app', ok: false, detail: NO_COMMANDS_LINE.replace(/^Claude app: /, ''), machine: true });
  checks.push(...machine({ ios: (lane.platforms ?? [lane.platform]).includes('ios') }));
  return { laneId: lane.id, ready, checks, providers, capture };
}
