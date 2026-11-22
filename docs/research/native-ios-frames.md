# Native iOS frames

Researched 22 November 2026. Labels: **V** verified from a primary source, **L** measured or checked locally (Xcode 27.1, macOS 27.0, M4 Max, 128 GB), **I** inferred, **U** unverified.

## Bottom line

- Rendering SwiftUI in a browser is not viable for a real app. Tokamak was archived in January 2026; SwiftUIWeb is a 14-star preview with no UIKit, Combine or SwiftData. (V)
- Static frames are solved with existing tools.
- Interactive frames come from streaming a simulator.
- Element to source file and line has no ready-made answer for SwiftUI.

## Stills

### Rendering previews

| Tool | Notes |
| --- | --- |
| SnapshotPreviews (`getsentry/SnapshotPreviews`, MIT, v0.20.0) | Finds previews at runtime from the `__swift5_proto` section. `TEST_RUNNER_SNAPSHOTS_EXPORT_DIR=... xcodebuild test` writes PNGs with JSON sidecars (`display_name`, `group`, `preview.line`, and more). Snapshot names include the file path. Expands the first scroll view to full height by default; `.snapshotExpansion(false)` opts out. (V) |
| Prefire (`BarredEwe/Prefire`, Apache-2.0, 6.6.2) | `prefire render` writes PNG and JSON; `prefire board` builds an HTML board; `prefire mcp` exposes `list_previews`, `render_previews`, `build_board`. `.previewUserStory(.auth)` orders previews into flows; `.previewState(.loading)` marks states. `NavigationView` previews do not work in its Playbook. (V) |
| Xcode `RenderPreview` (via `xcrun mcpbridge`) | Inputs `sourceFilePath`, `previewDefinitionIndexInFile`. Returns a static `previewSnapshotPath`, `displayName`, `sourceLineNumber`. There is no interactive mode and no tool that lists previews. Full schema in `reference/xcode-27.1-mcp-tools.jsonl`. (L) |

Previews must be compiled into the build: `#if DEBUG || PREVIEW_GALLERY`, no whole-module optimisation stripping, Preview Content assets included. (V)

A third-party write-up reports glass effects missing from snapshot captures on iOS 26. Check early. (U)

### Walking flows

- **Xcode 27 `DeviceInteraction*` tools:** `StartSession` returns `interactionSessionKey` and `deviceUUID`. `Synthesize(interactionCommand: "t 100 200")` returns `screenshotPath`, `hierarchyPath`, `logsPath`. `InstallAndRun` accepts `commandLineArguments` and `environmentVariables`. (L)
- **serve-sim:** `ax` gives the accessibility tree as JSON; `tap @eN`, `settle`, `record`. (V)
- **AXe:** `describe-ui` returns frame, label, identifier, role. GPL-3.0 after v2.0.4, so run it as a CLI, do not bundle it. (V)
- **Maestro:** YAML flows with `takeScreenshot` and recording. (V)
- **idb:** needs idb-companion 1.5.1 or later on Xcode 27. (U)

### Scroll and pinned bars

Capture twice, device-height and expanded. Read bar frames from the hierarchy, crop bars from the first capture and content from the second, compose with `position: sticky`. Glass-style bars bake in what was beneath them. (I)

### Element to source

- Frame to file and line works today (`RenderPreview`, SnapshotPreviews).
- Element level: use the accessibility tree for frames, labels and identifiers, with an `accessibilityIdentifier` convention such as `CheckoutView.payButton` that the agent maintains.
- More exact: a debug-only modifier such as `.canvasTag(file: #fileID, line: #line)` reporting frames to a JSON sidecar. (I)

## Live single screen

- SnapshotPreviews' `PreviewGallery` renders previews as real interactive views (`AnyView(preview.view())`). (V)
- `SnapshotPreviewsCore` is public. `FindPreviews.findPreviews(...)` returns `[PreviewType]` with `fileID`, `line`, `typeName` and `previews[i].view()`. (V)
- A host app of about 100 lines can resolve `previewhost://open?file=Module/File.swift&line=42` in `.onOpenURL`. Launch with `simctl openurl` or launch arguments. (I)
- The view is extracted with reflection plus a closed-source `PreviewsSupport.xcframework`, which can break across Xcode versions. (V)

## Live app, streamed

### serve-sim (`EvanBacon/serve-sim`, Apache-2.0, v0.1.50)

