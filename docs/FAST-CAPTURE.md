# Avec: fast capture and device groups

6 December 2026. A plan, nothing built or measured. It follows `docs/SEAMLESS.md` and replaces the plan's hot-reload step (InjectionNext with an annotation per view).

Labels: **read** (from an article or documentation, not tried by us), **to try** (a guess until a spike proves it), **estimate**.

## Why

The biggest complaint today: it takes a long time between Claude making a change and the change showing in Avec. And screens are shown on one device only.

After a turn Avec builds the app, relaunches the preview host once per screen state (again for dark), reads coverage and takes the screenshot: about 5.7 s a still, one at a time, on one simulator. Doing more devices the same way would multiply that.

## The idea

**One running app, reloaded in place, drawing each changed screen at many sizes.**

1. Claude saves a file. The running preview host takes the new code in about a second, with no build and no relaunch.
2. Coverage already says which screens ran that code. Only those are drawn again.
3. Each is drawn off screen at every size of its device group, in the same process.

The target: a change shows on the canvas within two seconds, on every iPhone size at once. A full build stays as the fallback.

## Part 1: hot reload

From an article Jip tested elsewhere (read: `x.com/aswincode/status/2128239979050696812`):

- **The engine is InjectionLite** (John Holdsworth, MIT). On save it finds that file's compile command in Xcode's build log, compiles just that file into a small library, loads it into the running app and points calls at the new code.
- **Inserted, not linked.** The engine and a small shim are one simulator-only library, inserted at launch (`SIMCTL_CHILD_DYLD_INSERT_LIBRARIES`). The app's binary never holds it, so a TestFlight build cannot carry it.
- **One link flag on hot-reload builds only** (`-Xlinker -interposable`), given on the command line. Normal builds are untouched. These builds cannot use Xcode's compilation cache: about 10% slower cold.
- **Results a machine can read.** One JSON line per save: reloaded, or did not compile with file and line. A wait command exits 0 or 1.
- **One worktree at a time.** Only the worktree that launched the app is watched. That is a lane.
- **His numbers on a large app:** 55 s by rebuild; 7.9 s for a file's first save; 0.9 s after.

What reloads, by his account: layout, drawing and logic at once or on the next call; setup code on revisiting the screen. A change to a type's shape (a stored property, an enum case) needs a rebuild.

In Avec:
- The daemon launches the lane's preview host with the library inserted, and reads the JSON lines.
- After a turn: reloaded means redraw the affected screens; "needs a rebuild" or "did not compile" means today's build, with the reason shown.
- The live simulator updates the same way.
- The first-build gate and the hold apply unchanged: a hot-reload launch is a build of the project's code, and a reload runs it.

Not known: the article is about UIKit, where its hook marks views dirty. zwaailicht is SwiftUI, and Avec's preview host compiles the app's sources into itself. Both are spike 1.

## Part 2: many sizes from one simulator

A SwiftUI preview can be drawn off screen at any size, with a device's traits (size class, safe areas, text size, light or dark), and saved as a picture. Snapshot-testing libraries make "iPhone SE, iPhone Pro Max" from one simulator this way.

| Group | How it is captured | Cost |
| --- | --- | --- |
| iPhone, every size | Off screen in one iPhone simulator | Cheap |
| iPad, sizes and orientations | Off screen in one iPad simulator. An app knows it is on an iPad; that cannot be faked from an iPhone | One more simulator |
| iPhone Duo | Its own simulator. Closed, half open and open are states of one screen, since the hinge decides which display is lit | One more simulator, three postures |
| Mac | The Mac build runs on the Mac itself | No simulator |

Limits:
- **Off-screen pictures are not exact:** no real status bar or home indicator, and glass may differ. One real device per group is the reference; the rest are marked as size previews.
- **Walked flows stay on one device** per group, at first.
- **Element regions** for pinning comments have to be read inside the app rather than from the simulator. Fine in debug builds; to try.
- **Simulators cost memory** (3 to 4.5 GB each, measured earlier). A group's simulator boots only when that group is on screen or asked for.

## Part 3: on the canvas

- **Groups by device family:** iPhone, iPhone Duo, iPad, Mac, from what the Xcode project says it supports. The agent records them in the screen map, as it does for web viewports.
- **A device control beside Light / Dark / Both:** one family, or all side by side. It reuses the grid web pages have for desktop, tablet and mobile.
- **Comments stay pinned to the element,** show on every device, and remember the device they were made on.
- **Filled in by need:** the group and size in view first; the rest follow or wait until opened.
- **Every picture says what it is:** exact (a real simulator) or a size preview.

## To try first

Each on a throwaway clone of zwaailicht under `spikes/<n>/testbed`, with numbers written down.

1. **Hot reload in the preview host, SwiftUI.** Insert the library, edit a view body, a view model and a stored property. Time from save to new pixels. What reloads, what needs a rebuild, and whether it works without an annotation per view.
2. **One screen at five iPhone sizes, off screen.** Time per picture. Compare each with a real simulator of that size, pixel by pixel, and say what differs.
3. **Element regions read inside the app,** against what the simulator reports today.
4. **Reload, then redraw only the screens coverage names.** End to end on one change: save to pictures on disk.
5. **The iPhone Duo simulator:** the three postures as states, time per posture, and what a size preview cannot show.
6. **An iPad simulator and the Mac build alongside:** memory and time with all groups up, and with groups booted only when asked for.

## Order

| Step | What | Estimate |
| --- | --- | --- |
| 1 | The six spikes | 3 to 4 days |
| 2 | Hot reload in the daemon, with today's build as fallback | 3 days |
| 3 | iPhone sizes off screen, with exact and preview marked | 3 days |
| 4 | Device groups in the map and on the canvas | 4 days |
| 5 | Duo, iPad and Mac groups | about a week |

It starts after 0.5.0 is out, so it builds on the joined code.

## Open for Jip

1. Does zwaailicht, or the app you have in mind, support iPad and Mac today, or is iPhone plus Duo the real case for now?
2. Size previews that are near instant but not pixel-exact, with one exact device per group: acceptable?
