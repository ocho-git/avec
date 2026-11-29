// Is there a newer Avec? Asks GitHub's latest release once a day, sends nothing about this Mac, and never installs
// anything itself: the owner runs `avec update`. The CLI uses the same code to download and check a release.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { compareVersions } from './readiness.ts';

/** Where releases come from. A fork changes this one line. */
export const REPO = 'ocho-git/avec';

const DAY = 86_400_000;
const CACHE = 'update.json';

/** This install: its folder, its version, and whether it is an installed release or a git checkout. */
export interface Install {
  root: string;
  version: string;
  kind: 'release' | 'source';
  /** For a release: the folder that holds `releases/`, `current` and `bin/avec`. */
  prefix?: string;
}

export function thisInstall(root = resolve(import.meta.dirname, '..', '..', '..')): Install {
  let real = root;
  try { real = realpathSync(root); } catch { /* Use it as given. */ }
  let version = '0.0.0';
  try { version = String(JSON.parse(readFileSync(join(real, 'packages/plugin/.claude-plugin/plugin.json'), 'utf8')).version ?? version); } catch { /* Not there. */ }
  // A release lives in <prefix>/releases/<name>-<hash>, with <prefix>/current pointing at one of them.
  const prefix = dirname(dirname(real));
  if (!existsSync(join(real, '.git')) && basename(dirname(real)) === 'releases' && existsSync(join(prefix, 'current'))) return { root: real, version, kind: 'release', prefix };
  return { root: real, version, kind: 'source' };
}

export interface Release {
  version: string;
  /** The release page, for its notes. */
  notes?: string;
  /** This Mac's archive and its checksum, when the release has them. */
  archive?: { name: string; url: string };
  checksum?: { name: string; url: string };
}

/** `v1.2.3` to `1.2.3`; anything else, a pre-release tag included, to undefined. */
export function tagVersion(tag: unknown): string | undefined {
  return typeof tag === 'string' ? /^v?(\d+\.\d+\.\d+)$/.exec(tag)?.[1] : undefined;
}

export const newer = (latest: string, current: string): boolean => compareVersions(latest, current) > 0;

const macArch = (): string => (process.arch === 'x64' ? 'x64' : 'arm64');

/** Only release files of this repository, on GitHub's own hosts. */
export function downloadAllowed(url: string, repo = REPO): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false;
  if (parsed.hostname === 'github.com') return parsed.pathname.startsWith(`/${repo}/releases/download/`);
  return parsed.hostname === 'objects.githubusercontent.com' || parsed.hostname === 'release-assets.githubusercontent.com';
}

/** Reads GitHub's answer for a release: drafts, pre-releases and odd tags count as none. */
export function readRelease(body: any, arch = macArch(), repo = REPO): Release | undefined {
  if (!body || body.draft || body.prerelease) return undefined;
  const version = tagVersion(body.tag_name);
  if (!version) return undefined;
  const asset = (name: string) => {
    const found = (Array.isArray(body.assets) ? body.assets : []).find((a: any) => a?.name === name);
    return found && typeof found.browser_download_url === 'string' && downloadAllowed(found.browser_download_url, repo) ? { name, url: found.browser_download_url as string } : undefined;
  };
  const name = `avec-${version}-darwin-${arch}.tar.gz`;
  const archive = asset(name), checksum = asset(`${name}.sha256`);
  const notes = typeof body.html_url === 'string' && body.html_url.startsWith(`https://github.com/${repo}/releases/`) ? body.html_url : undefined;
  return { version, ...(notes ? { notes } : {}), ...(archive && checksum ? { archive, checksum } : {}) };
}

export type Fetch = typeof fetch;

/** The newest release. Throws when GitHub does not answer. */
export async function latestRelease(fetcher: Fetch = fetch, arch = macArch(), repo = REPO): Promise<Release | undefined> {
  const res = await fetcher(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'avec-update-check' },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  return readRelease(await res.json(), arch, repo);
}

export interface UpdateStatus {
  current: string;
  latest?: string;
  available: boolean;
  notes?: string;
  checkedAt?: number;
  kind: 'release' | 'source';
}

export interface CheckerOptions {
  /** The daemon's folder, where the last answer is kept. */
  dir: string;
  install?: Install;
  fetch?: Fetch;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  arch?: string;
  log?: (line: string) => void;
}

/** The daemon's daily check. Fails quietly: one line in the log, then nothing until it works again. */
export class UpdateChecker {
  readonly install: Install;
  readonly off: boolean;
  #options: CheckerOptions;
  #found: { checkedAt: number; release?: Release } | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #logged = false;

