# Spike 22: the iPhone Duo simulator

**Result: pass for postures as states; partial for size previews.** Closed and open are two different screens of the app: the outer display (466×678 points, compact) or the inner one (951×669 points, regular width). Half open looks exactly like open. A posture change takes 0.1 s to command and 1.4 to 2.3 s to a final picture. A size preview drawn in a normal iPhone simulator is right for most screens once it is given the Duo's own safe areas and size class, but a SwiftUI `List` still comes out too wide. Run 6 December 2026, Xcode 27.1, a new "iPhone Duo" simulator on iOS 27.1, the same zwaailicht host build.

## What was tried

- **Postures** set with `serve-sim fold <degrees>` (serve-sim is already in the repo; it drives the hinge through a helper inside the simulator). Closed 0°, book (half open) 130°, open 180°; 5 rounds of closed → book → open (`spikes/22-duo/postures.mjs`).
- **Which display is lit**: `simctl io screenshot` with no display named always captures the same display, which is black in the other posture. `--display=1` is the outer display, `--display=3` the inner one (from `simctl io enumerate`; displays 2 and 4 timed out or hung).
- **What the app sees**: the preview host wrote its key window's size, safe areas and size classes in each posture.
- **Size previews**: the same three screens as spike 19 drawn off screen in the iPhone 18 Pro simulator at the Duo's sizes, once with the Duo's own metrics and once as if it were a plain iPhone. Compared pixel by pixel with screenshots from the real Duo.

## What the app sees

| Posture | Lit display | Window (points) | Width size class | Safe areas | Idiom |
| --- | --- | --- | --- | --- | --- |
| Closed (0°) | outer | 466 × 678 | compact | right 84, bottom 34 | phone |
| Book (130°) | inner | 951 × 669 | **regular** | right 84, bottom 34 | phone |
| Open (180°) | inner | 951 × 669 | **regular** | right 84, bottom 34 | phone |
| 100°, from closed or from open | inner | — | — | — | — |

- The status bar is a column on the **right edge** on both displays, not along the top: the top safe area is 0 and the right one is 84.
- zwaailicht is portrait only and iPhone only, yet it runs full screen on the wide inner display, no letterboxing.
- Book and open gave **identical pictures** (0 pixels differ). The hinge angle does not reach the app beyond which display is lit. For Avec, closed and open are the two states worth showing; half open adds nothing for this app.

## Measured

5 rounds each. "Final picture" is the first screenshot of the lit display that already equals the picture 6 s later; screenshots are about 0.4 s apart, so that is the resolution.

| Change | Command returns (median / worst) | Final picture (median / worst) |
| --- | --- | --- |
| open → closed | 0.11 / 0.12 s | **1.38 / 1.47 s** |
| closed → book | 0.11 / 0.11 s | **2.28 / 2.31 s** |
| book → open | 0.12 / 0.23 s | 0.12 / 0.23 s (no change) |

The other display was dark in all 15 changes.

## What a size preview from a normal iPhone gets wrong

Off screen in the iPhone 18 Pro, compared with the real Duo. The right column is the 84-point status column (252 pixels).

| Screen | Display | With the Duo's metrics | As a plain iPhone (top 62, compact) |
| --- | --- | --- | --- |
| Nearby list | outer | 0.22%: status column only (16 px elsewhere) | 21% differ |
| Nearby list | inner | 0.11%: status column only (58 px elsewhere) | 18% differ |
| Incident | outer | 0.22%: status column only | 58% differ |
| Incident | inner | 0.11%: status column only | 56% differ |
| Menu (a SwiftUI `List`) | outer | 9.5% | 49% differ |
| Menu (a SwiftUI `List`) | inner | 4.7% | 46% differ |

1. **Drawn as a plain iPhone, everything is wrong:** content sits under a 62-point top inset that the Duo does not have, and runs under the status column on the right.
2. **With the Duo's metrics** (right inset 84, regular width on the inner display) two of three screens match except the status column.
3. **A `List` ignores the side inset off screen.** On the real Duo the Menu's rows stop short of the status column; off screen they run under it. The window subclass from spike 19 reaches the safe areas that SwiftUI and the navigation bar read, but not the margins a `List` (a UIKit collection view) takes from the side safe area. Top and bottom insets did reach it in spike 19.

Pictures: `img/22-duo-closed-and-open.png` (the real outer and inner displays), `img/22-duo-menu-outer-offscreen-real-diff.png` (off screen, real, differing pixels in red), `img/22-duo-inner-duo-metrics-real-plain-iphone.png` (Duo metrics, real, plain iPhone).

## What this changes in the plan

1. **The Duo group is two states, closed and open**, not three: half open drew the same picture as open here. Keep book (130°) as an option for apps that read the hinge.
2. **Capture the Duo in its own simulator**, as the plan says. Size previews from an iPhone simulator are close only with the Duo's metrics, and wrong for any `List`. Changing posture costs 1.4 to 2.3 s, then the off-screen renderer can run inside the Duo simulator for both displays.
3. **Name the display on every Duo screenshot** (`--display=1` outer, `--display=3` inner) and check that it is lit. The default capture shows black half the time.
4. **The status bar is on the right on the Duo.** Whatever Avec does about status bars on size previews (spike 19's question) has to handle a side column here.
5. The renderer now takes left and right insets and a width size class per device. They are needed for any wide display, the iPad included.

## Not covered

- Rotation of the Duo, and apps that read the hinge angle.
- Hot reload in the Duo simulator (nothing suggests it differs from the iPhone).
- Why displays 2 and 4 time out, and whether the display numbers stay the same across Xcode updates (serve-sim's README says its Duo support relies on private beta APIs).
