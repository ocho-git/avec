# Iterations: one screen, tried a few ways

**Built, first slice.** 24 November 2026. Deployed to avec.dev (b3b9dd5, version b180a92d). Asked for by Jip: "suggest an iteration of a screen, that claude then builds as an A or B (or c, d...) that keeps both", and decide between them in some creative way. The proposal that led here is in the shared notes (`iterations-proposal.md`).

Words: an **iteration** is the ask; its **takes** are A, B, C and D.

## How it works

1. **Asking.** Select a still, then "Try a few ways…" in its panel: what to try, and 2, 3 or 4 takes. It is an op, `iteration.asked`, so it works from the Mac's own page now and from the room once the room is deployed with it. Only someone who may prompt the lane's agent (level 2, or the owner) can ask; the room checks, and the Mac checks again.
2. **Forking.** The Mac makes a version of the working copy as it is (`syncVersion`), and adds one git worktree per take from that version's ref, under `takes/<iteration>/<letter>` in Avec's own folder (`~/.avec/takes` before December 2026, moved once on update). That is outside any project, so no other project's instructions reach the agent.
3. **Directions.** One short agent run, with no tools, reads the screen's source and writes one line per take ("Big number: …"). They are logged with the takes (`iteration.planned`) and shown at once.
4. **Building.** Every take's agent runs at the same time, headless, each in its own worktree, told its own direction and the others'. Claude may read and edit files and nothing else; Codex runs in its workspace sandbox. Nobody can approve a tool from here, so nothing that needs approval is offered.
5. **Keeping.** When a take's run ends, its worktree is snapshotted and kept on `refs/avec/takes/<iteration>/<letter>`, and logged as a version whose `laneId` is the take's own id. So a take's version and stills sit beside the lane's and never mix with them: the lane's grid, versions, "changed since my last look" and the agent's cursor all ignore them without being told.
6. **Stills.** Previews only, one take at a time in the lane's simulator: the take's preview host is built from its worktree, then the screen asked about and every other state whose code the take changed (from the lane's coverage records) are taken. Each is compared with the lane's still of the same state.
7. **Deciding.** The takes view, over the canvas:
   - **Side by side:** the original, then A, B, C, a row per screen. A state a take did not touch shows the original, faded, marked "Same".
   - **One at a time:** one still large. 0 is the original, 1 to 4 the takes, ←/→ step through them, ↑/↓ the screens. Cutting in place is where the eye catches the difference.
   - **Wipe:** W wipes the shown take against the one shown before it (A against B, or against the original), dragged across.
8. **Picking.** "Pick B" applies B's change (fork to take, as a patch) to the lane's working copy only: the person's index and branch are untouched. That makes a new version of the lane, "Picked B: …", and the lane's stills are retaken as after any turn. The worktrees and builds go; every take's ref and stills stay. "None of these" lets them all go. If the lane has changed the same lines since, the pick is refused with a note and the iteration stays open. A pick waits while the lane's own agent is mid-turn.

| Piece | Where |
| --- | --- |
| `Iteration`, `Take`; the ops; the reducer | `packages/protocol/src/records.ts`, `ops.ts`, `state.ts` |
| Who may ask and pick | `admit.ts` (canvas to log holder), `share.ts` (host to room) |
| Worktrees, directions, parallel runs, refs, pick, clean-up | `packages/daemon/src/iterate.ts` |
| The agent drivers: `claude`, `codex`, or any command | `runAgent` in `iterate.ts`; chosen by `takeAgent` in `settings.json`, the model by `takeModel` (Claude defaults to `claude-opus-5-5`, never the person's own default) |
| Stills of a take | `captureTake` in `packages/daemon/src/server.ts`; `baseline` in `capture/stills.ts` |
| Rows, status lines | `packages/canvas/src/model/takes.ts` |
| The takes view, the ask form, the notice | `packages/canvas/src/ui/Takes.tsx`, `Inspector.tsx`, `App.tsx` |
| Tests | `packages/daemon/test/iterate.test.ts` (real git, stand-in agent), `packages/canvas/test/takes.test.ts` |

## Tried on zwaailicht

24 November 2026, on the `avec/canvas` worktree, simulator "Avec · zwaailicht" (iPhone, iOS 27), M4 Max.

**No real agent could run at the time.** This Mac's `claude` answered "out of usage credits" (found later: it was the terminal's own Claude, 2.1.170 from Homebrew, defaulting to Fable from `~/.claude/settings.json`; only Fable said that, the plan's limits were fine, and that CLI was too old for Opus 5.5), and Codex 0.142.5 refuses its configured model (needs a newer CLI; older models are refused on a ChatGPT login). So the try used the `command` driver with a stand-in script: three fixed directions, and one fixed edit per take to the live status pill on the incident screen (a big number; plain grey words; a solid green pill with a stopwatch). Everything else was real: the ask from the canvas, worktrees, refs, builds, stills, the takes view, the pick.

It ran on a second, private daemon (its own data folder, port 4848, not shared), so Jip's running daemon and avec.dev were not touched. That daemon's first capture of the lane: 49 stills in 367 s, clean build with coverage.

| What | Measured |
| --- | --- |
| Ask to takes view open, with the three directions | at once (stand-in: 0 s; a real agent's planning run is not measured) |
| Worktree per take (`git worktree add`) | under 0.2 s each |
| Building a take's preview host from nothing | about 45 s each (a fresh build folder per take) |
| Stills per take | 6 (the incident screen's 6 states; coverage found nothing else that ran the changed lines), about 75 s |
| All 3 takes, stand-in agent | 6 min 16 s, takes photographed one after another |
| Pick to lane version | under 1 s; then the lane retook 6 of 30 states and 1 of 5 flows, as after any turn |

What it showed:

- **The view reads.** Original, A, B, C side by side, a row per state. Cutting with 0 to 3 on one still is the clearest way to see a small change; the wipe works between any two.
- **Stills are the slow part, not git.** Per take it is a clean preview-host build plus the stills, in one simulator. With real agents (minutes each, in parallel) this may hide behind the agents; with fast takes it dominates. A copy-on-write clone of the lane's build folder per take might cut the 45 s (not tried).
- **One take failed its stills once** ("the operation was aborted due to timeout": the simulator's accessibility tree took over 15 s). A take that built now stays pickable, with a note that some stills did not come.
- The pick changed only the working copy, not the index. All three refs stayed (`refs/avec/takes/<iteration>/A…C`), `~/.avec/takes` was left empty, and `git worktree list` was back to the two it had before. The stand-in's edit was then undone by hand in zwaailicht, so the testbed is as it was.

## Fixed after the try

The Homebrew CLI was upgraded to 2.1.331. Claude takes now run at medium effort on `takeModel` if it is set, else on the model the lane's own agent last answered with (read from its session's transcript, which the hooks point to), else Opus 5.5. When Claude refuses a model nobody named (a Fable limit, or a model too new for the CLI), that run is done again on Opus 5.5.

Measured with real Claude on a toy SwiftUI repository, the lane's model set to Fable (refused, so Opus 5.5): 2 takes in 22 s, the directions in 6 s and both takes side by side in about 15 s. The two came out really different (a live ticking timer; "Actief sinds 14:32" from a new start date). No real take of zwaailicht has been built yet.

## Not built yet

- Blind picks by everyone on the canvas, revealed by the asker.
- Playing a take in the simulator (swap the installed build).
- Flows for takes; only preview stills are taken.
- Editing the directions before the takes are built.
- "@claude 3 ways" in a comment.
- "Keep as lane": a take carried on as a lane of its own (step 5).
- A comment on a take's still ("@claude this, in B").
