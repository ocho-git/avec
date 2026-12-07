// The plugin's hook tests (packages/plugin/hooks/*.test.ts) run in Claude Code's own mod test runner, `claude plugin
// test`, with a scratch HOME and Claude config folder: never the owner's own. Without Claude Code it says so and
// passes, except in CI, where Claude Code is installed first and its absence fails the run.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = fileURLToPath(new URL('../packages/plugin', import.meta.url));
if (spawnSync('claude', ['--version'], { stdio: 'ignore' }).status !== 0) {
  console.log('Plugin hook tests skipped: Claude Code is not installed.');
  process.exit(process.env.CI ? 1 : 0);
}
const home = mkdtempSync(join(tmpdir(), 'avec-plugin-test-'));
const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), AVEC_TEST_GUARD: '1' };
for (const k of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT']) delete env[k];
const result = spawnSync('claude', ['plugin', 'test', plugin], { env, stdio: 'inherit' });
rmSync(home, { recursive: true, force: true });
process.exit(result.status ?? 1);
