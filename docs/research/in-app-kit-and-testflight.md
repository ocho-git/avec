# The in-app kit and TestFlight

Researched 22 November 2026. "Verified" means read that day in Apple's documentation, a vendor's docs, repo source, or local `devicectl` help (Xcode 27.1).

## Two findings that shaped the plan

- **TestFlight screenshot feedback arrives by webhook** with tester, build and device, so a useful first step needs no code in the app.
- **iOS 27 moved screen capture to ScreenCaptureKit** and deprecated ReplayKit. `SCContentSharingPicker.presentForCurrentApplication()` captures only your app, with no extension.

## TestFlight feedback

- `GET /v1/apps/{id}/betaFeedbackScreenshotSubmissions`, with filters on build, device model, OS version and tester, max `limit` 200, `include=build,tester`.
- Attributes include `comment`, `email`, `createdDate`, `deviceModel`, `osVersion`, `buildBundleId` and `screenshots[]`. Each screenshot has `url`, `width`, `height` and `expirationDate`, so copy it to R2 promptly.
- Webhooks: `POST /v1/webhooks` with `eventTypes`, `secret`, `url`. Relevant events: `BETA_FEEDBACK_SCREENSHOT_SUBMISSION_CREATED`, `BETA_FEEDBACK_CRASH_SUBMISSION_CREATED`, `BUILD_UPLOAD_STATE_UPDATED`.
- The payload is thin (type, id). Fetch the submission afterwards.
- Signature header: `x-apple-signature: hmacsha256=<hex>`.
- Roles allowed: Admin, App Manager, Developer.

## Getting builds to phones

- Upload with the `asc` CLI (`asc publish testflight --group ... --wait`) or the Build Upload API.
- Processing is typically 5 to 30 minutes, from reports, not an Apple figure.
- Internal testers: up to 100, no review. External: up to 10,000, first build to a group is reviewed. Builds last 90 days.
- Fast path for your own devices: `xcrun devicectl device install` and `process launch`, in seconds, with development signing and Developer Mode.
- Ad hoc: 100 registered devices per product family per year.

## Kit design, in build order

| Step | Feature |
| --- | --- |
| 1 | One WebSocket to the canvas's Durable Object, announcing build, git commit, device and tester |
| 2 | `.reviewScreen("Checkout", file: #fileID, line: #line)`, inserted by the agent; current screen sent as breadcrumbs |
| 3 | Shake or a debug button to capture: re-render the window, annotate, upload with screen and build |
| 4 | Deep link in: `.onOpenURL` router; the agent side can use `devicectl ... process launch --payload-url <url>` |
| 5 | `@Tunable` values over the same socket |
| 6 | App-only streaming into a huddle (deferred) |

Compile the kit out of App Store builds with a build flag.

## Findings behind the design

### Triggers

- Sentry's SDK swizzles `UIWindow.motionEnded` for shake and observes `UIApplication.userDidTakeScreenshotNotification`, then re-renders the app's own windows, because the notification carries no image.
- iOS 26 made full-screen screenshot previews the default, so a sheet shown at screenshot time competes with the system editor. Make shake or a button the main trigger.

### Knowing the screen and the element

- Vendors recommend an explicit screen-name modifier. PostHog says automatic SwiftUI screen names "may not be very meaningful".
- Walking the view tree is a dead end on iOS 26 and later: SwiftUI draws text and images as bare layers with no backing view. Sentry calls SwiftUI hierarchy support "highly limited".
- The accessibility tree works in-process only with a private call (`_AXSSetAutomationEnabled`, used by `cashapp/AccessibilitySnapshot`). Fine for debug, risky for TestFlight uploads.
- Tap to source has no runtime support. Use a `.reviewElement()` modifier that registers its frame with `#fileID` and `#line`, and hit-test against that.

### Streaming the phone

- LiveKit's Swift SDK (2.19.0, Apache-2.0) supports ScreenCaptureKit on iOS 27, a broadcast extension, and in-app ReplayKit capture below 27.
- Cloudflare RealtimeKit's iOS SDK documents only the broadcast extension route, which shows the whole phone.
- Cheap alternative: `drawHierarchy` JPEGs at a few frames a second over the existing socket. No prompt, no video stack, but no video or camera content.
- Avoid for shared sessions: the broadcast extension, full-display capture and Mac-side capture. They show notifications and other apps.
- ShowTime (MIT) draws touches in-app.

### Remote control of a real phone

Decided against. Summary of why:

- iPhone Mirroring is unavailable in the EU and needs the phone locked.
- `devicectl` has no input commands.
- Every Mac-tethered route (WebDriverAgent, Xcode device interaction) reaches the whole phone.
- In-app replay through public accessibility APIs would confine control to the app, but was not tested.

### Live tuning

- No open-source library does remote tuning for SwiftUI.
- Prior art for declaring tunables: DialKit (web, MIT), SwiftTweaks (MIT, UIKit era).
- Sketch: an `@Observable` store keyed by string, plus `@Tunable("card.radius", 16, in: 0...40)` capturing `#fileID` and `#line`. The app sends a manifest on connect; the Durable Object fans out `{key, value}`; the agent writes the final literal back.
- Use a cloud WebSocket, not Bonjour, to avoid the local-network prompt.

### Links from canvas to device

- Use an https universal link under the canvas's domain. Reports are mixed for TestFlight builds; test on a non-developer phone.
- Put screen id, a named scenario and the build number in the link.
- App Clips do not fit.

## Prior art worth reading

| Project | Licence | Why |
| --- | --- | --- |
| `getsentry/sentry-cocoa` | MIT | Shake and screenshot triggers |
| `Lickability/PinpointKit` | MIT, archived | Best annotation code |
| `AndreasInk/BetaFeedbackKit` | MIT | Delayed notification after a screenshot |
| `livekit/client-sdk-swift` | Apache-2.0 | iOS 27 app-only capture |
| `cashapp/AccessibilitySnapshot` | Apache-2.0 | In-process accessibility tree |
| `joshpuckett/dialkit` | MIT | How tunables are declared |

## Sources

- https://developer.apple.com/documentation/appstoreconnectapi/beta-feedback-screenshot-submissions
- https://developer.apple.com/videos/play/wwdc2025/324/
- https://github.com/livekit/client-sdk-swift/blob/main/Docs/ios-screen-sharing.md
- https://developers.cloudflare.com/realtime/realtimekit/core/ios-screen-sharing/
- https://developer.apple.com/forums/thread/831465
- https://support.apple.com/120421
- https://github.com/getsentry/sentry-cocoa
- https://github.com/Lickability/PinpointKit
- https://github.com/cashapp/AccessibilitySnapshot
- https://github.com/rorkai/App-Store-Connect-CLI
