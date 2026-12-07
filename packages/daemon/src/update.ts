// Is there a newer Avec? Asks GitHub's latest release once an hour and sends nothing about this Mac (one plain
// unauthenticated request, far under GitHub's limit of 60 an hour). The CLI's status, doctor and update --check ask
// afresh themselves, falling back to the daemon's answer when GitHub does not answer quickly. An installed
// release updates itself at an idle moment (no turn, no capture), keeping the one before for `avec rollback`;
// `avec update --off` stops that. A source checkout is only told to pull. The CLI downloads and checks a release
// with the same code.
import { spawn } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { compareVersions } from './readiness.ts';
import { RELEASE_PUBLIC_KEY } from './release-key.ts';
import { guarded } from './guard.ts';

/** Where releases come from. A fork changes this one line. */
export const REPO = 'ocho-git/avec';

const HOUR = 3_600_000;
const CACHE = 'update.json';
/** `{ on: boolean, tried?: version }`: whether updates install themselves, and the last version that was tried. */
export const AUTO_FILE = 'auto-update.json';

/** On unless the owner turned it off with `avec update --off`. */
export function autoUpdate(dir: string): { on: boolean; tried?: string; failed?: string } {
  try {
    const saved = JSON.parse(readFileSync(join(dir, AUTO_FILE), 'utf8')) as { on?: unknown; tried?: unknown; failed?: unknown };
    return { on: saved.on !== false, ...(typeof saved.tried === 'string' ? { tried: saved.tried } : {}), ...(typeof saved.failed === 'string' ? { failed: saved.failed } : {}) };
  } catch { return { on: true }; }
}
/** `failed`: a version that did not start after an update and was rolled back from; said until a newer one works. */
export function setAutoUpdate(dir: string, change: { on?: boolean; tried?: string | undefined; failed?: string | undefined }): void {
  writeFileSync(join(dir, AUTO_FILE), JSON.stringify({ ...autoUpdate(dir), ...change }) + '\n', { mode: 0o600 });
}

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
  /** The checksum file's signature (ECDSA P-256 over SHA-256, DER), base64, made with the release key. */
  signature?: { name: string; url: string };
}

/** Whether `signature` (base64) is the release key's signature of `text`. Never throws. */
export function signedBy(text: string, signature: string, publicKey: string | undefined = RELEASE_PUBLIC_KEY): boolean {
  if (!publicKey) return false;
  // ECDSA P-256 over SHA-256: the kind macOS's own openssl checks too, so install.sh needs nothing from the download.
  try { return verify('sha256', Buffer.from(text, 'utf8'), createPublicKey(publicKey), Buffer.from(signature.trim(), 'base64')); } catch { return false; }
}

/** `v1.2.3` to `1.2.3`; anything else, a pre-release tag included, to undefined. */
export function tagVersion(tag: unknown): string | undefined {
  return typeof tag === 'string' ? /^v?(\d+\.\d+\.\d+)$/.exec(tag)?.[1] : undefined;
}

export const newer = (latest: string, current: string): boolean => compareVersions(latest, current) > 0;

const macArch = (): string => (process.arch === 'x64' ? 'x64' : 'arm64');

/**
 * A stand-in for GitHub, for tests: AVEC_RELEASES, plain http on loopback only. The plugin clears it for everything it
 * starts, so a project cannot set it; and the self-update installs only what the release key signed anyway.
 */
export function releasesBase(env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    const url = new URL(env.AVEC_RELEASES ?? '');
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && !url.username && !url.password) return `http://${url.host}`;
  } catch { /* None. */ }
  return undefined;
}

/** Only release files of this repository, on GitHub's own hosts (or the test stand-in). */
export function downloadAllowed(url: string, repo = REPO): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  const standIn = releasesBase();
  if (standIn && url.startsWith(`${standIn}/`)) return true;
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
  const archive = asset(name), checksum = asset(`${name}.sha256`), signature = asset(`${name}.sha256.sig`);
  const notes = typeof body.html_url === 'string' && body.html_url.startsWith(`https://github.com/${repo}/releases/`) ? body.html_url : undefined;
  return { version, ...(notes ? { notes } : {}), ...(archive && checksum ? { archive, checksum, ...(signature ? { signature } : {}) } : {}) };
}

export type Fetch = typeof fetch;

