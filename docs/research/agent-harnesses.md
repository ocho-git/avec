# Driving and attaching to agents

Researched 22 November 2026 from official docs and repos. The Claude Code column was not re-verified here; see `claude-code-integration.md`.

## Recommendation

One internal driver interface, three implementations:

1. **Claude, native**, through the Agent SDK.
2. **Codex, native**, through one `codex app-server` process per user, over stdio.
3. **Generic**, an Agent Client Protocol (ACP) client on `@agentclientprotocol/sdk` version 1, for Cursor, OpenCode, Antigravity, Copilot CLI, Goose and others.

Model our own event schema on ACP's `session/update` (tool call with kind, status, locations, diff) plus Codex-style turn and usage events.

Going through ACP for Codex only removes features, because the Codex ACP adapter itself wraps the app server.

## Codex

| Interface | Gives | Verdict |
| --- | --- | --- |
| `codex app-server` | Newline-delimited JSON-RPC over stdio. Threads, turns, streamed items, approvals, auth | Use this |
| `codex exec --json` / `@openai/codex-sdk` | JSONL events, `exec resume <id>`, `--image` | One-shot only: no interactive approvals, no steering |
| `codex mcp-server` | Removed | Gone |

App server methods:

- **Threads:** `thread/start` (takes `cwd`, `model`, `approvalPolicy`, `sandbox`), `thread/resume`, `thread/fork`, `thread/list`, `thread/read`, `thread/inject_items`.
- **Turns:** `turn/start`, `turn/steer` (needs `expectedTurnId`), `turn/interrupt`.
- **Input items:** `text`, `image` (url), `localImage` (path), `skill`, `mention`.
- **Events:** `turn/started`, `turn/completed`, `item/started`, `item/completed`, `item/agentMessage/delta`, `turn/diff/updated`, `thread/tokenUsage/updated`.
- **Item types:** `commandExecution`, `fileChange` (each change has `path`, `kind`, `diff`), `mcpToolCall`, `webSearch`, `reasoning`, `plan`.
- **Approvals (server to client):** `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`. Decisions: `accept`, `acceptForSession`, `decline`, `cancel`.
- **Schema pinning:** `codex app-server generate-ts` or `generate-json-schema` emits types for the installed version.

Caveats:

- OpenAI's docs call the app server both "the interface Codex uses to power rich clients" and experimental, subject to change without notice. Pin a version.
- Auth: one cached login per `CODEX_HOME`. For several people on one Mac, use one `CODEX_HOME` and one app-server process each, with file credential storage. This is inferred, not tested.
- Instructions: `AGENTS.md`, discovered from `$CODEX_HOME` then project root down to the working directory.
- Plugins: `plugin.json` bundling `skills/`, `mcp.json` and `hooks/hooks.json`. `.claude-plugin/marketplace.json` is also read, so one repo can serve Claude and Codex.

## Agent Client Protocol

- Run jointly by Zed and JetBrains. Apache-2.0. Version 1 is what agents speak; version 2 went to preview on 20 November 2026.
- **Sessions:** `session/new` (`cwd`, `mcpServers`, optional `systemPrompt`), `session/load`, `session/resume`, `session/close`.
- **Prompting:** `session/prompt` with content blocks; images only if the agent advertises `promptCapabilities.image`. `session/cancel`.
- **Streaming:** `session/update` with `agent_message_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`. Tool calls carry `kind`, `status`, `locations` and diffs (`path`, `oldText`, `newText`).
- **Approvals:** `session/request_permission` with `allow_once`, `allow_always`, `reject_once`, `reject_always`.
- **Agents:** Cursor (`agent acp`), OpenCode (`opencode acp`), Antigravity (`agy acp`), Gemini CLI (`gemini --acp`), Copilot CLI, Goose, and adapters for Claude and Codex.

What ACP loses against native:

- No mid-turn steering or queueing in version 1.
- Usage is context used and size, not per-turn tokens.
- No hook configuration, no plugin install, and login happens through the agent's own CLI first.
- Coverage varies: Cursor's ACP page documents no image input; OpenCode cannot replay on resume.

## What differs between agents

| | Claude | Codex | Generic |
| --- | --- | --- | --- |
| Prompt with images | Yes | Yes | Where advertised |
| Live activity and diffs | Yes | Yes | Coarser |
| Approvals from our UI | Yes | Yes | Yes |
| Redirect mid-task | Yes | Yes (`turn/steer`) | No |
| Wake an idle attached session | Yes (`asyncRewake`) | No | OpenCode only |

## Hooks in other harnesses

| | Codex | Cursor | Gemini CLI | OpenCode |
| --- | --- | --- | --- | --- |
| Config | `hooks.json` in `$CODEX_HOME` or `.codex/` | `.cursor/hooks.json` | `settings.json` | JS/TS plugin |
| Prompt submit | `UserPromptSubmit`: block, inject | `beforeSubmitPrompt`: block only | `BeforeAgent`: block, inject | `prompt`: rewrite |
| Post-tool | `PostToolUse`: inject | `postToolUse`: inject; `afterFileEdit`: observe | `AfterTool`: inject | `execute.after` |
| Turn end | `Stop`: `decision: "block"` continues | `stop`: `followup_message` | `AfterAgent` | none documented |
| Wake idle session | No | No | No | Yes |

Codex hooks must be trusted through `/hooks` before they run. Whether they fire under the app server is not stated.

## Attach mode, in order of fidelity

1. A plugin per harness that installs hooks posting to the daemon, plus our MCP server and an `AGENTS.md` or skill snippet.
2. Transcript tailing, using the path from the hook payload, as enrichment only. Formats are not stable.
3. Git and file-system watching as the floor for everything.

Transcripts on disk: Claude Code under `~/.claude/projects/<project>/<session>.jsonl`; Codex under `~/.codex/sessions`.

## Other facts

- MCP has no standard way to push a message into a session.
- Gemini CLI was replaced by Antigravity CLI (`agy`) for consumer accounts on 18 June 2026.
- Reference adapters worth reading (Apache-2.0): `agentclientprotocol/claude-agent-acp`, `agentclientprotocol/codex-acp`.

## Sources

- https://learn.chatgpt.com/docs/app-server
- https://learn.chatgpt.com/docs/hooks
- https://learn.chatgpt.com/docs/non-interactive-mode
- https://github.com/openai/codex/blob/main/sdk/typescript/README.md
- https://developers.openai.com/plugins/build/plugins
- https://agentclientprotocol.com/get-started/agents.md
- https://agentclientprotocol.com/protocol/v1/prompt-turn.md
- https://agentclientprotocol.com/protocol/v1/tool-calls.md
- https://github.com/agentclientprotocol/codex-acp
- https://cursor.com/docs/agent/hooks
- https://cursor.com/docs/cli/acp
- https://opencode.ai/docs/acp/
- https://antigravity.google/docs/hooks/
