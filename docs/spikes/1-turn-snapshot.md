# Spike 1: turn-end snapshot becomes a version

**Result: pass** (terminal, headless `claude -p`). Run 22 November 2026, Claude Code 2.1.170.

## What was tried

- A plugin (`spikes/1-turn-snapshot/plugin`) with three `http` hooks posting to `http://127.0.0.1:4517/hook`: `UserPromptSubmit`, `PostToolUse` on `Edit|Write`, and `Stop`.
- A 130-line Node daemon (`spikes/1-turn-snapshot/daemon.mjs`) that snapshots the working tree as a git tree through a private index, diffs it against the snapshot taken at `UserPromptSubmit`, and shows versions on a page that updates live.
- Three real turns in a throwaway clone of `sudokuadaycom`, loaded with `--plugin-dir`:
  1. An edit made with the Edit tool.
  2. A file created and a file deleted by a shell command.
  3. A turn that changed nothing.

## Done when: met

"Finishing a turn in a testbed makes a new version appear, with its changed files, without the model being asked."

| Turn | Version | Files | How found |
| --- | --- | --- | --- |
| 1 | 1 | `M README.md` | `PostToolUse` hook |
| 2 | 2 | `D components.json`, `A spike-shell.txt` | git only; no hook saw them |
| 3 | none | no change | correct |

The prompts never mentioned the daemon or versions. The page showed each version as the turn ended.

## Measured

| What | Value |
| --- | --- |
| Snapshot (read-tree, add -A, write-tree) on sudokuadaycom | 246 to 251 ms |
| Whole `Stop` hook round trip in the daemon | 285 to 288 ms |
| `PostToolUse` hook handling | under 1 ms |

The user's own index, working tree, stash list and branches were untouched (`git status` showed plain unstaged changes, nothing staged, no stash). Versions live on private refs (`refs/avec/versions/N`), and a file can be read back from one (`git show refs/avec/versions/2:spike-shell.txt`).

## What contradicts or sharpens the plan

- **Use a plain `http` hook, not `async`.** The research note recommended `Stop` with `async: true`. The hooks docs say `async` exists only on `command` hooks, and that in `claude -p` a running async hook is killed when the process exits. A blocking `http` hook costs about 0.3 s per turn and cannot be lost. If the daemon is down the hook is a non-blocking error, so the session is not disturbed.
- **`git stash create` is not needed.** A private index (`GIT_INDEX_FILE`) plus `write-tree` and `commit-tree` on a private ref also captures untracked files, which `git stash create` does not.
- **The before-snapshot at `UserPromptSubmit` matters.** Without it, changes a person makes between turns would be credited to the agent's next turn.
- The snapshot adds about 0.25 s to prompt submission too. Fine for this repo; a very large repo would want it measured again.

## Not covered

- Interactive terminal and desktop app sessions: covered in spike 2, which loads the same hooks there.
- Subagent turns (`SubagentStop`) and several sessions in one checkout.
- The snapshot does not include ignored files (by design: `node_modules`, build output).
