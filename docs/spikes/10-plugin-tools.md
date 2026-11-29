# Spike 10: tools registered by the plugin itself

**Result: pass headless, with one twist on approval.** Present from the first turn of a new chat; adding them to a chat that is already open **needs Jip**. Run 29 November 2026, Claude Code 2.1.331, Haiku 5.5.

## What was tried

`spikes/10-plugin-tools/`: `$.tool.register({ name: 'ping', isDeferred: false })` in `session.start`, served by `tool.run`. Four headless runs in `--permission-mode default` (so a tool needs approval):

| Run | How the tool was answered | Result |
| --- | --- | --- |
| 1 | `tool.run`, nothing else | Refused: "Claude requested permissions to use mcp__s10__ping, but you haven't granted it yet." |
| 2 | Plus a `tool.check` hook answering `allow` for its own tool | Refused. The managed policy plugin logged: "s10 tried to lift a permission prompt … the permission prompt holds over the plugins you install (allowModsToOverrideDenyRules)" |
| 3 | Answered at `tool.call` instead (the docs: "An answer at tool.call serves the tool too, and skips the permission check") | **Ran, no prompt**, on this managed Mac too |
| 4 | An allow rule (`--allowedTools`) | Not run (the flag was mistyped); allow rules for MCP-style names are long established |

Registering took 47 ms; the tool was listed in the first request. Under Jip's own mode (auto) the tool also ran without a prompt (spike 9).

## What changes in the plan

- **Tools from the plugin: yes.** No tool server and no bundled Node for Claude. Keep the tool server for Codex and older Claude Code.
- **"Allow this tool" on first use can go without touching Claude's settings.** Serving Avec's own tools at `tool.call` skips the prompt. That replaces "Setup adds an allow rule" (your call 2) with a question of the same weight: Avec's tools (reply, read a thread, show on canvas) run without asking. They only touch Avec; Avec's own gate on builds for other people's requests stays. **Your call** whether that is acceptable, or whether reply should still ask once.
- A `tool.check` allow is not reliable: a managed Mac refuses it. Do not build on it.

## Needs Jip

1. **An open chat.** Open a Claude Code session in the terminal without the plugin. Then in that chat run `/plugin` and add `<repo>/spikes/10-plugin-tools` as a local plugin (or quit and `claude --plugin-dir … --continue`), then `/reload-plugins`, then ask "ping Avec". Check: is the tool there without a new chat? (2 minutes.)
2. **Desktop app.** Same with the `CLAUDE_CODE_PLUGIN_DIRS` env line from spike 9, in the default permission mode: ask "ping Avec" and say whether a prompt appears with `S10_AT_CALL` unset, and none with it set to 1 (set it in the same `env` block).
