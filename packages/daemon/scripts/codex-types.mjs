// Regenerate the subset used by Avec from the exact runtime in package-lock.json.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve('@openai/codex/package.json')), 'bin/codex.js');
const temp = mkdtempSync(join(tmpdir(), 'avec-codex-types-'));
const dest = new URL('../src/codex/generated/', import.meta.url);
try {
  execFileSync(process.execPath, [cli, 'app-server', 'generate-ts', '--out', temp]);
  const seen = new Set();
  function copy(name) {
    if (seen.has(name)) return;
    seen.add(name);
    const source = readFileSync(join(temp, name), 'utf8');
    const text = source.replace(/from "([^"]+)"/g, (_, path) => {
      const dep = resolve(dirname(join(temp, name)), path + '.ts').slice(temp.length + 1);
      copy(dep);
      return `from "${path}.ts"`;
    });
    const file = new URL(name, dest);
    mkdirSync(dirname(file.pathname), { recursive: true });
    writeFileSync(file, text);
  }
  for (const name of ['ServerRequest', 'v2/ThreadStartParams', 'v2/ThreadResumeParams', 'v2/TurnStartParams', 'v2/TurnSteerParams', 'v2/ThreadItem', 'v2/ModelListResponse']) copy(name + '.ts');
  console.log(`Generated ${seen.size} Codex protocol types.`);
} finally { rmSync(temp, { recursive: true, force: true }); }
