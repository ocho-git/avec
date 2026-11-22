# Spike 6: one preview, live from a link

**Result: pass.** Run 22 November 2026, Xcode 27.1, iPhone 18 Pro simulator on iOS 27.0, SnapshotPreviews 0.20.0.

## What was tried

- A host app of 73 lines (`spikes/6-preview-host/PreviewHostApp.swift`) on `SnapshotPreviewsCore`. It handles `previewhost://open?file=<Module/File.swift>&line=<n>`, finds the preview with `FindPreviews.findPreviews()` and shows `preview.view()` as a normal, live view.
- Built as a second app target in the zwaailicht clone. The target compiles the app's own sources, minus its `@main` file, so the previews are in the host's binary. The module name is kept as `Zwaailicht` so file IDs in links read `Zwaailicht/SpikePreviews.swift`.
- Opened three previews: by link with Safari in front, by link with the host in front, and by cold launch with arguments.

## Done when: met

"One zwaailicht preview opens interactively from a link."

- `previewhost://open?file=Zwaailicht/SpikePreviews.swift&line=38` opened the incident detail preview (`spikes/6-preview-host/out/detail-live.png`). Line 38 is inside the preview's body; the host picks the preview that starts at or above the line.
- It is live: the Look Around image loaded from the network, and in the menu preview a tap turned a toggle on and switched a service tile off (`out/menu-live-after-taps.png`).

## Measured

| What | Value |
| --- | --- |
| Host app build, first time (package already built) | 7 s |
| Host app rebuild after editing a preview | 4 s |
| `simctl openurl` returns | 0.15 s |
| `simctl launch` with arguments returns | 0.18 s |
| Host app source | 73 lines |

Time from link to the preview being on screen was not measured more finely than "within the 2.5 s wait before the screenshot".

## What contradicts or sharpens the plan

- **A link can raise a system prompt.** With Safari in front, `simctl openurl` showed "Open in Previews?" and waited for a tap. With the host itself in front, it opened directly (the home screen was not tried). Launch arguments never prompt: `simctl launch <udid> dev.avec.previewhost -previewFile <file> -previewLine <n>`. Use launch arguments for cold starts and a link only when the host is already in front.
- **The host is not a separate app that loads the user's app.** Preview discovery reads the running binary, so the app's code has to be compiled into the host. Here that is a second target in the same project, generated with xcodegen. For a project without xcodegen the daemon has to add a target or a scheme some other way.
- **A preview shows only what it sets up.** The menu preview has no navigation destinations, because the app registers them in `MapScreen`. Tapping a row that pushes a screen does nothing there. Previews meant for live use need the navigation container around them.
- The research note's claims hold: `SnapshotPreviewsCore` is public, `findPreviews` returns `fileID`, `line` and `previews[i].view()`, and about 100 lines is enough.
- The closed-source `PreviewsSupport.xcframework` worked on Xcode 27.1. That is one data point, not a promise for the next Xcode.

## Not covered

- Streaming this host to a browser (that is spike 4's path, pointed at this app).
- Hot reload inside the host.
- `PreviewProvider`-style previews and previews with several variants; only `#Preview` was used.
