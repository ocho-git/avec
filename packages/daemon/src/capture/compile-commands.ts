// Every compile command a project's hot-reload builds have used, kept by Avec.
//
// The engine finds a file's compile command in Xcode's build logs. Xcode keeps only its last few logs, and an
// incremental build logs only what it compiled, so after a few builds the engine loses a file's command (spike 21).
// After each build the daemon reads the new logs, keeps the newest command per source file, and writes them all into
// one log of its own, which is what the engine is pointed at.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

/** One Swift compile line's command, from the frontend binary on, without Xcode's prefix. */
function commandOf(line: string): string | undefined {
  const at = line.indexOf('/swift-frontend -frontend ');
  if (at < 0 || !line.includes(' -primary-file ')) return undefined;
  const start = line.lastIndexOf('"', at) + 1;
  return line.slice(start > 0 ? start : line.lastIndexOf(' ', at) + 1).trim();
}

/** The source files a command compiles as primary files, in its order. Paths with escaped spaces are kept whole. */
export function primaryFiles(command: string): string[] {
  const files: string[] = [];
  const pattern = / -primary-file ((?:\\ |[^ ])+)/g;
  for (let m = pattern.exec(command); m; m = pattern.exec(command)) files.push(m[1]!.replace(/\\ /g, ' '));
  return files;
}

/** The compile commands in one Xcode build log: each primary file's command. */
export function commandsInLog(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of text.split(/[\r\n]+/)) {
    if (line.includes('builtin-ScanDependencies') || line.includes('llvmcas://')) continue;
    const command = commandOf(line);
    if (command) for (const file of primaryFiles(command)) found.set(file, command);
  }
  return found;
}

interface Kept {
  /** Log files already read, by name, with their time. */
  read: Record<string, number>;
  /** Source file → its newest command and when that was. */
  commands: Record<string, { command: string; at: number }>;
}

export class CompileCommands {
  readonly dir: string;
  #index: string;

  constructor(home: string, laneId: string) {
    this.dir = join(home, 'hot', laneId, 'commands');
    this.#index = join(this.dir, 'kept.json');
  }

  /** The log the engine is pointed at (`-HotReloadingBuildLogsDir`). */
  get log(): string {
    return join(this.dir, 'avec.xcactivitylog');
  }

  #kept(): Kept {
    try {
      return JSON.parse(readFileSync(this.#index, 'utf8')) as Kept;
    } catch {
      return { read: {}, commands: {} };
    }
  }

  /** How many source files have a command. */
  get size(): number {
    return Object.keys(this.#kept().commands).length;
  }

  has(file: string): boolean {
    return !!this.#kept().commands[file];
  }

  /**
   * Reads every log in `logsDir` not read before (oldest first, so a newer command wins) and writes the engine's log
   * again. Returns how many files have a command now.
   */
  harvest(logsDir: string): number {
    const kept = this.#kept();
    const logs = existsSync(logsDir) ? readdirSync(logsDir).filter((n) => n.endsWith('.xcactivitylog')).map((name) => ({ name, at: statSync(join(logsDir, name)).mtimeMs })).sort((a, b) => a.at - b.at) : [];
    let changed = false;
    for (const { name, at } of logs) {
      if (kept.read[name] === at) continue;
      let text: string;
      try {
        text = gunzipSync(readFileSync(join(logsDir, name))).toString('utf8');
      } catch {
        continue;
      }
      for (const [file, command] of commandsInLog(text)) if ((kept.commands[file]?.at ?? 0) <= at) kept.commands[file] = { command, at };
      kept.read[name] = at;
      changed = true;
    }
    if (changed || !existsSync(this.log)) this.#write(kept);
    return Object.keys(kept.commands).length;
  }

  #write(kept: Kept): void {
    mkdirSync(this.dir, { recursive: true });
    // Newest first: the engine takes the first line naming the file.
    const lines = [...new Set(Object.values(kept.commands).sort((a, b) => b.at - a.at).map((c) => c.command))];
    const temp = (path: string) => `${path}.part`;
    writeFileSync(temp(this.log), gzipSync(Buffer.from(lines.join('\r') + '\r')));
    renameSync(temp(this.log), this.log);
    writeFileSync(temp(this.#index), JSON.stringify(kept));
    renameSync(temp(this.#index), this.#index);
  }
}
