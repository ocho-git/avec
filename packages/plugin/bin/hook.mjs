#!/usr/bin/env node
// Claude Code's hooks, passed on to the daemon's /hooks route with the agent key (an http hook cannot read a file).
// It prints the daemon's answer as it came, which Claude Code reads the same way it reads an http hook's body:
// additionalContext, or a block. When Avec is down or slow it prints nothing and exits 0, so the session goes on.
// The first argument is how long to wait for the daemon, in milliseconds. `tools` after it says this hook set reports
// every tool call before and after it runs: the daemon vouches for a turn that only read only then. When it was sent
// goes along, so an answer that came too late counts as not seen.
// The plugin's own version goes along too: a chat keeps the plugin it started with, so after an update the daemon can
// tell it apart and say so.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHeaders, base, keyDir } from './key.mjs';

const started = Date.now();
const waitMs = Number(process.argv[2]) || 4000;
let plugin = '';
try { plugin = String(JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version ?? ''); } catch { /* Said by nobody. */ }
const params = new URLSearchParams(process.argv.includes('tools') ? { tools: '1', sent: String(started), wait: String(waitMs) } : {});
if (/^\d+\.\d+\.\d+$/.test(plugin)) params.set('plugin', plugin);
let input = '';
for await (const chunk of process.stdin) { input += chunk; if (input.length > 2_000_000) process.exit(0); }
// How Claude Code was started (`cli`, `claude-desktop`, `sdk-cli` for `claude -p`…) and what kind of session it is: a
// run nobody types in never takes a project's chat link, nor is handed its comments. A `claude -p` started from inside
// a chat inherits that chat's entry point, so a prompt or a chat's end also looks at the Claude process above (as
// wait.mjs does), once per session and process.
let entry = process.env.CLAUDE_CODE_ENTRYPOINT;
let hook = {};
try { hook = JSON.parse(input); } catch { /* Sent on as it came. */ }
if ((hook.hook_event_name === 'UserPromptSubmit' || hook.hook_event_name === 'SessionEnd') && typeof hook.session_id === 'string' && /^[A-Za-z0-9_-]{6,100}$/.test(hook.session_id) && entry !== 'sdk-cli' && oneShot(hook.session_id)) entry = 'sdk-cli';
for (const [name, value] of [['entry', entry], ['kind', process.env.CLAUDE_CODE_SESSION_KIND]]) {
  if (value && /^[a-z0-9-]{1,40}$/.test(value)) params.set(name, value);
}
const query = params.size ? `?${params}` : '';

/** Whether the Claude process above runs one-shot (`-p`, not fed a stream): kept beside the session and its process. */
function oneShot(session) {
  // In Avec's own folder, never a shared one another account could plant a link in.
  const dir = join(keyDir, 'hook-notes');
  const cache = join(dir, `oneshot-${session}-${process.ppid}`);
  try { return readFileSync(cache, 'utf8') === '1'; } catch { /* Not looked at yet. */ }
  let found = false;
  try {
    let pid = process.ppid;
    for (let depth = 0; depth < 5 && pid > 1; depth++) {
      const line = execFileSync('/bin/ps', ['-o', 'ppid=,args=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000 }).trim();
      const [, parent, args] = /^(\d+)\s+(.*)$/s.exec(line) ?? [];
      if (!args) break;
      if (/(^|\/)claude(\s|$)/.test(args.split(' --')[0] ?? '') || /claude\.app/.test(args)) {
        found = /\s(-p|--print)(\s|$)/.test(args) && !/--input-format[= ]stream-json/.test(args);
        break;
      }
      pid = Number(parent);
    }
  } catch { /* Cannot tell: as a chat someone types in. */ }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Notes older than a day are of chats long gone.
    for (const name of readdirSync(dir)) { const at = join(dir, name); if (Date.now() - statSync(at).mtimeMs > 86_400_000) rmSync(at, { force: true }); }
    writeFileSync(cache, found ? '1' : '0', { mode: 0o600 });
  } catch { /* Looked at again next time. */ }
  return found;
}
try {
  const response = await fetch(`${base}/hooks${query}`, { method: 'POST', headers: agentHeaders({ 'content-type': 'application/json' }), body: input, signal: AbortSignal.timeout(waitMs) });
  const text = response.ok ? await response.text() : '';
  if (text.trim()) process.stdout.write(text + '\n');
} catch {
  // Avec is not running, or did not answer in time: never block the agent.
}
process.exit(0);
