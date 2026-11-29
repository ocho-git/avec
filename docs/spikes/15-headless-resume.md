# Spike 15: resuming the same session headless, then opening the chat

**Result: pass for the headless half; opening it in the app needs Jip.** Run 29 November 2026, Claude Code 2.1.331, Haiku 5.5.

## What was tried

In a throwaway folder: `claude -p "Remember the word kiwi" --session-id <id>`, then `claude -p "What word…?" --resume <id>` twice, with no `--fork-session`.

## Result

| What | Result |
| --- | --- |
| Session id after each resume | The same id |
| Transcript files | One file, `<id>.jsonl`, growing with each turn (45 lines after three turns) |
| Memory across turns | "kiwi" both times |
| A resumed turn, wall time | 3 s (Haiku, one-word answer) |
| Each process | Writes a `session-owner` row (account and organization) at its start |

`wake.ts` already does this: it resumes without a fork when no chat holds the session (`lanes.sessionOpen`), and forks only when one does.

## What changes in the plan

- B1 stands on solid ground: a closed chat's session can be carried on headless, in the same file.
- The open question is only the hand-back: whether the app shows turns another process added while it was closed, and what happens if the person opens the chat while a headless turn is still running (the docs say two processes on one session can lose messages). Until Jip's check, keep today's rule: headless only while no chat holds it, and wait for a running headless turn to end before the chat takes over (the plugin's `hello` can be told "a turn is running, one moment").

## Needs Jip (about two minutes)

1. In a terminal, in any folder: `claude -p "Remember the word kiwi. Reply ok." --session-id $(uuidgen | tr A-Z a-z | tee /tmp/avec-s15)`.
2. `claude -p "Now remember plum too. Reply ok." --resume $(cat /tmp/avec-s15)`.
3. `claude --resume $(cat /tmp/avec-s15)` (interactive). Check both turns are shown, then ask "which two words?".
4. In the desktop app, open the Code tab's session list. Is that session there, with both turns? (It may only list sessions the app started; say which.)
