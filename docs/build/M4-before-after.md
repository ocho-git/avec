# M4: versions with before and after

**Built on both sides.** 23 November 2026. The daemon half works end to end. The canvas half (wipe compare, version timeline, changed-files sheet, "changed since my last look") was built by the canvas session and tested against a real daemon. Open: flow stills on a live app are noisy (below).

## What exists

| Piece | Where | State |
| --- | --- | --- |
| Pixel diff of two stills, with boxes around what changed | `packages/daemon/src/capture/diff.ts` | Done, 5 tests |
| A frame is marked changed against the same subject in the version before | `markChange` in `packages/daemon/src/capture/flows.ts` | Done |
| Re-capture after a turn that changed the app | `packages/daemon/src/server.ts` | Done: rebuild, reinstall, take the stills again, in the background |
| Only what the turn can have touched is taken again | `packages/daemon/src/capture/affected.ts` | Done, 4 tests. A screen's own source file retakes that screen and the flows through it; a shared file (theme, component, model, asset) retakes everything; notes and the map retake nothing |
| Fixed status bar (9:41, full bars) during captures | `packages/daemon/src/capture/simulator.ts` | Done |
| The simulator a lane captures in is remembered | `settings.json` in the data folder | Done |
| Wipe compare, version timeline, changed-files sheet, the "changed since my last look" filter | `packages/canvas/src/ui/Wipe.tsx`, `Versions.tsx`, `src/model/versions.ts`, `seen.ts` | Done by the canvas session. Preview stills say "Changed"; flow stills say "Re-captured" with the percentage, quietly |

No image library: pixels are read by converting to BMP with macOS's `sips`.

## Measured

On the spike's zwaailicht clone, "Avec Spike B" (iPhone 17 Pro, iOS 26.5), two flows of five steps:

| What | Value |
| --- | --- |
| First `avec capture`, build included | 29 s (build 11 s) |
| `Stop` hook returns | at once (under 1 s); the re-capture runs after it |
| Turn end to new stills in the log, rebuild included | 21 to 24 s |
| Diff of two 1206 × 2622 stills | well under 1 s each |

A simulated turn changed the sheet's back button from a chevron to a cross. The menu still came back marked changed with a box at the back button (32, 448, 24 × 16 pt). The next version, with no visual change on that screen, came back as "same".

## Finding: before and after is noisy on a live app

This is the thing to decide before M4 can be called done.

zwaailicht shows live incidents on a live map. Between two captures a minute apart, with no code change, every flow still differed a little: 0.03% to 1.4% of pixels. The causes are minutes ticking in "38 min", the pulsing location dot, map tiles, and incidents arriving. The real change in the test (a small icon) was 0.04%, so **no threshold separates a real change from this noise**.

What follows:

- **Preview stills are the reliable before and after**, because they render sample data. They are now captured for all 30 zwaailicht states (`docs/build/M3-stills.md`).
- **Flow stills need a steady app.** The clean way: the map's `app.launch.arguments` carries a flag such as `-avecSampleData`, and the agent keeps a sample-data mode in the app that honours it. It is the same sample data the previews use. Until an app has that, its flow stills should show "re-captured" and not "changed".
- Masking the noisy regions by identifier (the map view) would hide real changes there too, so I would not go that way.

## Finding: preview stills change with the time of day

Found on the first real before and after (zwaailicht, 23 November 2026). The agent changed one subtitle on the Menu screen. Version 2's stills marked all three Menu states changed, exactly at the subtitle (0.08% of pixels, one box of 72 × 16 pt). That part works.

But 19 of 30 preview stills came back changed. Two differed only in the status bar. Fourteen differed because version 1 was captured at 23:37 and version 2 at 07:27: the sample data counts back from the current time, so clock times, the time machine and the notification log all read differently.

What was done:

- **The status bar is left out of comparisons** (the top 62 pt). It is the system's, not the app's.
- **Previews are launched at a fixed moment.** The host gets `-avecNow <date>`, from `app.clock` in the map or else Thursday 15 January 2026, 09:41. The app has to honour it through one clock of its own; the `canvas-ready` skill now says so.
- **zwaailicht has that clock**, `AppClock`, on `avec/canvas` (commit `abcdc2b`, by the zwaailicht session). It also holds pulsing dots still while the clock is fixed.

**Result:** two full captures of the same code, minutes apart, gave **30 of 30 preview stills identical**. The flow stills, on live data, still differed on 13 of 17 (0.008% to 0.18%: the location dot and ticking minutes), as expected.

SnapshotPreviews fixes the clock inside its own test runs, which is why this did not show in spike 3.

## Also found

- **A step that cannot be reached shows up as a problem and as a big change.** When the back button lost its identifier, the walk reported "Nothing on screen matches SheetHeader.backButton" and stopped. Correct, and it is how a renamed identifier will surface.
- **Edits made before the prompt are not the agent's.** A file I changed by hand before the turn started produced no version, as designed.
