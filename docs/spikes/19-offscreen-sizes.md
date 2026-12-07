# Spike 19: one screen at five iPhone sizes, off screen in one simulator

**Result: pass.** The preview host draws a preview off screen at any iPhone size in about 0.1 s a picture. On the two 3x phones compared, the picture is identical to a real simulator of that size except for the status bar. On the 2x iPhone SE, the layout and line wrapping are identical and only the anti-aliasing of edges differs. Run 6 December 2026, Xcode 27.1, iOS 27.0 simulators, the same zwaailicht clone as spike 18.

## What was tried

`spikes/19-sizes/RenderSizes.swift`, added to Avec's preview host (about 180 lines, with a 3-line hook in `PreviewHostApp.swift`, `host-hooks.diff`). Nothing in the app changes. Given a list of previews and devices at launch, the host draws each preview at each size, writes a PNG and a JSON file beside it, and does it again after each hot reload.

For each picture:

- A `UIWindow` the size of the device, in the app's own scene, behind the host's window. Its `rootViewController` holds a `UIHostingController` with the preview.
- Traits set on the hosting controller: phone, compact width, regular height, the device's display scale.
- `drawHierarchy(afterScreenUpdates: true)` into an image renderer at the device's scale, **8-bit sRGB**.

Devices: iPhone SE 3 (375×667 @2x), 17e (390×844), 18 Pro (402×874), Air (420×912), 18 Pro Max (440×956). Safe areas for the SE, 18 Pro and Pro Max were checked against the real simulators; 17e and Air are Apple's published figures, not checked.

Three screens: the nearby list (hand-laid rows in a scroll view), the Menu (a SwiftUI `List` with a glass back button in the navigation bar) and an incident (glass back button, a horizontal scroller, a Look Around photo from the network). zwaailicht's own code has no `glassEffect` or material; the glass here is what iOS 26+ puts on navigation buttons.

## What it took to get the picture right

Four things were wrong at first, each found by comparing with a real simulator:

1. **Safe areas.** A window in the app's scene always gets the real phone's safe areas (62 top, 34 bottom on the 18 Pro), and `additionalSafeAreaInsets` can only add to them, so the SE came out with a 62-point top instead of 20. A window without a scene has no safe areas but `drawHierarchy` draws it black. Padding the safe area in SwiftUI does not reach the `NavigationStack` inside the previews. What works: a `UIWindow` subclass that returns the device's insets from `safeAreaInsets` (as snapshot-testing libraries do), plus a root controller that hides the status bar, because the real status bar adds its own height (62) to the top otherwise.
2. **Colour.** The renderer chose 16-bit Display P3; simctl screenshots are 8-bit sRGB. Every picture and badge colour differed by a few levels until `preferredRange = .standard`.
3. **Settling.** Static screens are complete with no wait at all (0 ms and 1000 ms gave identical pixels). The Look Around photo comes from the network and was missing at 0 ms on the first pass; it was there at 1000 ms.
4. **`drawHierarchy`, not `layer.render`.** `layer.render` misses glass and blur (spike 3 saw the same in SnapshotPreviews' renderer). `drawHierarchy` draws the glass back button identically to the real screen.

## Measured

Off-screen drawing, 3 previews × 5 sizes = 15 pictures per pass, 5 passes, no settle wait:

| What | Median | Worst |
| --- | --- | --- |
| One picture, from new window to PNG on disk | **101 ms** | 138 ms |
| of which: window and layout | 41 ms | 81 ms |
| of which: `drawHierarchy` | 34 ms | 53 ms |
| of which: PNG encode | 18 ms | 28 ms |
| A pass of 15 pictures | **1.51 s** | 1.52 s |
| The same with a 1000 ms settle wait per picture | 18.6 s | 18.8 s |

Today's path for comparison: about 5.7 s per still, one size (from `docs/FAST-CAPTURE.md`, not re-measured here). Everything is on the main thread; PNG encoding could move off it.

Pixel comparison against a real simulator of the same size, same preview, same host build. A pixel "differs" when its RGB channels differ by more than 24 in total. Status bar band: the top safe area. Home indicator band: the bottom 34 points.

| Screen | iPhone 18 Pro (402 pt, 3x) | iPhone 18 Pro Max (440 pt, 3x) | iPhone SE 3 (375 pt, 2x) |
| --- | --- | --- | --- |
| Nearby list | 0.25%: status bar only | 0.24%: status bar only | 4.7%: status bar 2,717 px, edges 44,411 px |
| Menu (List, glass button) | 0.25%: status bar only | 0.24%: status bar only | 2.4%: status bar, edges |
| Incident (glass, photo) | 0.25%: status bar only | 0.24%: status bar only | 8.3%: status bar, edges, resampled photo |

The 18 Pro is the simulator the host ran in, so that column shows the method adds nothing. The Pro Max is the real test: a different size, drawn in an 18 Pro, identical outside the status bar. The home indicator band is 0 everywhere: simctl screenshots do not include the home indicator.

On the SE every difference is at the edge of a glyph or shape, or inside the Look Around photo: the picture is drawn from the 18 Pro's 3x screen and scaled to 2x, where a real SE draws at 2x. No line wrapped differently and nothing moved.

Pictures (off screen | real | differing pixels in red): `img/19-nearby-list-iphone-se-3.png`, `img/19-nearby-list-iphone-18-pro-max.png`, `img/19-menu-iphone-se-3.png`, `img/19-menu-iphone-18-pro-max.png`, `img/19-incident-live-iphone-se-3.png`, `img/19-incident-live-iphone-18-pro-max.png`.

## What this changes in the plan

1. **Size previews are much better than the plan assumed.** "Not pixel-exact, glass may differ" is true only for the status bar and, on a 2x phone, edges. For 3x iPhones they are exact below the status bar. The canvas can still mark them as size previews, but the difference is cosmetic.
2. **Draw a status bar on, or leave it off everywhere.** The only systematic difference is the missing status bar. Options: compose a fixed 9:41 status bar per device family onto off-screen pictures, or crop the status bar from every picture, exact ones included. Jip's call; composing is easy.
3. **A settle signal for async content.** Network images and maps are not ready at once. Draw at once, then again after a short wait only when the picture changed, or wait for the host to report image loads done. The cheap rule: draw twice, 300 ms apart, keep the second if they differ.
4. **Put the renderer in the host, with the window subclass and the hidden status bar.** These two details decide whether the safe areas are right; write them down in the host file.
5. **The 2-second target holds:** 5 sizes of one screen take about 0.5 s on top of the 1.3 to 1.8 s reload.

## Not covered

- Landscape, Dynamic Type sizes and dark mode (the renderer takes `dark`, not tried).
- A screen whose layout reads the window scene or `UIScreen.main` directly (would see the 18 Pro's size).
- Sheets and full-screen covers presented from a preview (they present on the host window, not the off-screen one).
- The 17e and Air pictures were drawn but not compared with real simulators.
