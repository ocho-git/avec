#!/usr/bin/env node
// Claude Code's hooks, passed on to the daemon's /hooks route with the agent key (an http hook cannot read a file).
// It prints the daemon's answer as it came, which Claude Code reads the same way it reads an http hook's body:
// additionalContext, or a block. When Avec is down or slow it prints nothing and exits 0, so the session goes on.
// The first argument is how long to wait for the daemon, in milliseconds. `tools` after it says this hook set reports
// every tool call before and after it runs: the daemon vouches for a turn that only read only then. When it was sent
// goes along, so an answer that came too late counts as not seen.
// The plugin's own version goes along too: a chat keeps the plugin it started with, so after an update the daemon can
// tell it apart and say so.
import { readFileSync } from 'node:fs';
import { agentHeaders, base } from './key.mjs';

const started = Date.now();
const waitMs = Number(process.argv[2]) || 4000;
let plugin = '';
try { plugin = String(JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version ?? ''); } catch { /* Said by nobody. */ }
const params = new URLSearchParams(process.argv.includes('tools') ? { tools: '1', sent: String(started), wait: String(waitMs) } : {});
if (/^\d+\.\d+\.\d+$/.test(plugin)) params.set('plugin', plugin);
// How Claude Code was started (`cli`, `claude-desktop`, `sdk-cli` for `claude -p`…) and what kind of session it is: a
// run nobody types in never takes a project's chat link from the chat a person is typing in.
for (const [name, value] of [['entry', process.env.CLAUDE_CODE_ENTRYPOINT], ['kind', process.env.CLAUDE_CODE_SESSION_KIND]]) {
  if (value && /^[a-z0-9-]{1,40}$/.test(value)) params.set(name, value);
}
const query = params.size ? `?${params}` : '';
let input = '';
for await (const chunk of process.stdin) { input += chunk; if (input.length > 2_000_000) process.exit(0); }
try {
  const response = await fetch(`${base}/hooks${query}`, { method: 'POST', headers: agentHeaders({ 'content-type': 'application/json' }), body: input, signal: AbortSignal.timeout(waitMs) });
  const text = response.ok ? await response.text() : '';
  if (text.trim()) process.stdout.write(text + '\n');
} catch {
  // Avec is not running, or did not answer in time: never block the agent.
}
process.exit(0);