- **Source:** SimulatorKit framebuffer to IOSurface to `CVPixelBuffer`, event-driven with a 5 fps idle floor.
- **Codec:** hardware H.264 High through VideoToolbox, real-time, no frame reordering, keyframe every 5 s. Decoded in the browser with WebCodecs. MJPEG is a fallback (`--codec mjpeg`).
- **Rate:** 60 fps. Default bitrate about 19 Mbps for an iPhone Pro; use `--max-bitrate 4` to `8` for remote viewers.
- **Input:** WebSocket to an in-process HID injector. Touch, keyboard, hardware buttons, rotation.
- **Several simulators:** yes, one helper per device.
- **`serve-sim/middleware`:** Connect-style `simMiddleware({ basePath })`, serving UI, stream and input on one port.
- **Safety:** remote clients need `--auth-token`. Never tunnel `--allow-exec`.
- **Quirks:** Apple silicon only. On Xcode 27 keyboard input needs the Device Hub window in front. Typing is US layout only.

All of the above verified in source and README.

### Through Cloudflare

- A Tunnel carries HTTP and WebSocket, and flushes unbuffered streaming responses, so serve-sim's stream passes through. (V)
- WebSockets drop on idle and on Cloudflare deploys, so add heartbeat and reconnect. (V)
- Expected delay: roughly 60 to 150 ms on the same continent. (I, not measured)
- Each viewer pulls their own copy, so the host's uplink is the cap. (I)
- Upgrade path: publish once to Cloudflare Realtime SFU (the Mac makes outbound UDP; a Tunnel is not involved). A native publisher is 1 to 2 weeks; a hidden browser tab re-publishing is about a day. (I)

### Reference numbers from tapflow's latency log

Localhost decode to present: JPEG 9 to 12 ms; H.264 through WebCodecs 2 to 2.5 ms. Cross-machine scroll p95 about 50 ms. Bandwidth: JPEG scroll 12 to 16 MB/s against H.264 about 2.6 MB/s. (V, the author's figures)

## Hot reload

| Tool | State |
| --- | --- |
| InjectionNext (`johnno1962/InjectionNext`) | 2.0.1 "Change required for Xcode/iOS 27"; 2.0.2RC5 titled "Xcode 27" |
| Inject (`krzysztofzablocki/Inject`) | 1.6.0 |

- Works with edits from an external process: use "Watch Project" or set `INJECTION_PROJECT_ROOT=$(SRCROOT)`. (V)
- Needs one prior Xcode build, `EMIT_FRONTEND_COMMAND_LINES=YES` on Xcode 16.3 and later, and does not work with `COMPILATION_CACHE_ENABLE_CACHING`. (V)
- Setup: debug-only `-Xlinker -interposable`, plus `@ObserveInjection var inject` and `.enableInjection()` per view. (V)
- Only function-body changes inject. Adding or removing stored properties, new files and model-shape changes need a rebuild. (V)
- Reload about 1 to 3 s; rebuild and relaunch 10 to 30 s. (I)

## One simulator per viewer

| Measurement (L) | Value |
| --- | --- |
| Long-running simulator, one app | 4.5 GB, 6 to 9% of a core idle |
| Fresh simulator a few minutes after boot | about 1.6 GB |
| First cold boot | 21.2 s |
| Warm boot | 7.4 s |
| `simctl clone` (source shut down) | 3.8 s |
| Boot of the clone | 2.5 s |
| `simctl io screenshot` | 0.41 s |

Plan for 3 to 4.5 GB per simulator. A 16 GB Mac holds two or three. (I)

Xcode 27.2 has a known issue cloning 27.2-runtime simulators. (V)

## What a simulator is not

- Mouse clicks become touches; trackpad scroll and pinch do not behave like a finger. (V)
- Glass effects differ between simulator and device in several forum reports. (U)
- Performance is not representative. (I)
- No real camera, no real push delivery, no haptics. (V, haptics U)

## Sources

- https://github.com/EvanBacon/serve-sim
- https://github.com/getsentry/SnapshotPreviews
- https://github.com/BarredEwe/Prefire
- https://github.com/johnno1962/InjectionNext
- https://developer.apple.com/documentation/xcode/giving-external-agents-access-to-xcode
- https://github.com/cameroncooke/AXe
- https://raw.githubusercontent.com/jo-duchan/tapflow/main/contributing/streaming-latency-log.md
- https://github.com/TokamakUI/Tokamak
