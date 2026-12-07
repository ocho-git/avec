# Avec: fast capture and device groups

6 December 2026. The plan after six spikes (`docs/spikes/18` to `23`). It follows `docs/SEAMLESS.md` and replaces the plan's hot-reload step (InjectionNext with an annotation per view). Steps A to D are built, and the project-level hold is merged in: every hot-reload build, launch, reload, draw and Duo capture asks its one gate, again just before a build starts or a file's code goes in. See Built, below.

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

Branch `jip/fast-capture-5f70de`, not pushed. Everything below was measured through a throwaway daemon on the throwaway zwaailicht clone, on an iPhone 18 Pro simulator, with one edit to `IncidentDetail.swift` that coverage traces to 6 states (12 pictures in light and dark).

### What happens after a save

1. The daemon checks the change: a stored property added, removed or retyped, a new file, or a file with no kept compile command goes to today's build. The disk must equal the version's tree before the reload and after it, or nothing is drawn.
2. The running preview host takes the change by hot reload. A reload is all or nothing: if one file of several does not compile, the host is stopped and started again on the code it was built with.
3. Every changed state is drawn off screen in the host: the project's own size first, then the other iPhone sizes, light and dark, with element regions read in the app. These are size previews; the canvas marks them "Preview".
4. Then, in the background, the exact still of each state at the project's own size: its preview with the status bar from one picture of the first screen on screen, kept only once the rest of that first screen matches the top of the preview. Where it does not, the preview stays, marked "Preview", and the log says why and by how much. Nothing is scrolled or stitched, so a tall screen costs what one that fits costs. Each replaces its preview as the same screen of the same version, without moving anything on the canvas. It stops when a newer change or a live view comes. A picture whose preview did not change keeps the exact still of the version before.
5. The iPhone Duo, if someone has it on screen: closed and open of every state, in Avec's own Duo simulator, which starts on the code its app was built from and reloads the newer version into it.

### Measured

