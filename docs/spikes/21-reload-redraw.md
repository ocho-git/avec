# Spike 21: reload, then redraw only what coverage names

**Result: pass, after two fixes that the plan did not know about.** One line changed in one view: **3.7 s from the save to the last of 30 pictures on disk** (6 screens that ran the code × 5 iPhone sizes, with element regions). Today's path for the same change: **28.8 s** for the same 6 screens at one size. Run 6 December 2026, same clone, host and simulator as spikes 18 to 20.

## What was tried

`spikes/21-reload-redraw/paths.mjs`:

- **Records:** today's capture of all 30 preview states (relaunch per state, wait for the tree to settle, screenshot), with coverage counters on, keeping what ran for each state, as `previews.ts` does. The coverage functions are a copy of `coverage.ts` (`coverage-copy.ts`, unchanged).
- **The change:** the urgency strip's heading in `IncidentDetail.swift`, `Text(urgency.words)` → `Text(urgency.words + " 12345")`, a new number each run.
- **Decide:** the working copy's tree against the records' tree, through `parseDiff` and `retakeReason`. It picks the incident screen's 6 states (the same 6 spike 7 found), in 0.29 s.
- **Fast path:** the preview host runs with the hot-reload library (spike 18). On save, the script writes the 6 previews to a request file; when the reload lands, the host draws those previews at 5 sizes with regions (spikes 19, 20). Timed from the save to the newest PNG.
- **Today's path:** save, decide, incremental `xcodebuild` (today's flags), install, then one relaunch and still per picked state. Today's tall-screen stitching is left out, so this is a little faster than the daemon.

## The two fixes

**1. Private views did not reload, and nothing said so.** The first runs reported "Hot reload complete, rebound 28 symbols" and drew 30 pictures, all with the old text. The urgency strip is a `private struct`; in a debug build a private declaration's symbol is local, and InjectionLite can only rebind exported symbols. An edit to the internal `IncidentDetail` view in the same file did show. 29 of zwaailicht's 52 SwiftUI views are private, so this would have hit most edits.

Fix: build the hot-reload host with `OTHER_SWIFT_FLAGS='$(inherited) -Xfrontend -enable-private-imports'`, the flag Xcode Previews relies on. The private `body` became an exported symbol (checked with `nm`), the edit showed in every run, and the cold build stayed at 9.9 s. Before the fix: 0 of 8 tries showed the change.

**2. The build log forgot the compile commands.** InjectionLite finds a file's compile command in Xcode's build logs. Xcode keeps only the last few logs per derived-data folder, and an incremental build logs only the files it compiled. After a handful of host rebuilds, no log had `IncidentDetail.swift` and the reload failed with "Could not locate command". A clean build fixed it here. Avec has to keep the commands itself: save every compile command from each build log per lane, or seed InjectionLite's own command cache. Also: the derived-data folder cannot be moved, since the log holds absolute paths.

## Measured

| Path | Pictures | Median | Worst | Runs |
| --- | --- | --- | --- | --- |
| **Fast: reload, then redraw what coverage names** | 6 states × 5 sizes = 30 | **3.72 s** | 3.81 s | 6 |
| **Today: build, install, relaunch per state** | 6 states × 1 size = 6 | **28.8 s** | 31.6 s | 5 |

Where the time goes:

| Fast path | Median |
| --- | --- |
| Decide which states (git tree, diff, coverage) | 0.29 s, while the compile runs |
| Save to reload done (compile, load, rebind) | 1.31 s |
| Drawing 30 pictures with regions | about 2.4 s (80 ms each, one after another) |

| Today's path | Median |
| --- | --- |
| Incremental build | 2.9 s |
| Install | 0.3 s |
| 6 stills, relaunch and settle each | 25.3 s (4.2 s each; 4.0 s each over all 30 states) |
| Reading coverage per still | 0.04 s |

Today at five sizes would need five simulators or five times the stills: about 2 minutes on one simulator.

## What this changes in the plan

1. **The target is met for one view change, not under 2 s but close.** 3.7 s for every iPhone size of every affected screen, against 29 s for one size today. The first picture is ready about 1.4 s after the save; drawing the picture in view first would make the canvas feel faster than the total.
2. **Add `-enable-private-imports` to hot-reload builds**, beside the link flag. Without it, edits in private views silently do nothing. Also add a check that the reload took: the changed function's mangled name (coverage export has it) must be among the symbols InjectionLite rebinds, or the picture must change; otherwise fall back to a build.
3. **The daemon keeps compile commands per lane**, from every build log, rather than relying on Xcode's last few logs.
4. **Draw in parallel.** Drawing runs on the main thread one picture at a time; PNG encoding (about 20 ms of the 80) can move off it. Two passes for async content (spike 19) add time only where a picture changed.
5. Coverage stays the judge of what to redraw: 6 of 30 states here, with no change to how records are kept.

## Not covered

- Edits to several files in one turn (reloads arrive one per file; drawing should wait for the last).
- Dark mode (the map has no dark appearance here) and tall stills (only the screen-sized picture was drawn).
- Whether `-enable-private-imports` changes anything else in the build (nothing seen: same cold time, all previews drew).
- The stored-property crash from spike 18 with this flag on (not retried).
