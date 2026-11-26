#!/usr/bin/env node
// Codex supports command hooks. Managed panel turns already report their lifecycle through app-server events.
if (process.env.AVEC_MANAGED === '1') process.exit(0);
let input = '';
for await (const chunk of process.stdin) { input += chunk; if (input.length > 2_000_000) process.exit(0); }
try {
  const event = JSON.parse(input);
  if (!event.session_id || !event.cwd) process.exit(0);
  const response = await fetch(`${process.env.AVEC_DAEMON || 'http://127.0.0.1:4747'}/hooks`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ ...event, agent: 'codex', session_id: `codex:${event.session_id}` }),
  });
  if (response.ok) { const text = await response.text(); if (text.trim()) process.stdout.write(text + '\n'); }
} catch { /* Avec may be closed. Never break the owner's terminal session. */ }
