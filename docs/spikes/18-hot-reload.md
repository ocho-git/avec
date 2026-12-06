# Spike 18: hot reload in the preview host, SwiftUI

**Result: pass, with one hole.** A code change shows in the running preview host in about 1.3 to 1.8 s, with no build and no relaunch, and nothing changed in the app's views. Adding a stored property to a view struct is not caught: the app crashes. Run 6 December 2026, Xcode 27.1, a new iPhone 18 Pro simulator on iOS 27.0, a throwaway clone of zwaailicht-avec (`avec/canvas`, eb4f6a7).

## What was tried

- **InjectionLite 3.0.4**, commit `6deabedc623793c611275bf7ff5be7a1e27b4979` (tag 3.0.4 is the head of `main` today), from github.com/johnno1962/InjectionLite. MIT licence. Its dependencies as resolved: DLKit 3.6.1, Popen 2.2.4, SwiftRegex5 6.3.0, fishhook 1.2.3 (`spikes/18-hot-reload/shim/Package.resolved`).
- **One inserted library** (`shim/`): a dynamic Swift package product holding InjectionLite plus a 70-line shim. The shim writes one JSON line per event to the file named by `AVEC_RELOAD_LOG`: `compiling`, `compiled`, `failed`, `error` (with file and line), `needsRebuild`, `patched`, `reloaded`. InjectionLite says most of this only through `print`, so the shim tees stdout and reads it. Built once for the simulator: 12 s, 3.4 MB.
- **Launched with** `SIMCTL_CHILD_DYLD_INSERT_LIBRARIES=<the library>`, `INJECTION_DIRECTORIES=<the clone's sources>,<the lane's build logs>` (by default it watches the whole home folder), and the launch argument `-HotReloadingBuildLogsDir <newest .xcactivitylog>` so it knows the build log without waiting for one to be written (`launch.sh`).
- **Built with** `EMIT_FRONTEND_COMMAND_LINES=YES`, `OTHER_LDFLAGS='$(inherited) -Xlinker -interposable'` and `COMPILATION_CACHE_ENABLE_CACHING=NO` on the `xcodebuild` line, beside the coverage settings the daemon already passes (`build.sh`). Nothing in the project or the app target changes.
- **Timed with** `measure.mjs`: write the edit, then take screenshots until the pixels differ from before the save. Times are from the write.

## The redraw: the host has to ask for it

