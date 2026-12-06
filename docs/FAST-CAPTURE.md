# Avec: fast capture and device groups

6 December 2026. The plan after six spikes (`docs/spikes/18` to `23`). It follows `docs/SEAMLESS.md` and replaces the plan's hot-reload step (InjectionNext with an annotation per view). Steps A to D are built; see Built, below.

Labels: **measured** (by a spike on a throwaway copy of zwaailicht, M4 Max), **estimate**.

## Why

The biggest complaint today is the wait between Claude making a change and the change showing in Avec. Screens are also shown on one device only.

After a turn, Avec does three things: it builds the app, relaunches the preview host once per screen state (and again for dark), and takes a screenshot. Each still takes about 4.2 s (measured), one at a time, on one simulator. One change to one view needed 6 stills: **28.8 s** (measured, spike 21).

## The idea

**One running app, reloaded in place, drawing each changed screen at many sizes.**

1. Claude saves a file. The running preview host takes the new code with no build and no relaunch.
2. Coverage already says which screens ran that code. Only those are drawn again.
3. Each one is drawn off screen at every size of its device group, in the same process.

The same change as above: **3.7 s from the save to 30 pictures on disk** (6 screens × 5 iPhone sizes, with element regions; measured, spike 21). The first picture is ready about 1.4 s after the save. A full build stays as the fallback.

## Part 1: hot reload

- **The engine is InjectionLite 3.0.4** (John Holdsworth, MIT), pinned to commit `6deabed`, along with its four dependencies. On save it finds that file's compile command, compiles just that file, loads it into the running host and points calls at the new code.
- **Inserted, not linked.** The engine and a small shim are one simulator-only library, built once per Xcode version and inserted at launch (`SIMCTL_CHILD_DYLD_INSERT_LIBRARIES`). The app and its project never hold it.
- **Hot-reload builds take three settings on the command line:** `-Xlinker -interposable`, `-Xfrontend -enable-private-imports`, and no compilation cache. The cold build cost nothing extra here: 9.0 s against 9.0 s (measured).
- **The shim writes one JSON line per event:** compiled, reloaded, did not compile (with file and line), needs a rebuild. InjectionLite says most of this only in its printed output, which the shim reads.
- **Save to new pixels: 1.3 to 1.8 s** (median, measured). No view needs an annotation.

What the spikes found that the plan did not know:

- **The host must ask for the redraw.** SwiftUI does not draw a view again because its code changed. The preview host listens for the reload and changes the preview's `.id`.
- **Private views need `-enable-private-imports`.** Without it, a private declaration's symbol cannot be rebound, the engine reports success, and nothing changes. 29 of zwaailicht's 52 views are private.
- **Avec must keep the compile commands itself.** Xcode keeps only its last few build logs, and an incremental build logs only what it compiled. After a few builds the engine loses a file's command. The daemon saves every compile command per project from each build log.
- **A stored property added to a view struct crashes the host, and nothing reports it** (5 of 5 tries). On a class, the engine reports it, then loads it anyway on a retry. So Avec decides before reloading: if the diff adds, removes or retypes a stored property, it rebuilds instead. If the host dies anyway, Avec notices, rebuilds and relaunches.
- **A reload resets the screen's own state** (scroll position, typed text), because the preview is built again. That is right for stills. For the live simulator a person is using, it would undo what they were doing.

In Avec:

- The daemon launches the preview host with the library inserted and reads the JSON lines:
  - reloaded: redraw the affected screens;
  - did not compile: say so with file and line, and keep the last good pictures;
  - needs a rebuild: today's build.
- **The live simulator keeps today's behaviour** until the reset above is solved. Hot reload redraws stills only, unless the person switches reload on for the live simulator.
- **The first-build gate and the hold apply to every new path.** A hot-reload launch is a build of the project's code, and a reload runs it.

## Part 2: many sizes from one simulator

The preview host draws a preview off screen at any size: a window with the device's safe areas and traits, `drawHierarchy`, 8-bit sRGB.

- **About 0.1 s a picture:** 15 pictures in 1.5 s (measured, spike 19).
- **On a 3x iPhone it matches a real simulator of that size, except for the status bar.** On the 2x SE only the edges of shapes differ.
- **Element regions are read inside the host:** accessibility switched on in the process, then the elements walked. All 94 elements matched the simulator's own tree, 92 of them with the same frame, at 9 ms a picture (measured, spike 20).
- **Network images need a second pass.** A picture is drawn again after a short wait, and the second one is kept if it changed.

