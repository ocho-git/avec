// The plugin's hooks and MCP servers start with a bare `node`. Apps opened from the Dock often lack Homebrew's PATH,
// so that fails quietly. These point them at one Node binary instead. Used by `avec setup` on the installed copies,
// and by scripts/package-release.mjs for the Node a release bundles.
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export interface PluginNode {
  /** For Claude Code's hooks.json and .mcp.json. */
  claude: string;
  /** For Codex's hooks/codex.json. */
  codex: string;
  /** For Codex's codex.mcp.json, whose command is relative to the plugin. Defaults to `codex`. */
  codexMcp?: string;
}

const edit = (path: string, change: (config: any) => void): void => {
  if (!existsSync(path)) return;
  const config = JSON.parse(readFileSync(path, 'utf8'));
  change(config);
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
};

/** Rewrites a plugin folder's `node` commands. Commands that already name a Node binary are left alone. */
export function pinPluginNode(plugin: string, node: PluginNode): void {
  for (const [file, command] of [['codex.mcp.json', node.codexMcp ?? node.codex], ['.mcp.json', node.claude]] as const) {
    edit(join(plugin, file), (config) => {
      const server = config.mcpServers?.avec;
      if (server?.command === 'node') server.command = command;
    });
  }
  for (const [file, binary] of [['hooks/codex.json', node.codex], ['hooks/hooks.json', node.claude]] as const) {
    edit(join(plugin, file), (config) => {
      for (const groups of Object.values(config.hooks ?? {}) as any[]) for (const group of groups) for (const hook of group.hooks ?? []) {
        if (hook.type === 'command' && typeof hook.command === 'string' && hook.command.startsWith('node ')) hook.command = `"${binary}" ${hook.command.slice(5)}`;
      }
    });
  }
}

/**
 * This Node, by a path that lasts: Homebrew's `/opt/homebrew/bin/node` rather than the versioned folder it points
 * into, which an upgrade removes. Falls back to `process.execPath`.
 */
export function stableNode(): string {
  let real: string;
  try { real = realpathSync(process.execPath); } catch { return process.execPath; }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir.startsWith('/')) continue;
    const candidate = join(dir, 'node');
    try { if (realpathSync(candidate) === real) return candidate; } catch { /* Not there. */ }
  }
  return process.execPath;
}

/** Where Claude Code and Codex keep their installed copies of the Avec plugin. */
export function installedPluginCopies(): string[] {
  const found: string[] = [];
  const claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  try {
    const installed = JSON.parse(readFileSync(join(claudeHome, 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins?: Record<string, { installPath?: string }[]> };
    for (const [name, copies] of Object.entries(installed.plugins ?? {})) {
      if (name.startsWith('avec@')) for (const copy of copies) if (copy.installPath && existsSync(copy.installPath)) found.push(copy.installPath);
    }
  } catch { /* Claude Code has not installed it. */ }
  const codexCache = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'plugins', 'cache', 'avec-local', 'avec');
  try { for (const version of readdirSync(codexCache)) found.push(join(codexCache, version)); } catch { /* Codex has not installed it. */ }
  return found;
}

/** True when Claude Code has the Avec plugin installed, so `--plugin-dir` would load it twice. */
export function claudePluginInstalled(): boolean {
  const claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  try {
    const installed = JSON.parse(readFileSync(join(claudeHome, 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins?: Record<string, unknown> };
    return Object.keys(installed.plugins ?? {}).some((name) => name.startsWith('avec@'));
  } catch {
    return false;
  }
}

/** The newest Avec plugin version Claude Code has installed. */
export function claudePluginVersion(): string | undefined {
  const claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  try {
    const installed = JSON.parse(readFileSync(join(claudeHome, 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins?: Record<string, { version?: string }[]> };
    const versions = Object.entries(installed.plugins ?? {}).filter(([name]) => name.startsWith('avec@')).flatMap(([, copies]) => copies.map((c) => c.version)).filter((v): v is string => typeof v === 'string');
    return versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
  } catch {
    return undefined;
  }
}

/** True when Codex has a copy of the Avec plugin in its cache. */
export function codexPluginInstalled(): boolean {
  try { return readdirSync(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'plugins', 'cache', 'avec-local', 'avec')).length > 0; } catch { return false; }
}
