#!/usr/bin/env node
// Claude Code's hooks, passed on to the daemon's /hooks route with the agent key (an http hook cannot read a file).
// It prints the daemon's answer as it came, which Claude Code reads the same way it reads an http hook's body:
// additionalContext, or a block. When Avec is down or slow it prints nothing and exits 0, so the session goes on.
// The first argument is how long to wait for the daemon, in milliseconds.
import { agentHeaders, base } from './key.mjs';

const waitMs = Number(process.argv[2]) || 4000;
let input = '';
for await (const chunk of process.stdin) { input += chunk; if (input.length > 2_000_000) process.exit(0); }
try {
  const response = await fetch(`${base}/hooks`, { method: 'POST', headers: agentHeaders({ 'content-type': 'application/json' }), body: input, signal: AbortSignal.timeout(waitMs) });
  const text = response.ok ? await response.text() : '';
  if (text.trim()) process.stdout.write(text + '\n');
} catch {
  // Avec is not running, or did not answer in time: never block the agent.
}
process.exit(0);