The first edit (a section title in the nearby list's `body`) compiled and reloaded in 1.8 s ("Rebound 43 symbols"), but the screen did not change. SwiftUI draws a view's `body` again only when its state changes, and nothing had.

The fix lives in Avec's own preview host, not in the app: the host listens for InjectionLite's `INJECTION_BUNDLE_NOTIFICATION` and puts a counter into the preview's `.id`, so the preview is built again with the new code (`host-redraw.diff`, 7 lines). After that, no view needed an annotation, `@ObserveInjection` or any other change. The reload reaches a screen shown through the host, which compiles the app's sources into itself.

The cost: the preview starts again from scratch on every reload, so its own state is lost (scroll position, a typed search). For stills that is what we want. For the live simulator a person is using, it means a reload resets what they were doing on that screen.

## Measured

Times in seconds from the save. "Pixels" is when a screenshot first showed the change. A screenshot here takes 0.4 to 1.4 s, so the pixel times are an upper bound: the true redraw is soon after "reloaded".

| Edit | Runs | Compiled | Reloaded | New pixels (median / worst) |
| --- | --- | --- | --- | --- |
| A view's `body` (section title) | 14 | 1.06 | 1.25 | **1.73 / 12.9** (next worst 2.03) |
| The same, first save after a fresh launch | 5 | 1.06 | 1.25 | 1.83 / 1.87 |
| A view model's computed property (`IncidentStore.visible`) | 6 | 0.41 | 0.61 | **1.25 / 1.28** |
| A stored property on the view struct (`NearbySheet`) | 5 | 0.5 | 1.8 | the app crashed, 5 of 5 |
| A stored property on the `@Observable` store class | 5 | 0.5 | 1.4 | reported, then loaded anyway; app kept running 5 of 5 |

The one 12.9 s run was a slow screenshot or a missed frame; it did not happen again in 19 more runs of the same edit.

| Cold build of the preview host, same commit, empty derived data | Median | Worst |
| --- | --- | --- |
| Today's flags (coverage) | 9.0 s | 11.0 s (the first) |
| Plus the hot-reload flags | 9.0 s | 9.1 s |

5 runs each, alternating. No cost seen on this app. The 10% in the article likely comes from losing Xcode's compilation cache, which this project does not use.

The article's "7.9 s for a file's first save" did not show here: the first save of `IncidentStore.swift` compiled in 0.4 s. InjectionLite keeps compile commands in a cache in the simulator's temporary folder, so even the first save after a relaunch is quick. On a large app the first scan of the build log may cost more.

## What the engine reports

- **Did not compile.** A JSON line `failed`, then `error` with `IncidentStore.swift:37:59: error: cannot convert return expression of type 'ArraySlice<Incident>'…`. The app keeps running the last good code: the screen did not change in 6 of 6 tries.
- **Stored property on a class.** `Size of type 'Zwaailicht.IncidentStore' changed from 240 to 248 … this injection is blocked`. Good. But InjectionLite then retries once by itself and the retry says "since you insist it will be attempted" and loads it. It did not crash here, because no drawn code read the new property. The daemon has to treat the first `needsRebuild` line as final.
- **Stored property on a view struct.** Not reported at all. The library loaded ("Rebound 11 symbols"), the host redrew, and the app crashed in `initializeWithCopy for NearbySheet` (EXC_BAD_ACCESS), 5 of 5. The size check only covers some types; SwiftUI view structs slip through.

## What this changes in the plan

1. **Hot reload works on SwiftUI in the preview host, with no annotation per view.** The redraw belongs in the host, not in a shim: an `.id` that changes on each reload. Add it to `.avec/host/PreviewHostApp.swift`.
2. **Do not trust the engine to say "needs a rebuild".** Decide before saving through the reload path: coverage.ts already sorts changed lines into "inside a function" and "outside any function". Only changes that are all inside function bodies go to hot reload. Anything outside a function (a stored property, a new case, a type's header) goes straight to today's build. That rule would have caught all ten stored-property edits here.
3. **Watch the host process.** If it dies after a reload, fall back to build and relaunch, and say why.
4. **The JSON lines need our shim.** InjectionLite has one public hook (`Recompiler.onCompilationEvent`: compiling, compiled, failed); everything else is in `print`. Teeing stdout works but is brittle across InjectionLite versions. Pin the commit.
5. **Scope the watcher.** Without `INJECTION_DIRECTORIES` it watches the whole home folder. Give it the lane's worktree and the lane's own build logs, which also makes "one worktree per running host" true by construction.
6. **The 2-second target holds for the reload itself** (1.3 to 1.8 s to pixels, median). What is left is drawing more sizes and writing files (spikes 19 and 21).

## Found later (spike 21)

- Edits inside a `private` view did not reload at all, while InjectionLite reported success: private symbols are local and cannot be rebound. All edits above were to internal declarations. Building with `-Xfrontend -enable-private-imports` fixes it; see `21-reload-redraw.md`.
- Xcode keeps only its last few build logs, so InjectionLite can lose a file's compile command after several incremental builds.

## Not covered

- A large app. zwaailicht has 35 Swift files; compile times per file will grow with file size and imports.
- Edits that add a new function or a new type (they compile as new symbols; not tried).
- More than one file saved at once (an agent turn often edits several).
- Whether coverage counters in the reloaded code still work (spike 21 uses the records from the last full build instead).
