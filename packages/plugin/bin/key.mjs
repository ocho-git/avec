// The daemon's address and the agent key, for the plugin's hooks and tools.
// The key is in the daemon's folder, readable only by this user: the daemon takes agent posts only with it.
// Plain JavaScript with no dependencies, so the plugin works wherever it is installed.
//
// Nothing a project sets decides where the key goes or where it is read from. A project's settings can set
// environment variables for Claude and everything it starts, so none is read here: not AVEC_DAEMON, not AVEC_HOME, not
// HOME. The folder is the one in the user's own home as the account knows it, and the address is this Mac's daemon on
// loopback. Another address or folder for development comes only from `dev-override.json` in that folder (or the
// `address` file a daemon on another port leaves there), and tests pass `--avec-daemon=` and `--avec-home=` on the
// command line, which a project cannot change either: the commands are in the plugin's own files.
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

const DEFAULT = 'http://127.0.0.1:4747';

/** Plain http on loopback, or nothing: the key never leaves the machine. */
export function loopback(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.username && !url.password) return `http://${url.host}`;
  } catch { /* Not a URL. */ }
  return undefined;
}

const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const read = (path) => { try { return readFileSync(path, 'utf8').trim(); } catch { return undefined; } };

/** The user's own Avec folder: from the account, not from HOME. */
export const avecDir = join(userInfo().homedir, 'Library', 'Application Support', 'Avec');
const override = (() => { try { return JSON.parse(read(join(avecDir, 'dev-override.json')) ?? '{}'); } catch { return {}; } })();
const absolute = (path) => (typeof path === 'string' && path.startsWith('/') ? path : undefined);

/** Where the agent key is read. */
export const keyDir = absolute(flag('avec-home')) ?? absolute(override.home) ?? avecDir;
export const base = loopback(flag('avec-daemon')) ?? loopback(override.daemon) ?? loopback(read(join(avecDir, 'address'))) ?? DEFAULT;

/** The agent key, or undefined before the daemon has made one. Read on each call: the daemon may make it later. */
export function agentKey() {
  const key = read(join(keyDir, 'agent-key'));
  return key && /^[A-Za-z0-9_-]{43}$/.test(key) ? key : undefined;
}

/** Headers for an agent route. */
export function agentHeaders(extra = {}) {
  const key = agentKey();
  return { ...extra, ...(key ? { 'x-avec-agent': key } : {}) };
}
