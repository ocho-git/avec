# Spike 11: the plugin starts the daemon

**Result: pass (headless).** Run 29 November 2026, Claude Code 2.1.331, on a throwaway daemon (own `AVEC_HOME`, port 4799).

## What was tried

`spikes/11-start-daemon/`: at `session.start`, `$.http.fetch` `/health`; when down, `$.process.run(['node', <cli>, 'start'])` with `AVEC_HOME` and `AVEC_PORT`, then `/health` again. Headless `claude -p` run, then the session ended.

## Measured

| What | Value |
| --- | --- |
| From "down" to `/health` answering | 1,025 ms |
| `avec start` exit | 0, "Avec is running on http://127.0.0.1:4799." |
| Daemon after the session ended | Still running (same pid) |
| Status line | "Avec · starting", then "Avec · started" |

`$.process.run` returns because `avec start` detaches the daemon with its output in `daemon.log`, so no pipe is held. `$.process.spawn` would be wrong: its child is killed when the module unloads.

## What changes in the plan

- "Avec down: the plugin starts it" works as designed. Use `$.process.run` on `avec start` (which prefers the LaunchAgent where it is installed), not `$.process.spawn`.
- The plugin needs to find `avec`: the install should leave its path where the plugin can read it (for example `~/Library/Application Support/Avec/bin`), since the session's PATH may not hold it.
- Session start waits on this (1 s here). Start it from a timer after `session.start` returns, so the chat never waits for Avec.

## Not tried

The desktop app (same engine; the only difference is its environment and PATH). Covered by spike 9's desktop check: if the status line shows there, this works there.
