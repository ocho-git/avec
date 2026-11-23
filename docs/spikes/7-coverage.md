# Spike 7: which stills does a change need retaken?

**Result: pass.** The compiler's coverage counters say exactly which code ran while a still was drawn. Reading the source cannot. Run 23 November 2026 on zwaailicht (30 preview states, 35 Swift files), Xcode 27.1, simulator "Avec · zwaailicht".

Jip asked for this after watching a full capture retake everything: only take a new still when the screen's code, or code it depends on, changed.

## What does not work: reading the code

Two versions were built and measured, then removed.

| Rule | What a change retakes |
| --- | --- |
| Follow names file by file | Every screen reaches 25 of the 35 files |
| Follow names declaration by declaration (173 declarations, each state rooted at its own `#Preview`) | A change to any view retakes 25 of 30 states; 18.6 on average |

The reason is not sloppiness in the rule. Previews sit inside the app's navigation container, and that container names every screen it can push. By the code, each screen "uses" all the others. Only running it shows that the Menu still never draws the incident screen.

## What works: what ran

- Build the preview host with `CLANG_COVERAGE_MAPPING=YES CLANG_ENABLE_CODE_COVERAGE=YES` on the `xcodebuild` line. Nothing changes in the app's project.
- Launch each preview with `LLVM_PROFILE_FILE=…/run-%c.profraw` (passed as `SIMCTL_CHILD_LLVM_PROFILE_FILE`). `%c` keeps the counters in the file while the app runs, so ending the app from outside loses nothing.
- `llvm-profdata merge`, then `llvm-cov export` on the app's `.debug.dylib`: every function, with how often it ran.

Scripts: `spikes/7-coverage/run.mjs` (one state), `all.mjs` (all states and the sums below).

### Measured

| What | Value |
| --- | --- |
| Build of the host with counters, into an empty folder | 13 s |
| Extra time per still | none seen: 3.3 s per state, the same as without |
| Reading one profile | 30 to 45 ms |
| Functions of the app's own source | 961 |
| Functions that ran for one still | 56 (alert rows) to 327 (incident, live) |
| Functions that ran in every still | 48 |

What a change would retake, of 30 states:

| Change | By what ran | Rule in use today |
| --- | --- | --- |
| Somewhere in one file, averaged over the 33 app files | 13.4 | 24.5 |
| One function that ran in some still (537 of them) | 11.0 on average, 6 in the middle | not known at this level |
| `Data/PoliceFigures.swift` | 1 | 30 |
| `Models/Extras.swift` | 4 | 30 |
| `Views/SheetHeader.swift` | 20 | 30 |
| `Design/Theme.swift` | 29 | 30 |
| `Views/IncidentDetail.swift`, anywhere in it | 11 | 6 |
| `Views/Pins.swift`, anywhere in it | 25 | 2 |

### Today's rule misses stills

The last two rows are the important ones. Today's rule says a view file touches only the screens the map lists for it. But `IncidentDetail.swift` also holds three functions (around line 655) that the nearby list and the time machine draw, and `Pins.swift` is drawn by 25 states. A change there leaves stale stills on the canvas today, with nothing saying so.

By function the picture is exact: 110 of the functions that ran in `IncidentDetail.swift` ran only for the incident screen's six states, and those 3 ran for three screens. The four agent turns in the log that edited that file changed the urgency strip, so each needed 6 stills, and would have got 6.

## What this means for the build

1. The preview host is built with counters, always. Each frame remembers which functions ran for it (file and line range).
2. After a turn, the changed lines of each file are set against those ranges. A state is retaken when a function it ran changed.
3. Lines outside any function (a stored property, a type's header, an import) count as the whole file: every state that ran anything in that file.
4. A file that is not Swift (an asset, a string table, the project) still retakes everything. So does a state with no record yet.
5. Flows: one profile per walk of the real app, the same way. Not tried here.

Not proven:

- **A change that makes new code run.** If an edit makes a still call a function it did not call before, the edit itself is in a function that still ran, so it is caught. An edit that changes only data the still reads (sample data in a file it never executes) is not. Sample data is code here (`Sample.swift` runs for every still), so zwaailicht has no such case; a JSON fixture would be one, and rule 4 covers it.
- **Flows**, and whether the counters slow the real app enough to notice.
- **Lazy content.** Rows below the fold do not run until scrolled to. Tall stills scroll, so they run; a one-screen still of a long list knows nothing about row 40.