/** The newest release. Throws when GitHub does not answer. */
export async function latestRelease(fetcher: Fetch = fetch, arch = macArch(), repo = REPO, timeoutMs = 10_000): Promise<Release | undefined> {
  const res = await fetcher(`${releasesBase() ?? 'https://api.github.com'}/repos/${repo}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'avec-update-check' },
    signal: AbortSignal.timeout(timeoutMs),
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
  /** A version that did not start after an update; Avec went back to the one before. */
  failed?: string;
  /** A newer release is out, but has no download for this kind of Mac yet (an Intel Mac, so far). */
  notHere?: true;
  /** This Mac's kind: `x64` is an Intel Mac. */
  arch?: string;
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
  /** The release key; the self-update installs only what it signed. Tests give their own. */
  publicKey?: string | undefined;
  /** True when nothing would be cut short by a restart: no turn running, no capture, no build. */
  idle?: () => boolean;
  /** Starts the update for a version. By default `avec update --auto`, detached, from this install's own `bin/avec`. */
  installer?: (version: string) => void;
}

/** The daemon's daily check. Fails quietly: one line in the log, then nothing until it works again. */
export class UpdateChecker {
  readonly install: Install;
  readonly off: boolean;
  #options: CheckerOptions;
  #found: { checkedAt: number; release?: Release } | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #logged = false;
  #unsigned = false;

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

  /** Asks GitHub, unless the last answer is less than an hour old. A failed ask keeps the answer before. */
  async check(): Promise<UpdateStatus | undefined> {
    if (this.off) return undefined;
    if (this.#found && this.#now() - this.#found.checkedAt < HOUR) { this.maybeInstall(); return this.status(); }
    try {
      const release = await latestRelease(this.#options.fetch ?? fetch, this.#options.arch ?? macArch());
      this.#found = { checkedAt: this.#now(), ...(release ? { release } : {}) };
      this.#logged = false;
      try { writeFileSync(join(this.#options.dir, CACHE), JSON.stringify(this.#found) + '\n'); } catch { /* Asked again after a restart. */ }
    } catch (error) {
      if (!this.#logged) (this.#options.log ?? console.log)(`${new Date().toISOString()} update check failed: ${error instanceof Error ? error.message : error}`);
      this.#logged = true;
    }
    this.maybeInstall();
    const now = this.status();
    if (now?.notHere && now.latest && this.#toldNotHere !== now.latest) {
      this.#toldNotHere = now.latest;
      (this.#options.log ?? console.log)(`${new Date().toISOString()} ${notHereLine(now.latest, now.arch)}`);
    }
    return now;
  }
  #toldNotHere: string | undefined;

  /**
   * An installed release with a newer one waiting installs it now if Avec is idle and the owner has not turned this
   * off. Each version is tried once: a failed update is not tried again, so it cannot loop.
   */
  maybeInstall(): boolean {
    const status = this.status();
    if (!status?.available || this.install.kind !== 'release' || !status.latest) return false;
    const auto = autoUpdate(this.#options.dir);
    if (!auto.on || auto.tried === status.latest) return false;
    // Only a signed version installs by itself; until there is one, `avec update` by hand, said once.
    const key = 'publicKey' in this.#options ? this.#options.publicKey : RELEASE_PUBLIC_KEY;
    if (!key || !this.#found?.release?.signature) {
      if (!this.#unsigned) (this.#options.log ?? console.log)(`${new Date().toISOString()} Avec ${status.latest} is out; it installs by itself once versions are signed. Run avec update.`);
      this.#unsigned = true;
      return false;
    }
    if (!(this.#options.idle?.() ?? false)) return false;
    try { setAutoUpdate(this.#options.dir, { tried: status.latest }); } catch { return false; }
    (this.#options.log ?? console.log)(`${new Date().toISOString()} installing Avec ${status.latest} at an idle moment`);
    (this.#options.installer ?? ((version) => this.#install(version)))(status.latest);
    return true;
  }

  #install(version: string): void {
    const bin = join(this.install.prefix!, 'bin', 'avec');
    const child = spawn(bin, ['update', '--auto', '--to', version], { detached: true, stdio: 'ignore', env: { ...(this.#options.env ?? process.env), AVEC_NO_UPDATE_CHECK: '' } });
    child.on('error', () => undefined);
    child.unref();
  }

  /** At start, then hourly: GitHub is asked once the last answer is an hour old, and an update waiting for an idle moment is looked at. */
  start(): void {
    if (this.off || this.#timer) return;
    void this.check();
    this.#timer = setInterval(guarded('the update check', () => this.check()), HOUR);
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
    const notHere = !!release && newer(release.version, current) && !available;
    const failed = autoUpdate(this.#options.dir).failed;
    const arch = this.#options.arch ?? macArch();
    return { current, ...(release ? { latest: release.version } : {}), available, ...(notHere ? { notHere: true as const, arch } : {}), ...(failed ? { failed } : {}), ...(release?.notes ? { notes: release.notes } : {}), checkedAt: this.#found.checkedAt, kind: this.install.kind };
  }
}

/** Follows redirects by hand, so every hop is checked against the allowed hosts. Returns the final response. */
async function fetchAllowed(url: string, fetcher: Fetch, repo: string): Promise<Response> {
  let at = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!downloadAllowed(at, repo)) throw new Error(`Refused to download from ${new URL(at).hostname}.`);
    const res = await fetcher(at, { redirect: 'manual', headers: { 'user-agent': 'avec-update-check' }, signal: AbortSignal.timeout(300_000) });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) { at = new URL(next, at).href; continue; }
    if (!res.ok) throw new Error(`The download answered ${res.status}.`);
    return res;
  }
  throw new Error('The download redirected too often.');
}

/**
 * Downloads a release's archive and its checksum into `dir` and checks one against the other. The archive is streamed
 * to disk and hashed on the way, never held in memory. Nothing from it is unpacked or run here; a mismatch leaves
 * nothing behind.
 */
export async function downloadRelease(release: Release, dir: string, fetcher: Fetch = fetch, repo = REPO, signing: { required?: boolean; publicKey?: string | undefined } = {}): Promise<string> {
  if (!release.archive || !release.checksum) throw new Error(`Version ${release.version} has no download for this Mac.`);
  const sumsText = await (await fetchAllowed(release.checksum.url, fetcher, repo)).text();
  // The checksum proves the download is whole; the signature on it proves Avec made it. Checked before anything is
  // unpacked, whenever there is a key to check with.
  // Once Avec has a release key, every install needs a valid signature, by hand as well as by itself. Without a key
  // yet, only the self-update refuses; by hand, the CLI says it installed on the checksum alone.
  const publicKey = 'publicKey' in signing ? signing.publicKey : RELEASE_PUBLIC_KEY;
  if (publicKey) {
    if (!release.signature) throw new Error('This version is not signed. Nothing was installed.');
    const signature = await (await fetchAllowed(release.signature.url, fetcher, repo)).text();
    if (!signedBy(sumsText, signature, publicKey)) throw new Error('This download is not signed by Avec. Nothing was installed.');
  } else if (signing.required) {
    throw new Error('This version is not signed. Nothing was installed.');
  }
  const sums = sumsText.trim().split(/\s+/);
  const res = await fetchAllowed(release.archive.url, fetcher, repo);
  const path = join(dir, release.archive.name);
  const hash = createHash('sha256');
  const body = res.body ? Readable.fromWeb(res.body as never) : Readable.from(Buffer.from(await res.arrayBuffer()));
  body.on('data', (chunk: Buffer) => hash.update(chunk));
  await pipeline(body, createWriteStream(path, { mode: 0o600 }));
  const actual = hash.digest('hex');
  if (!/^[0-9a-f]{64}$/.test(sums[0] ?? '') || basename(sums[1] ?? '').replace(/^\*/, '') !== release.archive.name || sums[0] !== actual) {
    rmSync(path, { force: true });
    throw new Error('The download does not match its checksum. Nothing was installed.');
  }
  writeFileSync(`${path}.sha256`, `${actual}  ${release.archive.name}\n`);
  return path;
}

/** What `avec update` says in a git checkout. */
export const sourceAdvice = (root: string): string =>
  `This Avec runs from its source: run \`git pull\` and \`npm install\` in ${root}, then \`avec stop\` and \`avec start\`.`;

/** The one line for status, open and doctor. */
export const updateLine = (latest: string): string => `Avec ${latest} is available: run \`avec update\`.`;

/** A newer release with no download for this kind of Mac yet, said plainly instead of nothing. */
export const notHereLine = (latest: string, arch: string = macArch()): string => `Avec ${latest} is out, but not yet for ${arch === 'x64' ? 'Intel Macs' : 'this Mac'}.`;

/** The line a newer release calls for on this install, if any. */
export function releaseLine(release: Release | undefined, install: Pick<Install, 'version' | 'kind'>, arch = macArch()): string | undefined {
  if (!release || !newer(release.version, install.version)) return undefined;
  return install.kind === 'source' || release.archive ? updateLine(release.version) : notHereLine(release.version, arch);
}

/**
 * What `avec status` and `avec doctor` say about updates: GitHub asked afresh, with a short timeout, so a version
 * published a minute ago shows; offline or slow, the daemon's last answer (`cached`) instead. Nothing when the
 * check is turned off.
 */
export async function freshUpdateLine(cached: string | undefined, options: { install?: Pick<Install, 'version' | 'kind'>; fetch?: Fetch; arch?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string | undefined> {
  if ((options.env ?? process.env).AVEC_NO_UPDATE_CHECK === '1') return cached;
  const arch = options.arch ?? macArch();
  try {
    return releaseLine(await latestRelease(options.fetch ?? fetch, arch, REPO, options.timeoutMs ?? 3000), options.install ?? thisInstall(), arch);
  } catch {
    return cached;
  }
}