  constructor(options: CheckerOptions) {
    this.#options = options;
    this.install = options.install ?? thisInstall();
    this.off = (options.env ?? process.env).AVEC_NO_UPDATE_CHECK === '1';
    try {
      const saved = JSON.parse(readFileSync(join(options.dir, CACHE), 'utf8'));
      if (typeof saved?.checkedAt === 'number') this.#found = { checkedAt: saved.checkedAt, ...(saved.release ? { release: saved.release } : {}) };
    } catch { /* Never checked. */ }
  }

  #now = () => (this.#options.now ?? Date.now)();

  /** Asks GitHub, unless the last answer is less than a day old. */
  async check(): Promise<UpdateStatus | undefined> {
    if (this.off) return undefined;
    if (this.#found && this.#now() - this.#found.checkedAt < DAY) return this.status();
    try {
      const release = await latestRelease(this.#options.fetch ?? fetch, this.#options.arch ?? macArch());
      this.#found = { checkedAt: this.#now(), ...(release ? { release } : {}) };
      this.#logged = false;
      try { writeFileSync(join(this.#options.dir, CACHE), JSON.stringify(this.#found) + '\n'); } catch { /* Asked again after a restart. */ }
    } catch (error) {
      if (!this.#logged) (this.#options.log ?? console.log)(`${new Date().toISOString()} update check failed: ${error instanceof Error ? error.message : error}`);
      this.#logged = true;
    }
    return this.status();
  }

  /** At start, then once the last answer is a day old: looked at hourly, asked daily. */
  start(): void {
    if (this.off || this.#timer) return;
    void this.check();
    this.#timer = setInterval(() => void this.check(), DAY / 24);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** What is known now; nothing when the check is off or has never worked. */
  status(): UpdateStatus | undefined {
    if (this.off || !this.#found) return undefined;
    const release = this.#found.release, current = this.install.version;
    // An installed release can only move to a release with this Mac's archive.
    const available = !!release && newer(release.version, current) && (this.install.kind === 'source' || !!release.archive);
    return { current, ...(release ? { latest: release.version } : {}), available, ...(release?.notes ? { notes: release.notes } : {}), checkedAt: this.#found.checkedAt, kind: this.install.kind };
  }
}

/** Follows redirects by hand, so every hop is checked against the allowed hosts. */
async function download(url: string, fetcher: Fetch, repo: string): Promise<Buffer> {
  let at = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!downloadAllowed(at, repo)) throw new Error(`Refused to download from ${new URL(at).hostname}.`);
    const res = await fetcher(at, { redirect: 'manual', headers: { 'user-agent': 'avec-update-check' }, signal: AbortSignal.timeout(300_000) });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) { at = new URL(next, at).href; continue; }
    if (!res.ok) throw new Error(`The download answered ${res.status}.`);
    return Buffer.from(await res.arrayBuffer());
  }
  throw new Error('The download redirected too often.');
}

/**
 * Downloads a release's archive and its checksum into `dir` and checks one against the other. Nothing from the
 * download is unpacked or run here; a mismatch leaves nothing behind.
 */
export async function downloadRelease(release: Release, dir: string, fetcher: Fetch = fetch, repo = REPO): Promise<string> {
  if (!release.archive || !release.checksum) throw new Error(`Release ${release.version} has no archive for this Mac.`);
  const sums = (await download(release.checksum.url, fetcher, repo)).toString('utf8').trim().split(/\s+/);
  const archive = await download(release.archive.url, fetcher, repo);
  const actual = createHash('sha256').update(archive).digest('hex');
  if (!/^[0-9a-f]{64}$/.test(sums[0] ?? '') || basename(sums[1] ?? '').replace(/^\*/, '') !== release.archive.name || sums[0] !== actual) {
    throw new Error('The download does not match its checksum. Nothing was installed.');
  }
  const path = join(dir, release.archive.name);
  writeFileSync(path, archive);
  writeFileSync(`${path}.sha256`, `${actual}  ${release.archive.name}\n`);
  return path;
}

/** What `avec update` says in a git checkout. */
export const sourceAdvice = (root: string): string =>
  `This is a source checkout: run \`git pull\` and \`npm install\` in ${root}, then \`avec stop\` and \`avec start\`.`;

/** The one line for status, open and doctor. */
export const updateLine = (latest: string): string => `Avec ${latest} is available: run \`avec update\`.`;
