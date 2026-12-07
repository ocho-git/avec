// A release install's two links: `current`, the release that runs, and `previous`, the one `avec rollback` goes back to.
import { existsSync, readdirSync, readlinkSync, renameSync, statSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';

/** Swaps `current` and `previous`, each by a link moved into place in one step. Returns the release now current. */
export function swapReleases(prefix: string): { back: string; from: string } {
  const previous = join(prefix, 'previous'), current = join(prefix, 'current');
  let back: string, from: string;
  try { back = readlinkSync(previous); from = readlinkSync(current); } catch { throw new Error('There is no earlier version to go back to.'); }
  if (!existsSync(back)) throw new Error('The earlier version is no longer on this Mac.');
  const tmp = (name: string) => join(prefix, `.${name}-${process.pid}`);
  symlinkSync(back, tmp('current'));
  renameSync(tmp('current'), current);
  symlinkSync(from, tmp('previous'));
  renameSync(tmp('previous'), previous);
  return { back, from };
}

/**
 * Makes `previous` when an update left none. Avec 0.4.1's install-release.sh, which its `avec update` runs, does not
 * keep one, so after 0.4.1 to a newer version `avec rollback` had nothing to go back to. The release it came from is
 * still in `releases/`: the newest one of that version (any version when none is given), never `current`'s.
 * Returns the release linked, or undefined when `previous` exists already or there is none to link.
 */
export function adoptPrevious(prefix: string, fromVersion?: string): string | undefined {
  const previous = join(prefix, 'previous');
  try { readlinkSync(previous); return undefined; } catch { /* None: look for one. */ }
  let current = '';
  try { current = readlinkSync(join(prefix, 'current')); } catch { return undefined; }
  const releases = join(prefix, 'releases');
  let names: string[] = [];
  try { names = readdirSync(releases); } catch { return undefined; }
  const found = names
    .filter((name) => name !== basename(current) && (fromVersion ? name.startsWith(`avec-${fromVersion}-darwin-`) : name.startsWith('avec-')))
    .map((name) => join(releases, name))
    .filter((path) => existsSync(join(path, 'bin', 'node')))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!found) return undefined;
  const tmp = join(prefix, `.previous-${process.pid}`);
  symlinkSync(found, tmp);
  renameSync(tmp, previous);
  return found;
}
