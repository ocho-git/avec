#!/usr/bin/env node
// Stop hook, started with asyncRewake. While the session is idle it holds a long poll against the
// local Avec daemon. When a comment arrives it prints it to stderr and exits 2, which wakes the session.
// It exits 0, silently, when the daemon is not running, the session is not in a lane, or a newer waiter took over.
// Plain JavaScript with no dependencies, so the plugin works wherever it is installed.
import { execFileSync } from 'node:child_process';
import { agentHeaders, base } from './key.mjs';

/**
 * True in a one-shot run (`claude -p "…"`). Such a run does not exit while this process lives, so it must
 * not wait there; there is no idle session to wake anyway, and the next prompt picks up waiting comments.
 * The environment names the entry point, but a nested run inherits its parent's, so the command line of
 * the Claude process above us is checked as well.
 */
function isOneShot() {
  if (process.env.CLAUDE_CODE_ENTRYPOINT === 'sdk-cli') return true;
  try {
    let pid = process.ppid;
    for (let depth = 0; depth < 5 && pid > 1; depth++) {
      const line = execFileSync('ps', ['-o', 'ppid=,args=', '-p', String(pid)], { encoding: 'utf8' }).trim();
      const [, parent, args] = /^(\d+)\s+(.*)$/s.exec(line) ?? [];
      if (!args) return false;
      if (/(^|\/)claude(\s|$)/.test(args.split(' --')[0] ?? '') || /claude\.app/.test(args)) {
        const printing = /\s(-p|--print)(\s|$)/.test(args);
        const streamingInput = /--input-format[= ]stream-json/.test(args);
        return printing && !streamingInput;
      }
      pid = Number(parent);
    }
  } catch {
    // Cannot tell: behave as an interactive session.
  }
  return false;
}

let input = '';
for await (const chunk of process.stdin) input += chunk;
let sessionId, mode;
try {
  const hook = JSON.parse(input);
  sessionId = hook.session_id;
  // The chat's permission mode as the Stop hook saw it, so the daemon knows it while the chat is idle.
  if (typeof hook.permission_mode === 'string' && /^[A-Za-z]{1,32}$/.test(hook.permission_mode)) mode = hook.permission_mode;
} catch {
  process.exit(0);
}
if (!sessionId) process.exit(0);
if (isOneShot()) process.exit(0);

// The daemon may restart while this session is idle. Keep asking for a couple of minutes before giving up,
// so a restart does not leave the session deaf to comments until its next turn.
const patienceMs = 120_000;
let unreachableSince = 0;

for (;;) {
  let response;
  try {
    response = await fetch(`${base}/wait?session=${encodeURIComponent(sessionId)}${mode ? `&mode=${encodeURIComponent(mode)}` : ''}`, { headers: agentHeaders() });
    unreachableSince = 0;
  } catch {
    unreachableSince ||= Date.now();
    if (Date.now() - unreachableSince > patienceMs) process.exit(0);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    continue;
  }
  if (response.status === 200) {
    process.stderr.write(await response.text());
    process.exit(2);
  }
  if (response.status !== 204) process.exit(0);
}
