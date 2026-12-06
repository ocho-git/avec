# Spike 9: a short line, a note only Claude reads, and Avec's tool calls as one line

**Result: partial.** The split works headless; what a person sees in the app and the terminal **needs Jip**. `prompt.compose` is skipped on this Mac by a managed policy plugin. Run 29 November 2026, Claude Code 2.1.331, Haiku 5.5.

## What was tried

`spikes/9-quiet-delivery/`: a mod that, 1.5 s after the session starts, does what a delivery would:

1. `$.session.append` a `user` row: the thread id, the author's role, the fenced comment and a test word ("heron").
2. `$.session.append` a `system` row (a notice) with a different code word ("otter").
3. `$.prompt.submit` one short line: `Avec · Sara on Incident › Pay button: "Make this bigger"`.

It also adds a `prompt.compose` section with a rule word, registers a `reply` tool, and draws `mcp__s9__*` / `mcp__avec__*` tool rows as one dim line through `ui.render` on `ToolUse`. Run headless (`claude -p --input-format stream-json`, the session kept open) and with `claude plugin test`.

## Result

| What | Result |
| --- | --- |
| The note reaches Claude | Pass. Claude quoted "heron" and the thread. It arrives as a `<system-reminder>` headed "Note from the s9 plugin, not from the user" |
| The notice stays away from Claude | Pass. "otter" never came up; the notice is stored as a `system` row |
| The submitted line | Pass. A plugin's submit is stored as "The s9 plugin sent a message: …", so it is not shown as if the person typed it |
| The note rides with the line's request | Pass. The note was appended first and went out with the turn the line started |
| `$.ui.status` | Pass headless: arrives as `ui_status` in the stream ("Avec · linked · 0 waiting", then "Avec · 1 delivered") |
| `prompt.compose` | **Skipped here.** "cc-plugin-sec-default runs first and sent the event on past it": this Mac has managed settings, and that plugin keeps the system prompt to itself. A Mac without managed settings was not tried |
| Quiet tool line | Pass in `claude plugin test` on terminal, desktop, vscode and mobile: `Avec · replied on the canvas: "The pay button is 56 pt tall now."`; another tool is left to the engine |
| Tool registered at start | Listed in the first turn (33 ms after registering); Claude called it |

One side effect: the skipped-hook warning was put into the conversation as a task notification, which started a second turn. A plugin that is refused a hook costs a turn; do not hook what will be refused.

## What changes in the plan

- The three layers hold: line by `$.prompt.submit`, note by `$.session.append` (`user`), status by `$.ui.status`. Use them.
- **Standing rules cannot rely on the system prompt.** Where `prompt.compose` is refused (any Mac with managed settings), say the rules once, in the first note of the session, and keep them in the tool descriptions. Use `prompt.compose` only where it is not refused, and do not hook it at all when it would be (check `claude plugin validate` notes or the first refusal, then stop).
- The line Claude's app shows already names the plugin, so our line can drop "From Avec" boilerplate and start with who and where.

## Needs Jip (about two minutes each)

1. **Desktop app.** Add `"CLAUDE_CODE_PLUGIN_DIRS": "<repo>/spikes/9-quiet-delivery"` to the `env` block of `~/.claude/settings.json`, quit and reopen Claude, start a new Code session in any folder. Within two seconds a turn starts by itself. Check: (a) the line reads "Avec · Sara on Incident › Pay button…" and does not look like your own prompt; (b) the note is not shown, or is folded; (c) the reply tool row is one dim line "Avec · replied on the canvas: "done""; (d) the status line under the prompt shows "Avec · 1 delivered". Remove the `env` line afterwards.
2. **Terminal.** `claude --plugin-dir <repo>/spikes/9-quiet-delivery` in any folder. Same four checks; ctrl+o should show the full tool row.
