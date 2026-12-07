// What changed in a guarded project since its owner last said yes, sorted for the yes: which files are code, which are
// configuration, which are installed packages, and which decide what runs when it builds.

/** How a path changed: a file or folder added or removed, its content changed, or only its mode (made executable). */
export type ChangeHow = 'added' | 'removed' | 'changed' | 'mode';
export interface Change { path: string; how: ChangeHow }
export type ChangeGroup = 'source' | 'config' | 'packages' | 'other';

/** At most this many changes ride on a card; the count says how many there were. */
export const MAX_CHANGES = 500;

/**
 * Files that decide what runs when the project builds or serves: Avec's map (its commands), package manifests (their
 * scripts) and lockfiles (what installs), build and tool configuration, Xcode projects (build phases) and schemes,
 * shell scripts, and the agents' own settings (hooks are shell commands).
 */
const RUNS = /(?:^|\/)(?:\.avec\/map\.json|package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|\.npmrc|\.yarnrc(?:\.yml)?|\.pnpmfile\.cjs|Podfile|Podfile\.lock|Package\.swift|Package\.resolved|project\.yml|Makefile|Gemfile|Fastfile|\.mcp\.json|tsconfig[^/]*\.json|jsconfig\.json|(?:vite|vitest|next|nuxt|svelte|astro|webpack|rollup|babel|postcss|tailwind|metro|esbuild|tsup|remix|jest|playwright|eslint)\.config\.[cm]?[jt]s|\.babelrc|\.env[^/]*|[^/]+\.(?:pbxproj|xcscheme|xcconfig|xcfilelist|xcworkspacedata|sh|command|zsh|bash)|\.claude\/settings[^/]*\.json|\.codex\/[^/]+|\.husky\/[^/]+|\.githooks\/[^/]+)$/;

/** Whether a change to this path decides what runs when the project builds. */
export const runsCode = (path: string): boolean => RUNS.test(path);

const PACKAGES = /^(?:.*\/)?(?:node_modules|Pods|Carthage|vendor|\.pnpm-store|SourcePackages)(?:\/|$)/;
const SOURCE = /\.(?:swift|m|mm|h|hpp|c|cc|cpp|metal|storyboard|xib|ts|tsx|js|jsx|mjs|cjs|vue|svelte|astro|css|scss|sass|less|html|py|rb|go|rs|kt|java|dart|sql|graphql)$/;
const CONFIG = /(?:^|\/)\.[^/]+$|\.(?:json|ya?ml|toml|ini|plist|entitlements|xcprivacy|xcconfig|lock)$/;

export function changeGroup(path: string): ChangeGroup {
  if (PACKAGES.test(path)) return 'packages';
  if (runsCode(path) || CONFIG.test(path)) return 'config';
  if (SOURCE.test(path)) return 'source';
  return 'other';
}

export const CHANGE_GROUP_LABEL: Record<ChangeGroup, string> = { source: 'Source', config: 'Configuration', packages: 'Packages', other: 'Other files' };
