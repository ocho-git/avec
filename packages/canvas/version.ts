// The version of Avec the website shows, read when the page is built. Its one source is the plugin's manifest, which
// the release script and the daemon's update check read too: there is no second copy to keep in step.
import { readFileSync } from 'node:fs';

export const VERSION_SOURCE = new URL('../plugin/.claude-plugin/plugin.json', import.meta.url);

export function releaseVersion(): string {
  const version: unknown = JSON.parse(readFileSync(VERSION_SOURCE, 'utf8')).version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`No version in ${VERSION_SOURCE.pathname}.`);
  return version;
}
