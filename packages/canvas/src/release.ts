// The released version of Avec, put in by the build from the plugin's manifest (see version.ts and vite.config.ts).
declare const __AVEC_VERSION__: string;

export const VERSION: string = __AVEC_VERSION__;

/** The release notes for a version, on GitHub. */
export function releaseNotes(version: string): string {
  return `https://github.com/ocho-git/avec/releases/tag/v${version}`;
}
