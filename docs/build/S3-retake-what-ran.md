# Step 3: retaking only the stills a change touches

**Built.** 23 November 2026. Asked for by Jip after watching a capture retake every still. The reasoning and the first measurements are in `docs/spikes/7-coverage.md`.

## How it works

1. The lane's app and its preview host are built with the compiler's coverage counters (`CLANG_COVERAGE_MAPPING=YES CLANG_ENABLE_CODE_COVERAGE=YES` on the `xcodebuild` line; the project is not touched).
2. Each still is drawn by a launch with counters of its own. When the picture is taken the daemon reads which functions ran and keeps that, with the git tree the source was at, in `~/Library/Application Support/Avec/coverage/<lane>/`. It stays on this Mac and is never sent to a canvas.
3. After a turn, each still is compared with the tree it was drawn from, which may be several versions back. It is retaken when:
   - a function it ran has a changed line, or a line was put inside one;
   - its own `#Preview` changed;
   - a changed line is outside every function (a constant, a stored property, a type's header): the counters cannot see who reads those, so every still is retaken;
   - a changed file is not Swift (an asset, a string table, the project);
   - nothing is known about what it ran, or it has no picture yet.
4. It is not retaken for: comments and empty lines, a new file, a new `#Preview` for another state, a function it never ran, files under `.avec/` and `docs/`.
5. A flow keeps one set of counters for the whole walk. Each step remembers everything that ran up to it. A flow is walked whole when any of its steps needs retaking.
6. The preview host is built only when a preview still is needed (or one is open live); the app only when a flow is.

| Piece | Where |
| --- | --- |
| Counters per launch, reading them, the rule, the records on disk | `packages/daemon/src/capture/coverage.ts` |
| Build settings | `packages/daemon/src/capture/build.ts` |
| Recording per preview state and per flow step | `previews.ts`, `flows.ts` |
| Deciding after a turn | `capture()` in `packages/daemon/src/server.ts` |

The file rule this replaces (`affected.ts`) is gone. It retook too much for shared files and too little for view files that other screens also draw.

## Measured on zwaailicht

Simulator "Avec · zwaailicht", 30 preview states and 5 flows (18 steps). Each change was made as a stand-in agent turn on the real lane (the hooks a turn sends, around one edit), then put back.

| What | Result |
| --- | --- |
| Full capture with counters | 49 stills in 278 s. Without counters it was about 300 s, so no slower |
| Records kept | 48: all 30 states and 18 flow steps |
| One line inside the urgency strip (`IncidentDetail.swift`) | 6 of 30 states (the incident screen's six) and the flow that opens an incident: 9 stills, 108 s |
| One line in a shared model file (`Extras.swift`) | 0 states. The file rule retook all 49 stills for this |
| A comment added inside the sheet header, which 20 states draw | Nothing retaken, nothing built |

Found on the way:

- **A flow with a step that cannot be reached was walked at every change**, because that step had no record. It now keeps what had run where the walk stopped, and is tried again when that code changes. Before the fix the first two trials each walked `siren-check` as well (4 extra stills, about 35 s).
- **One preview still came out different with the same code.** "Incident: Cleared" was marked changed when the edit was put back. Not looked into; probably something that moves.
- The trials left six versions named "Retake test 1" to "6" in the lane's log.

## Known limits

- **Declarations retake everything.** Changing a constant such as `Theme.Spacing.s` retakes all stills. That is right for the theme, and more than needed for a constant one screen reads.
- **Data that is not code.** A still that reads a JSON fixture depends on it without running anything in it. Any non-Swift file changing retakes everything, which covers it bluntly.
- **Rows that were never on screen.** A one-screen still knows nothing about content below the fold. Tall stills scroll, so theirs is recorded.
- **A manual `avec capture` still takes everything.** It is the way to start over.
- **Web lanes** have no counters yet and are retaken in full.
