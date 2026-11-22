# Claude Code integration

Researched 22 November 2026 from the official Claude Code docs. "Verified" means read in the docs that day. Items under "Unconfirmed" were not.

## Summary

- **Canvas updates after each turn:** a `Stop` hook. It does not depend on the model remembering anything.
- **Feedback into a running session:** hooks inject at hook points; an async hook with `asyncRewake` can wake an idle session. Channels are the cleaner push path but are a research preview.
- **Packaging:** a plugin (skills, hooks, MCP servers, agents), installed with `/plugin install`.

## Agent to canvas

Common fields on every hook event: `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`, `prompt_id`. Subagent hooks also get `agent_id` and `agent_type`.

| Event | Useful payload |
| --- | --- |
| `PostToolUse` | `tool_name`, `tool_input`, `tool_response`, `tool_use_id`. For Write, Edit and Read, `tool_input.file_path` is absolute. Matchers filter by tool name, e.g. `Edit\|Write` |
| `PostToolBatch` | `tool_calls[]`, once per batch of tool calls |
| `Stop` | `stop_hook_active`, `last_assistant_message`, `background_tasks`. Prefer `last_assistant_message` over the transcript, which may lag |
| `SubagentStop` | `agent_id`, `agent_type`, `agent_transcript_path`, `last_assistant_message` |
| `SessionStart` | `source`: `startup`, `resume`, `clear`, `compact` or `fork` |
| `UserPromptSubmit` | `prompt`, `session_title` |
| `FileChanged` | `file_path`, `event`. Matcher is a list of literal filenames, so it cannot watch a tree |

Hook types: `command` (JSON on stdin, supports `async` and `asyncRewake`, default timeout 600 s), `http` (POSTs the JSON), `mcp_tool`, `prompt`, `agent`.

Recommended: a `Stop` hook with `async: true`, type `http` or `command`, pointed at the local daemon, paired with a `PostToolUse` hook on `Edit|Write` that records each `tool_input.file_path`.

Limits:

- Hooks cannot see file changes made through Bash. Use `git status` or a snapshot at `Stop`.
- The same events fire in the terminal, IDE extensions and the desktop app. Cloud sessions do not read local settings.

## Canvas to agent

| Path | How | Limits |
| --- | --- | --- |
| `UserPromptSubmit` `additionalContext` | Injects waiting comments when the user next submits a prompt | Only at prompt time; text only |
| `Stop` with `decision: "block"` and a `reason` | Keeps Claude working at the end of a turn | Capped at 8 consecutive continuations |
| `PostToolBatch` / `PostToolUse` `additionalContext` | Injects mid-turn, before the next model call | Only while a turn is running |
| Async hook with `asyncRewake: true` | Exit code 2 wakes an idle session. A long-polling process can deliver a comment this way | How long an async hook may run was not confirmed. Twombly uses a 3600 s timeout |
| Channels | An MCP server declaring `capabilities.experimental['claude/channel']` emits `notifications/claude/channel` with `content` and `meta` | Research preview. Needs `claude --channels ...`; custom channels need `--dangerously-load-development-channels`. Interactive only. Desktop support unconfirmed |
| `claude -p --resume <session_id>` | A headless turn on an existing session | Concurrency with an open terminal session is undocumented |
| Agent SDK streaming input | Push messages, including base64 image blocks, into a session your own code launched | Not for an existing terminal session |

Images: hook context is text only. Write the image to a file and reference its path.

## Packaging

- A plugin is a directory with `.claude-plugin/plugin.json`. It can hold `skills/*/SKILL.md`, `agents/`, `hooks/hooks.json` and `.mcp.json`.
- Install with `/plugin install name@marketplace`, or `claude plugin install` from a shell. Add a marketplace with `/plugin marketplace add <owner/repo>`.
- In the desktop app, plugins install from the **+** menu and load in local sessions.
- An `npx <tool> init` that writes `.mcp.json`, hooks and a skill also works, without updates or scopes.

## Versioning

- Claude Code's own checkpoints are created before each prompt, cover only its file-editing tools, and expose no API to hooks.
- For our versions: snapshot at `UserPromptSubmit` (before) and at `Stop` (after), stored with `git stash create` or a private index so the user's index is untouched.

## Security

- Treat all canvas and teammate feedback as untrusted input. Gate on the sender, not the room.
- Anyone who can answer a permission relay can approve tool calls. Only the machine owner should.
- Bind local HTTP servers to `127.0.0.1`.

## First-party features that overlap

- **Artifacts:** published pages with versions and comments that reach the session ("Send to Claude").
- **Desktop Browser pane:** starts dev servers from `.claude/launch.json`, screenshots, element selection.
- **Desktop diff view:** line comments sent back to Claude.
- **Desktop iOS Simulator pane:** streams the simulator and lets Claude drive it. Local only, no annotation.

## Unconfirmed

- Channel support in the desktop app and IDEs, and any image path for channels.
- Maximum run time of async hooks.
- Whether `asyncRewake` wakes a session in the desktop app.

## Sources

- https://code.claude.com/docs/en/hooks.md
- https://code.claude.com/docs/en/hooks-guide.md
- https://code.claude.com/docs/en/channels.md
- https://code.claude.com/docs/en/channels-reference.md
- https://code.claude.com/docs/en/headless.md
- https://code.claude.com/docs/en/agent-sdk/streaming-input.md
- https://code.claude.com/docs/en/checkpointing.md
- https://code.claude.com/docs/en/plugins/overview.md
- https://code.claude.com/docs/en/desktop.md
- https://code.claude.com/docs/en/artifacts.md
