#!/usr/bin/env node
// Codex supports command hooks. Managed panel turns already report their lifecycle through app-server events.
// It only calls the daemon's agent route /hooks, with the agent key, and never holds the owner's key.
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { agentHeaders, base } from './key.mjs';
if (process.env.AVEC_MANAGED === '1') process.exit(0);
let input = '';
for await (const chunk of process.stdin) { input += chunk; if (input.length > 2_000_000) process.exit(0); }
let event;
try { event = JSON.parse(input); } catch { process.exit(0); }
if (!event?.session_id || !event.cwd) process.exit(0);
try {
  const response = await fetch(`${base}/hooks`, {
    method: 'POST', headers: agentHeaders({ 'content-type': 'application/json' }), signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ ...event, agent: 'codex', session_id: `codex:${event.session_id}` }),
  });
  if (response.ok) { const text = await response.text(); if (text.trim()) process.stdout.write(text + '\n'); }
} catch {
  // Avec may be closed. Never break the owner's session; in a checkout set up for Avec, say so once per chat.
  if (event.hook_event_name === 'UserPromptSubmit' && inProject(event.cwd)) {
    const marker = join(tmpdir(), `avec-down-${createHash('sha256').update(String(event.session_id)).digest('hex').slice(0, 16)}`);
    if (!existsSync(marker)) {
      try { writeFileSync(marker, ''); } catch { /* Then it may be said again. */ }
      process.stdout.write(JSON.stringify({ systemMessage: "Avec isn't running. Run `avec start`." }) + '\n');
    }
  }
}

function inProject(dir) {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, '.avec'))) return true;
    if (dirname(at) === at) return false;
  }
}
