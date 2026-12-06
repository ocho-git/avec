# Spike 17: a worktree session picked up as a lane

**Result: partial.** Not picked up today; the fix is small and shown. It lives in `lanes.ts` (the other thread's file). Run 29 November 2026 on a throwaway daemon and a throwaway repository.

## What was tried

A throwaway repository with `.avec/`, registered with the daemon; then `git worktree add -b feature`. Then:

| Step | Result |
| --- | --- |
| The plugin's `hello` from the worktree | "Open this project with avec setup first." Not a lane |
| Registering the worktree by hand (`POST /lanes`) | A second lane, titled after the folder (`s17-wt`), branch `feature`, its own `repoRoot` |

Why: `laneAt` matches `git rev-parse --show-toplevel`, which is the worktree's own folder.

`spikes/17-worktree-lane/sibling.mjs` finds the lane a worktree belongs to by the git folder they share (`--git-common-dir`). It found the parent for the throwaway worktree, and for this very session's worktree (`.claude/worktrees/seamless-f68930` → `~/Developer/avec`, branch `jip/seamless-f68930`), in 38 to 39 ms (two git calls; cache it per folder, as `laneAt` already does).

## What changes in the plan

- B1's "a worktree session is a lane" needs, in `lanes.ts`: when `laneAt` finds nothing, look for a registered lane with the same git common folder; if one exists, register the worktree as a lane of the same project, titled by its branch, not its folder. Your call 5 decides whether that happens by itself.
- The desktop app puts worktrees in `<repo>/.claude/worktrees/<name>`. `.avec/` is there only if it is committed; the plugin's "is this an Avec project" check must ask the daemon, not look for `.avec/`.
- The first build in such a lane is a new checkout: it asks once, as the plan says.

## Needs from the other thread

The `laneAt` fallback above, in `lanes.ts`. Nothing else.

## Needs Jip

Nothing for this spike until the fallback exists; then one desktop session in a worktree of zwaailicht, checking a second lane appears named after the branch.