| From the save to | Seconds |
| --- | --- |
| The reload done | 1.5 to 1.8 |
| The project's own size on the canvas, as previews | 6.1 to 6.5 |
| All 60 previews (5 sizes × 6 states × light and dark) | 17.2 to 17.8 |
| The exact stills, when the previews changed | 115 to 118 (the pass itself 58 to 63 s; before it, the IncidentDetail flow is walked again on today's path) |
| The exact stills, when no preview changed (carried over) | 17.7 |

| Every screen (`fontDesign` in the shared preview environment, 30 states) | Seconds |
| --- | --- |
| Own size on the canvas, as previews | 18.1 |
| All 300 previews | 75 |
| The 60 exact stills | 358 (the pass 282 s, about 5 s a state) |

- A save that changes nothing a picture shows logs nothing for the other sizes: a picture equal to the one already shown is not logged again.
- **About 16 s** to the first previews only on a simulator made minutes before, still busy with its first boot, or while other work loads the Mac. Warming the host after it starts made no difference, so it is not done.
- An exact still costs about 5 s on screen, tall or not (open, settle, one picture, compare). With stitching a tall one took 14 to 25 s, and two of eight came out 300 points short; the save to all 12 exact stills went from 175 to 179 s down to 115 to 118 s.
- Matched screens were 0.00% apart from their previews (a pixel counts as different when a channel is more than 24 apart; more than 0.2% different is a mismatch).
- **Still marked "Preview" after the pass:** on the IncidentDetail edit 1 of 12, every run: IncidentDetail live in light, 30.8% different. Its Look Around picture (MapKit, from the network) is in the preview and not on screen, where the space it takes is missing too. A second and third look 1.5 s apart did not change that, so they were taken out again. On the every-screen edit 4 of 60: NearbySheet list and withAlert, light and dark, 0.6 to 2.3% different; that screen has a map. Not looked into further.

### The log per save

What one save writes to the canvas log (`canvas.sqlite`), measured on the clone with the hold merged:

| Save | Entries | Bytes | Of which previews |
| --- | --- | --- | --- |
| One screen (IncidentDetail: 6 states, 12 own pictures, 48 other sizes, 12 exact) | 75 | 259 KB | 60 entries, 210 KB |
| Every screen (`fontDesign` in the shared preview environment: 30 states) | 343 | 685 KB | 300 entries, 639 KB |
| Every screen, on today's build (`AppClock`, 30 states and 5 flows) | 92 | 233 KB | none |
| One screen, now | 35 | 36.3 to 36.6 KB | 15 entries, 25.3 KB |
| Every screen, now (estimate from the parts: 60 own, 300 other sizes in 19 entries, 60 exact) | about 140 | about 190 KB | |

Now a still's regions and change boxes are kept beside the log as one small file named by the hash of its bytes (`images/<hash>.json`, the same place as the pictures); the entry carries the hash (`details`). This Mac fills frames back in as it reads them. The room keeps the file in R2 and checks it against its name; the canvas fetches it once per hash, only when it has a frame that names it. The other sizes go in up to sixteen at a time as one `frames.captured` entry, with what they share said once. A frame is now about 600 bytes alone and about 390 in a group.

What is left on the one-screen save: 12 own previews (7.6 KB), 11 exact stills (6.8 KB), 6 flow stills (3.5 KB), 48 other sizes in 3 entries (17.7 KB). The target of 30 KB is not met. The other sizes are half of it; drawing them only for sizes someone has chosen would bring the save to about 19 KB and take about 11 s of drawing off every save, but a shared canvas does not pass on what its viewers have in view yet (see Open for Jip).

- A size preview's entry is about 2 to 3.5 KB (regions included); the picture itself is in R2, not the log.
- The every-screen save took 29 s to its own-size previews and 90 s to all 300; asking the hold's gate before each step cost nothing measurable (one-screen numbers unchanged: 6.1 s and 17.8 s).
- In that run the 20 tall exact stills were refused and their whole previews kept, because a system alert covered the screen (below).

### Everyday edits

| Edit | Before opaque type erasure | With it |
| --- | --- | --- |
| Change a string | reloaded | reloaded, 6.4 s to previews |
| Change a colour | reloaded | reloaded, 6.3 s |
| Change a padding value | reloaded | reloaded, 12.7 s (the Mac was busy) |
| Add a modifier | the host hung, then a build | reloaded, 6.5 s |
| Add a subview | the host stopped, then a build | reloaded, 12.3 s (the Mac was busy) |
| Change a private helper function | reloaded | reloaded, 6.3 s |
| Remove a modifier | not tried | reloaded, 6.2 s |
| Change a function in a file with a lazily made `static let` (`AppClock.now`, every screen) | not tried | reloaded, 17.6 to 17.9 s to own previews (30 states), twice |
| Then change a different file in the same host (IncidentDetail after AppClock) | not tried | the host stopped while redrawing, then a build |

Adding a modifier or a subview changes the concrete type behind `some View`. The reloaded body then returned a type its callers were not built for: the engine said "reloaded" and never finished, or the host stopped. Hot-reload builds now set `SWIFT_ENABLE_OPAQUE_TYPE_ERASURE`, Xcode's own setting for previews, which compiles `some View` as `AnyView`.

### What still goes to a build

- A stored property added, removed or retyped (the host would crash).
- A new file, a file that is not Swift, a file with no kept compile command.
- A reload the engine itself doubts ("needs a rebuild"), or one that does not finish in 60 s; the log now says the last thing the engine said.
- Anything while a gate waits: the first build's yes, or the hold.

### What building it found

- **On Xcode 27 the Device Hub cuts a simulator's own touch and keyboard input on every boot.** Taps and swipes reach nothing, in any app, with or without hot reload, so tall screens were not stitched and flow taps failed, on today's path too. It is the OS, not a Mac permission. Before anything runs on a simulator, Avec now checks the flag the Device Hub sets (0.1 s) and, when it is set, clears it and restarts the input services (2 s, once per boot), then attaches serve-sim again. A whole preview is still never replaced by a one-screen exact still, in case a stitch fails.
- **A scrolling screen is drawn whole off screen where its scroll view grows with the window.** In zwaailicht, 10 of 30 states draw whole: NearbySheet list and withAlert, IncidentDetail live, ambulanceOnly, large and cleared, Menu default and policeHidden, Neighbourhood figures, VehicleTiles all. The other 20 fit on one screen.
- **A size preview has no status bar.** The exact still brings it.
- **A system prompt over the app never ends up in a still.** Every picture on a simulator reads the accessibility tree before and after it is taken. A permission prompt shows there as the app's name in quotes asking for something (notifications, location, tracking, photos, contacts) with iOS's own buttons. It is answered with a tap and the picture taken again, up to three prompts; past that no picture is kept and the log says so. The answer is the one a person who said yes would give: Allow, Allow While Using App, Allow Full Access, OK. Measured on the clone: a reinstall showed the location prompt and a flow walk the notifications prompt; both were answered and the pictures were of the app. Nothing is set beforehand with `simctl privacy`: notifications cannot be set there and the screen map's own `launch.permissions` already grants what a project asks for. **Not covered:** alerts the app draws itself (they are part of its screens), prompts worded in another language than English, and a project that wants a prompt answered "Don't Allow".
- **A host can stop on a later reload of a different file, and static properties are not the cause.** In five crash reports the host stopped while redrawing, always on the second or later reload in that host, always as the reloaded file changed (IncidentDetail then AppClock, IncidentDetail twice then PreviewSheet, PreviewSheet and AppClock twice then IncidentDetail), each time with a bad pointer in a SwiftUI body update. `AppClock.swift` with its lazily made `private static let` reloaded fine twice, first after PreviewSheet and then after itself; the same file reloaded again and again never stopped a host in about twenty runs. So a file with static properties does not go to a build. The daemon now notices a host that stops during a reload within 2 s instead of after 60 s, then builds as before (about 3 minutes to exact stills). Proposed, not built: when a change touches a file the host has not reloaded before, start the host again from its build and reload every file changed since then in one go (seconds, against a build).
- **A map is capped at 1,500 pictures per change** (states with a preview × sizes × appearances).
- **Network images get no second pass yet.**
- **What is in view is drawn first on this Mac's own canvas.** A shared canvas does not pass it on yet.

### Deploying

- A size is part of a picture's subject (`@size` in `subjectKey`). A Worker or canvas from before this treats every size as the same picture, and the canvas would show a random size of a screen. **The Worker and the canvas deploy before any Mac sends sizes.**
- The same order holds for the smaller log: an older Worker refuses `frames.captured` and has no `/details/<hash>`; an older canvas ignores `frames.captured` (it skips ops it does not know) and shows new frames without regions or change boxes. Old entries in the log still read as before.

### Nobody has seen yet

- The canvas in a browser: the size control, the "Preview" mark, a preview being replaced by its exact still without a flash, comments on a preview staying pinned.
- The Duo on the canvas, and a Duo reload after a turn.
- Any of this on Jip's own Mac or daemon.

## Open for Jip

1. **Status bar on size previews:** draw a fixed one on them, or crop it from every picture? On the Duo the status bar is a column on the right.
2. Is there an app that builds for iPad or Mac to test those groups with?
3. **Other sizes only when chosen?** Drawing the other iPhone sizes only for a size someone has picked on the canvas would bring a one-screen save to about 19 KB of log (now 36 KB, the target 30) and take about 11 s off every save. The cost: the first look at another size waits a few seconds for it, and on a shared canvas nobody but the owner could ask until in-view keys are passed on.
