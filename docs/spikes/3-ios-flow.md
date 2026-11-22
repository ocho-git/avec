# Spike 3: iOS flow walk gives a still with pinned regions

**Result: pass**, with one large caveat: zwaailicht has no `#Preview`s and no accessibility identifiers, so both were added first, in a throwaway clone. Run 22 November 2026, Xcode 27.1, iPhone 18 Pro simulator on iOS 27.0, M4 Max.

The real zwaailicht folder was not touched. Everything ran in `spikes/3-ios-flow/testbed` (a clone, not tracked). The changes made to the clone are saved as `spikes/3-ios-flow/zwaailicht-clone.patch`.

## What was tried

1. **Render every preview.** Added five `#Preview`s and a test target with SnapshotPreviews 0.20.0 (one empty `SnapshotTest` subclass). `TEST_RUNNER_SNAPSHOTS_EXPORT_DIR=... xcodebuild test` wrote one PNG and one JSON sidecar per preview.
2. **Walk one flow.** `spikes/3-ios-flow/walk.mjs` drives the running app in the simulator: nearby list, tap the first incident, back, open the menu. Each step saves a screenshot (`simctl io screenshot`) and the accessibility tree (serve-sim's `/ax` endpoint). Taps go through `serve-sim tap`.
3. **Overlay regions in a browser.** `spikes/3-ios-flow/viewer/index.html` lays each element's frame over the still. Clicking one shows its kind, label, identifier and frame.

## Done when: met

"Clicking an element on the still names it and resolves to an identifier. Also check whether glass effects appear in the stills."

- Clicking the first row on the still gave: Button, label "Warmoesstraat, Ambulance · 350 m, A1, 38 min", identifier `NearbySheet.incidentRow.599c3198-…`. Clicking the menu button gave `NearbySheet.menuButton`.
- Regions line up with what is drawn, on all four steps.
- **Glass does appear in the stills**, in both kinds:
  - `simctl io screenshot` of the running app shows full Liquid Glass, including refraction (see the system alert in `spikes/5-pull-build/out/sim-b-first-launch.png`).
  - SnapshotPreviews stills show glass shapes, edge highlights and the blur of what is underneath. Compared with the same preview running live (`spikes/6-preview-host/out/glass-live-stripes.png` against `glass-snapshot-stripes.png`): glass over dark content is neutral grey in the still and picks up warm colour live, and the whole still is paler (yellow `#ffcc00` live, noticeably lighter in the still, which looks like a colour-space difference).

## Measured

| What | Value |
| --- | --- |
| Render 5 previews, second run (incremental build and test) | 23 s |
| Render 5 previews, first run to PNGs on disk (fetching and building the package included) | about 40 s |
| Screenshot per step | 0.46 to 0.51 s |
| Accessibility tree per step | 0.43 to 0.63 s (2.4 s on the very first call) |
| Tap through `serve-sim tap` | 0.39 s |
| Elements per screen | 30 to 57, of which 7 to 27 carry an identifier |
| Still size | 1206 × 2622 px, about 2 MB as PNG |

## What contradicts or sharpens the plan

- **The preview path starts from zero on a real app.** zwaailicht has 29 Swift files and not one preview. "Render every `#Preview`" gives nothing until the agent writes previews, with sample data and the environment each view needs. This is the first job of the map-maintaining agent, not a given.
- **Identifiers start from zero too.** Without `accessibilityIdentifier`s, the tree still gives frames and labels (the labels are good: SwiftUI merges a row into one sentence), but nothing stable to pin a comment to. Five identifiers were added for the spike. System-provided identifiers also show up (`magnifyingglass`, `arrowtriangle.up.fill`, MapKit's `VKPointFeature`) and need filtering.
- **serve-sim 0.1.49 has no `ax` command.** The research note says `ax`, `tap @eN` and `settle`. On npm the latest is 0.1.49, and the tree is only at the HTTP endpoint `/helper/<udid>/ax`. There is no settle; the walker sleeps 1.5 s per step.
- **The tree is flat and includes things that are not on screen.** One `Application` node with all elements as direct children. It includes off-screen rows (y beyond the screen), a timeline scrolled far to the left (x of -1558), and elements of the screen underneath after a push. The viewer clips to the screen; telling "covered" from "visible" needs more than frames.
- **Input needed a repair on Xcode 27.1.** The first taps did nothing until `serve-sim repair-input` was run (it restarts SpringBoard). Device Hub was not running. After the repair, taps worked without it.
- **Do not launch another app on a simulator while `xcodebuild test` is attached to it.** The first render finished its PNGs in about 40 s, then `xcodebuild` hung for 10 minutes because the app was relaunched under it.
- **Snapshot stills fix the clock** (they render as 13 August 2024, 09:00) and expand the scroll view to full height (the detail still is 3862 px tall). Previews that load from the network render before the data arrives: the still has no Look Around image, the live preview does.
- The estimate "glass effects render in snapshot stills on iOS 26 and later" is confirmed on the iOS 27.0 simulator, with the tint and colour differences above. Not checked on iOS 26.x or against a real device.

## Not covered

- Xcode's own `DeviceInteraction*` tools and `RenderPreview`, AXe, Maestro and Prefire. serve-sim plus `simctl` was enough.
- Scroll and pinned-bar composition (two captures composed with `position: sticky`).
- Mapping an element to a source line. Only the identifier convention was tested.
