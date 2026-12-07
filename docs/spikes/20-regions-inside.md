# Spike 20: element regions read inside the app

**Result: pass.** Read inside the preview host, the off-screen view's accessibility elements give the same regions the simulator's tree gives for the same screen: 94 of 94 elements found over three screens on two devices, 92 with the same frame. Reading them costs about 10 ms a picture against 0.4 to 2.4 s for the simulator's tree. Run 6 December 2026, same clone, host and simulators as spikes 18 and 19.

## What was tried

- Inside: after drawing each off-screen picture (spike 19), the host walks the accessibility elements under the hosting view (`accessibilityElements`, `accessibilityElement(at:)`, subviews) and writes each one's label, identifier, value and frame in the window's points beside the PNG (`Regions` in `spikes/19-sizes/RenderSizes.swift`).
- Outside: the same preview shown on screen in a real simulator, its tree read through serve-sim's `/ax` on a port bound to 127.0.0.1, as the daemon does.
- Both sides go through the daemon's own `regions.ts` (`namedElements`, `regionsWithin`, `isOurs`, imported as is), then are matched by identifier, or by label when there is none. Same frame means more than 90% overlap. Script: `spikes/20-regions/compare.mjs`.
- Screens: nearby list, Menu, incident (live). Devices: iPhone 18 Pro (the host's own simulator) and iPhone 18 Pro Max (drawn off screen in the 18 Pro, compared with a real Pro Max simulator).

## Three things it took

1. **Accessibility has to be switched on in the process.** SwiftUI builds its accessibility elements only when something asks. Without that the walk found 0 elements. Calling `_AXSSetAutomationEnabled(1)` and `_AXSApplicationAccessibilitySetEnabled(1)` from `libAccessibility` at launch (private functions, simulator and debug only) fixed it. With it on, a picture costs about 10 ms more to draw.
2. **Identifiers have to be asked for by selector.** SwiftUI's elements answer `accessibilityIdentifier` without declaring `UIAccessibilityIdentification`, so a Swift cast finds none. With `value(forKey:)` all 14 to 15 identifiers per screen came through.
3. **Containers count.** A group made with `.accessibilityElement(children: .contain)` and an identifier (the Look Around view, the deployment list, the "same spot" section) is not itself an accessibility element. The simulator's tree lists it; a walk that keeps only leaves misses it. Keeping any element that carries an identifier fixed the three misses.

## Measured

| Screen | Device | In the simulator's tree | Found inside | Same frame | Only inside |
| --- | --- | --- | --- | --- | --- |
| Nearby list | 18 Pro | 17 (15 with our identifier) | 17 | 16 | 0 |
| Menu | 18 Pro | 16 (14) | 16 | 16 | 0 |
| Incident, live | 18 Pro | 13 (12) | 13 | 13 | 7 |
| Nearby list | 18 Pro Max | 17 (15) | 17 | 16 | 0 |
| Menu | 18 Pro Max | 16 (14) | 16 | 16 | 0 |
| Incident, live | 18 Pro Max | 15 (14) | 15 | 15 | 6 |

Before the container rule, the incident screen matched 10 of 13.

- **The one frame that differs** is the time machine: the simulator reports only its "Nu" label (56×28 points), while inside both the label and the whole strip (386×97) carry `NearbySheet.timeMachine`, and `regions.ts` merges them into the strip. For pinning a comment the strip is arguably the better region; either way it is a rule to settle, not a reading error.
- **Only inside:** text inside the Look Around view (address, "Maps • March 2026", Compass, Legal, Close) and one row inside the "same spot" container. The simulator's tree stops at the container; inside sees what is in it. These have no identifier of ours, so they only add label-only regions.

| Cost | Median | Worst |
| --- | --- | --- |
| Reading regions inside, per picture (75 pictures, 5 passes) | **9 ms** | 16 ms |
| A picture with accessibility on, window to PNG (same 75) | 111 ms | 180 ms |
| A pass of 15 pictures with accessibility on | 1.74 s | 1.76 s |
| The simulator's tree through serve-sim, per screen | 0.4 to 0.85 s on the 18 Pro, 0.8 to 2.4 s on the Pro Max | |

## What this changes in the plan

1. **Element regions come with each off-screen picture, for every size, from inside the app.** No simulator tree is needed for size previews, and none of serve-sim's 0.4 to 2.4 s per screen.
2. **Read them in the host with the three details above** (switch accessibility on, identifiers by selector, keep identified containers). Write them in the same shape `regions.ts` takes, so the daemon reuses its clipping and merging.
3. **Decide the container rule once:** keep the largest region for an identifier (what `mergeByIdentifier` does now, so inside gives the whole time machine) or the leaf. Today the two sources disagree on this one element.
4. The plan's "fine in debug builds; to try" holds: it needs private accessibility switches and runs only in the preview host.

## Not covered

- Rows below the fold of a scrolling screen (tall stills): the walk returns elements the layout made, and lazy stacks do not make rows they have not shown.
- Elements inside UIKit views wrapped for SwiftUI (only MapKit's Look Around was on these screens, and its children came through).
- Values that change while drawing (a running timer).
