# Spike 5: pull the build

**Result: partial.** The mechanics pass. It was run on a second simulator on the same Mac, not on a second Mac, because no second Mac was at hand. Run 22 November 2026, Xcode 27.1, M4 Max.

## What was tried

- Built only the app target of zwaailicht for the simulator (Debug, arm64), from the throwaway clone in `spikes/3-ios-flow/testbed`.
- Zipped the `.app` with `ditto`.
- Created a second simulator on a different device and a different iOS version from the one it was built against: "Avec Spike B", iPhone 17 Pro, iOS 26.5 (the build ran on an iPhone 18 Pro, iOS 27.0).
- Unzipped into a fresh folder, `simctl install`, `simctl launch`. No Xcode build on that side.
- `spikes/5-pull-build/pull.mjs`: a localhost link (`http://127.0.0.1:4521/open?device=<udid>`) that downloads the zip over HTTP, unzips, installs and launches.

## Done when: met in part

"The app runs on the second Mac with no build there; note what state is missing."

- The app ran on the second simulator with live data, with no build step. Screenshot: `spikes/5-pull-build/out/sim-b-first-launch.png`.
- **Not tested: a physically different Mac.** What a second Mac adds that this run did not cover: a different Xcode or runtime version, and Gatekeeper quarantine on a downloaded zip. The build is ad hoc signed with no team and contains no absolute paths to this Mac (checked with `strings`), so nothing found here suggests it would fail.

## Measured

| What | Value |
| --- | --- |
| Clean build, app target only | 11 s |
| `.app` size | 8.0 MB |
| Zip size | 3.6 MB |
| Zip | 0.18 s |
| First install on a fresh simulator | 4.4 s |
| Link to running app, later runs (download, unzip, install, relaunch) | 0.7 to 0.9 s |
| of which install | 0.31 to 0.45 s |
| of which launch | 0.23 s |
| First boot of the new simulator (while a build was running) | 57 s |

## State that does not come along

- **Permissions.** The location prompt appeared again. `simctl privacy <udid> grant location <bundle id>` grants it without a prompt (used on the first simulator; it took effect after a relaunch).
- **The app's own data.** UserDefaults differ per simulator. zwaailicht stores a `device` id there and keys saved places to it on its backend, so the second simulator starts with no places.
- **Simulated location**, set per simulator with `simctl location`.
- Keychain items and the push token (not inspected; a simulator has no real push delivery).

## What contradicts or sharpens the plan

- **"Launch with a link" cannot mean the app's own URL.** zwaailicht registers no URL scheme, and `simctl openurl zwaailicht://open` fails with LaunchServices error 115. The link has to go to the daemon, which installs and launches by bundle id. That is what `pull.mjs` does.
- **Use the app-only build, not the test build.** The build that `xcodebuild test` leaves behind has the test bundle inside `PlugIns/`. It installs, but it is not what should be shipped around.
- The estimate "pulling a simulator build onto another Mac works as described" is confirmed for another simulator and still open for another Mac.
- Rebuild estimate: the plan says 10 to 30 s for rebuild and relaunch. A clean build of this small app took 11 s, and install plus relaunch under 1 s, so the low end holds here. Not measured on a large app.
- First boot of a simulator took 57 s here, against 21 s in the research note. It ran alongside a build and on a different runtime, so treat boot time as 20 to 60 s.