| Group | How it is captured | Status |
| --- | --- | --- |
| iPhone, every size | Off screen in the project's own simulator | Built |
| iPhone Duo | Its own simulator. Closed and open are two sizes of every state | Built |
| iPad | Off screen in one iPad simulator | Waits for an app that builds for iPad |
| Mac | The Mac build, run on the Mac | Waits for an app that builds for Mac |

What the spikes found:

- **The Duo's closed and open are the two states.** Closed lights the outer display (466×678, compact), open the inner one (951×669, regular width). Half open drew the same picture as open. A posture change takes 1.4 to 2.3 s. The status bar is a column on the right on both displays.
- **Size previews for the Duo are not good enough from an iPhone.** With the Duo's metrics, two of three screens match; a SwiftUI `List` still runs under the side column. The Duo is captured in its own simulator.
- **zwaailicht is iPhone only.** Its Mac build needs the Mac on the team's provisioning profile. On an iPad it shows as a phone-sized window. iPad and Mac groups wait for an app that builds for them.
- **A simulator costs about 2 GB of private memory and 3.5 to 4.5 GB of the machine's memory** when kept up. It takes **12 to 17 s from cold to its first picture**, with a minute of 7 to 11 cores (measured, spike 23). A group's simulator boots only when that group is on screen or asked for, and shuts down after a while out of view. A project never has more than its own simulator plus one booted.

## Part 3: on the canvas

- **Groups by device family:** the screen map lists the project's families and sizes. The agent maintains them, as it does web viewports.
- **A device control beside Light / Dark / Both:** one size, or all side by side, in the grid web pages have for desktop, tablet and mobile.
- **Every picture says what it is:** exact (a real simulator at that size) or a size preview. The project's own simulator size is the exact one.
- **Comments stay pinned to the element,** show on every size, and remember the size they were made on.
- **What is in view is drawn first.**
- **Walked flows stay on today's path,** on one device.

## Order

| Step | What |
| --- | --- |
| A | Hot reload in the daemon for the preview host, with today's build as fallback, the compile commands kept, the stored-property check and crash recovery |
| B | After a reload, redraw only the screens coverage names, off screen, at the project's iPhone sizes, light and dark, with element regions, through the existing stills and tiles |
| C | Device groups in the screen map and a device control on the canvas |
| D | The iPhone Duo as its own group, closed and open, booted only when needed |

iPad and Mac groups are not built now.

## Built

Measured through a throwaway daemon on the throwaway zwaailicht clone, one body-only edit to `IncidentDetail.swift`, 5 runs:

- **The reload: 1.5 to 1.8 s** from the save.
- **The 12 exact stills (6 states, light and dark) take 34 to 36 s after it.** They are still taken on screen, one at a time, scrolled and stitched when tall: about 2.9 s each. This is now the wait.
- **The 48 size previews (4 other sizes) take 11.3 to 11.5 s after that.** About 0.24 s a picture, with regions, through the daemon's stills.
- **Save to the last of 60 pictures: 46.7 s median, 47.8 s worst.** Today's path took 28.8 s for the 6 exact stills alone.

Then, as decided for Jip: the project's own size is drawn off screen too, first, and the exact stills follow in the background. Same edit, 3 runs:

- **Save to the previews of the project's own size on the canvas: 6.1 to 6.4 s**, the first change after the host starts included. It was 16 s only on a simulator made minutes before, still busy with its first boot: everything on it was 2.4 times as slow, the exact stills too. Warming the host with one picture after it starts changed nothing, so it is not done.
- **Save to all 60 previews: 17.4 to 17.7 s.**
- **Save to the exact stills, each replacing its preview: 53.3 to 53.7 s.** They come after the other sizes, at the back of the simulator's queue, and stop when a newer change or a live view comes. The cost is per picture, not the queue: about 3 s each on screen (35 to 39 s for 12), after 17 s of previews. A state whose previews did not change keeps its exact stills from the version before; with nothing changed on screen, they are there 17.7 s after the save, with the last preview.

What building it found:

- **A size preview has no status bar.** The exact still brings it.
- **A scrolling screen is drawn whole off screen where its scroll view grows with the window.** In zwaailicht, 10 of 30 states draw whole: NearbySheet list and withAlert, IncidentDetail live, ambulanceOnly, large and cleared, Menu default and policeHidden, Neighbourhood figures, VehicleTiles all. The other 20 fit on one screen. None fell back to the first screen only.
- **Network images get no second pass yet.**
- **The in-view order works on this Mac's own canvas.** A shared canvas does not pass it on yet.

## Open for Jip

1. **Status bar on size previews:** draw a fixed one on them, or crop it from every picture? On the Duo the status bar is a column on the right.
2. Is there an app that builds for iPad or Mac to test those groups with?
