# Avec: fast capture and device groups

6 December 2026. The plan after six spikes (`docs/spikes/18` to `23`). It follows `docs/SEAMLESS.md` and replaces the plan's hot-reload step (InjectionNext with an annotation per view). Steps A to D are built, and the project-level hold is merged in: every hot-reload build, launch, reload, draw and Duo capture asks its one gate, again just before a build starts or a file's code goes in, with what it decides on read off the event loop first, and a project is read only through Avec's own repository. See Built, below.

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

**Hot reload is on by default.** 0 crashes in 67 reloads over two projects on what ships (below), so `HOT_RELOAD_DEFAULT` in `packages/daemon/src/capture/hot.ts` is true again, as CLAUDE.md decides. A crash stays cheap: it takes only that project off hot reload until Avec starts again. To turn it off for one project, set `"hotReload": { "<lane id>": false }` in `settings.json` in Avec's data folder and restart Avec; off, every change is a build, and the host runs without the reload library. Nothing reloads, and no web page is kept open, while a project is guarded.


Branch `jip/fast-capture-5f70de`, not pushed. Everything below was measured through a throwaway daemon on the throwaway zwaailicht clone, on an iPhone 18 Pro simulator, with one edit to `IncidentDetail.swift` that coverage traces to 6 states (12 pictures in light and dark).

### What happens after a save

1. The daemon checks the change: a stored property added, removed or retyped, a new file, or a file with no kept compile command goes to today's build. The disk must equal the version's tree before the reload and after it, or nothing is drawn.
2. The running preview host takes the change by hot reload. A reload is all or nothing: if one file of several does not compile, the host is stopped and started again on the code it was built with.
3. Every changed state is drawn off screen in the host, light and dark, with element regions read in the app: the project's own size always, and another iPhone size only when someone has it chosen now or chose it in the last 30 minutes (remembered per project). These are size previews; the canvas marks them "Preview".
4. Then the exact still of each changed state at the project's own size, only for pictures someone has in view: its preview with the status bar from one picture of the first screen on screen, kept only once the rest of that first screen matches the top of the preview. Where it does not, the preview stays, marked "Preview", and the log says why and by how much. Nothing is scrolled or stitched, so a tall screen costs what one that fits costs. Each replaces its preview as the same screen of the same version, without moving anything on the canvas. With nobody watching live, this pass runs straight after the previews, before the app is built for the flows. It stops when a newer change or a live view comes. A picture whose preview did not change keeps the exact still of the version before. A picture not in view stays a preview until someone looks at it; then its exact still is taken for the same version. "Someone" is the owner: an exact still opens its state on the simulator's screen, which the owner may be watching, so other people's views never cause one. A picture only a viewer looks at stays a preview, by design. A size a viewer picks is drawn only when the host is already in front and nobody watches live; otherwise it waits for the owner's next look or the next capture, which brings the host forward. A pass stopped for something newer is taken again once, on the next catch-up.
5. When someone picks a size that is not drawn for this version, the running host draws it then, what is in view first, and the canvas shows the previous version's picture of that size, dimmed, until it lands. A size the map has but nobody has drawn yet is offered all the same.
6. The iPhone Duo, if someone has it on screen: closed and open of every state, in Avec's own Duo simulator, which starts on the code its app was built from and reloads the newer version into it.

### Measured

Measured on 7 December, on the code merged with the hold's hardening (`codex/codex-integration`), with the 12 own-size pictures of IncidentDetail in view and no other size chosen:

| From the save to | Seconds |
| --- | --- |
| The reload done | 1.8 to 1.9 |
| The project's own size on the canvas, as previews (all that is drawn) | 7.0 to 7.1 on the canvas; 6.2 to 6.4 inside the daemon |
| The 12 exact stills | 45 to 50 (the pass itself 38 to 42.5 s, about 2.9 s a still; target 45) |
| A size picked on the canvas, its 12 pictures | 3.3 to 4.5 after the pick (target 3) |
| The exact stills, when no preview changed (carried over) | 17.7 (before) |

- Before this round the save to the exact stills was 115 to 118 s. It came down in three steps: no flow walked first (with nobody watching live the pass starts straight after the previews), the pass put in the simulator's queue in the same tick (a tick later it waited about 35 s behind the build for the flows), and each still waiting only for what the host's answer does not already say (4.3 s a still down to 2.9: no wait for a blank screen, 0.25 s to settle instead of 0.9, the host looked for once per pass).
- Only pictures in view get an exact still. In the every-screen save below, 12 were taken in 36 s and 48 wait until someone looks at them.
- The merge made each source check a raw-byte walk of the project: 52 to 71 ms a snapshot on the clone (154 files). The save to own previews moved by 0 to 0.2 s.

| Every screen (`fontDesign` in the shared preview environment, 30 states, iPhone SE 3 chosen) | Seconds |
| --- | --- |
| Own size on the canvas, as previews | 18.2 to 18.9 |
| All 120 previews (own and SE 3) | 32.4 |
| The 12 exact stills in view | 69 from the save (the pass 36 s); the other 48 wait until looked at |
| Before: 300 previews, 60 exact stills | 75; 358 |

- A save that changes nothing a picture shows logs nothing for the other sizes: a picture equal to the one already shown is not logged again.
- **About 16 s** to the first previews only on a simulator made minutes before, still busy with its first boot, or while other work loads the Mac. Warming the host after it starts made no difference, so it is not done.
- An exact still costs about 5 s on screen, tall or not (open, settle, one picture, compare). With stitching a tall one took 14 to 25 s, and two of eight came out 300 points short; the save to all 12 exact stills went from 175 to 179 s down to 115 to 118 s.
- Matched screens were 0.00% apart from their previews (a pixel counts as different when a channel is more than 24 apart; more than 0.2% different is a mismatch).
- **Still marked "Preview" after the pass:** with live content left out of the comparison, none of the 12 on the last eight IncidentDetail passes, and 1 of 12 once before that (ambulanceOnly, 0.5%). IncidentDetail live in light, 30.8% apart every run before, now matches: its Look Around view is live content. NearbySheet (a map, 4 of 60 before at 0.6 to 2.3%) with its five states in view: 5 exact stills in 16.9 s, none marked, at most 0.00% apart.

### The log per save

What one save writes to the canvas log (`canvas.sqlite`), measured on the clone with the hold merged:

| Save | Entries | Bytes | Of which previews |
| --- | --- | --- | --- |
| One screen (IncidentDetail: 6 states, 12 own pictures, 48 other sizes, 12 exact) | 75 | 259 KB | 60 entries, 210 KB |
| Every screen (`fontDesign` in the shared preview environment: 30 states) | 343 | 685 KB | 300 entries, 639 KB |
| Every screen, on today's build (`AppClock`, 30 states and 5 flows) | 92 | 233 KB | none |
| One screen, before sizes on demand | 35 | 36.3 to 36.6 KB | 15 entries, 25.3 KB |
| One screen, now (own size only, 12 exact in view, 6 flow stills) | 33 | 19.2 to 19.5 KB | 12 entries |
| Every screen, now (60 own, 120 SE 3 in 4 entries, 12 exact in view) | 79 | 69.9 KB | |

Now a still's regions and change boxes are kept beside the log as one small file named by the hash of its bytes (`images/<hash>.json`, the same place as the pictures); the entry carries the hash (`details`). This Mac fills frames back in as it reads them. The room keeps the file in R2 and checks it against its name; the canvas fetches it once per hash, only when it has a frame that names it. The other sizes go in up to sixteen at a time as one `frames.captured` entry, with what they share said once. A frame is now about 600 bytes alone and about 390 in a group.

The one-screen save is now under the 30 KB target: the other sizes are drawn only when chosen, which also takes about 11 s of drawing off every save (12 previews in 6.5 s instead of 60 in 17.5 s).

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
| Then change a different file in the same host (IncidentDetail after AppClock, or PreviewSheet after IncidentDetail) | not tried | the host stopped while redrawing, then a build; the same in a host started again for it (below) |

Adding a modifier or a subview changes the concrete type behind `some View`. The reloaded body then returned a type its callers were not built for: the engine said "reloaded" and never finished, or the host stopped. Hot-reload builds now set `SWIFT_ENABLE_OPAQUE_TYPE_ERASURE`, Xcode's own setting for previews, which compiles `some View` as `AnyView`.

- **Web lanes log every page again for each version,** an identical picture included (its file is stored once, by hash). A web lane counts a version done only when every page has a still for it, so skipping an unchanged page made it ask again without end. Native stills still skip a picture identical to the current one.

### What still goes to a build

- A stored property added, removed or retyped (the host would crash).
- A new file, a file that is not Swift, a file with no kept compile command.
- A reload the engine itself doubts ("needs a rebuild"), or one that does not finish in 60 s; the log now says the last thing the engine said.
- Anything while a gate waits: the first build's yes, or the hold.

### What building it found

- **On Xcode 27 the Device Hub cuts a simulator's own touch and keyboard input on every boot.** Taps and swipes reach nothing, in any app, with or without hot reload, so tall screens were not stitched and flow taps failed, on today's path too. It is the OS, not a Mac permission. Before anything runs on a simulator, Avec now checks the flag the Device Hub sets (0.1 s) and, when it is set, clears it and restarts the input services (2 s, once per boot), then attaches serve-sim again. A whole preview is still never replaced by a one-screen exact still, in case a stitch fails.
- **A scrolling screen is drawn whole off screen where its scroll view grows with the window.** In zwaailicht, 10 of 30 states draw whole: NearbySheet list and withAlert, IncidentDetail live, ambulanceOnly, large and cleared, Menu default and policeHidden, Neighbourhood figures, VehicleTiles all. The other 20 fit on one screen.
- **A size preview has no status bar.** The exact still brings it.
- **A host behind another app reads nothing.** iOS suspends it once the app is in front for the flows or the live view. With the exact pass moved before the flows, the next reload waited 60 s for an answer and went to a build, and a size picked then drew nothing for 23 s. The host is now marked behind when the app comes forward and brought to the front before a reload, an open or a draw (a `launch` of a running app, about 0.3 s), and once more when an open gets no answer in 2 s. Measured live: a size picked after a turn that ran a flow drew its 14 previews in 4.0 s.
- **A system prompt over the app never ends up in a still.** Every picture on a simulator reads the accessibility tree before and after it is taken. A prompt is found by its structure, in any language: the tree's root has no name (an app's root carries the app's name; with a system prompt up it is blank, measured), none of the app's own elements are there, and there are two to four buttons. It is answered by where its buttons are, as iOS lays them out: side by side, yes is on the right; two stacked, yes is the lower one; three or more stacked (location), yes is the second from the bottom and no the bottom one. Then the picture is taken again, up to three prompts; past that no picture is kept and the log says so. The answer is yes unless the screen map says no: `launch.deny` lists permissions to refuse. What `simctl privacy` can set (location, photos, contacts, calendar, camera, microphone and the like) is revoked before launch, so iOS asks nothing; notifications are refused by the side-by-side prompt and tracking by the two stacked one, which `simctl` cannot set. Measured on the clone: a reinstall showed the location prompt, it was found by the blank root and answered "Allow While Using App", and the picture was of the app. A prompt stays up over any app, the preview host too. **Not covered:** alerts the app draws itself (they are part of its screens, and they have the app's name at the root), and a stacked prompt of another permission while a different stacked one is denied (the answer is by shape, not by which permission).
- **A reload is one library of every file changed since the build.** The engine compiles each file of the request and links them into one library (patched `InjectionLite.avecReload(sources:)`), so a file that does not compile loads nothing and the host keeps its code; nothing is half loaded any more. A file changed and changed back is loaded again, since its last library still holds the edit. Seconds per reload, on the clone: 1 file 1.6 to 2.5 s, 2 files 1.5 to 3.7 s; see the 20-edit session below.
- **The host still crashes on some reloads, one library or not.** Same place every time: SwiftUI copying a view's value to update its body (`ViewBodyAccessor.updateBody`, a bad pointer: 0x3fe0000000000008, the bits of 0.5 plus 8, or a null one). One library per reload was meant to leave one copy of each file's code; it does not stop it. Measured on a fresh host with IncidentDetail's live state open and one library per reload:

  | Loaded | Crashed |
  |---|---|
  | IncidentDetail | 1 of 12 |
  | IncidentDetail + AppClock | 1 of 10 |
  | IncidentDetail, then IncidentDetail + AppClock | 1 of 5 |
  | AppClock + PreviewSheet | 0 of 6 |
  | IncidentDetail + NearbySheet | 6 of 6 |

  NearbySheet alone also crashed once right after a build. So it is not the number of libraries (a fresh host with one library crashes) and not one pair; IncidentDetail and NearbySheet (the screen with the map) together always do. The edits only change a string or a number. The cause is not found.
- **After a crash the host does not start again until its simulator does** (6 of 6, and still not after a minute). dyld runs without the simulator's shared cache for that app only (`Library not loaded: /usr/lib/libSystem.B.dylib … no dyld cache`); Settings and the app itself start fine. A build does not help: its launch fails the same way. Shutting the simulator down and booting it took 2 to 5 s, and then the host started. Avec restarts by itself only a simulator it made (the Duo's). A project's own simulator is never restarted silently: its owner's canvas shows "The simulator stopped after a hot reload." with **Restart it**, which only the owner can press; changes go to builds meanwhile.
- **A reload that stops the host takes the project off hot reload until Avec starts again.** Said once in the log, and with the line above on the owner's canvas. A restart from the build with the change as one library was tried: it launched twice and crashed again twice, so it is gone.
- **A 20-edit session across seven files** (IncidentDetail, AppClock, NearbySheet, TimeMachine, ExtraViews, Pins, PreviewSheet), each turn one edit, through the daemon on the clone. Seconds per reload by the files in its library: 1 file 1.8 to 2.1 s, 2 files 2.5 to 3.1 s, 3 files 3.0 to 4.3 s, 4 files 3.6 to 4.0 s, 5 files 3.6 to 4.5 s, 6 files 4.5 s. 3 of 17 reloads crashed the host: IncidentDetail + PreviewSheet + AppClock once, and both libraries that held NearbySheet. The restart launched both times it was tried and crashed again both times; a build followed. Three turns were lost to builds stopped by the next edit. The crash sequence asked for (IncidentDetail, then another file, three different files, the same file twice, back to the first) reloaded the first two and crashed on the third. **The caps:** past 6 files changed since the build, or after a reload over 5 s, the next change is a build and becomes the new start (`RELOAD_MAX_FILES`, `RELOAD_MAX_MS`). Six files took at most 4.5 s and seconds grow slowly; the crashes, not the seconds, are what a smaller library would help, and they do not follow the count.
- **A map is capped at 1,500 pictures per change** (states with a preview × sizes × appearances).
- **Network images get no second pass yet.**
- **What is in view, and the chosen size, come from every viewer.** The canvas says which pictures it has in view, and again every four minutes; on a shared canvas the room passes that on to the Mac as a hint (`inViewHint`). Comment level is enough to send it. It is bounded (at most 500 keys of 600 characters), at most one every half second per connection, only after hello, only for a project with a running host, and it can only say which sizes and screens to draw first: the Mac ignores what is not in the map, and drawing still needs the project's gates. A page's hint counts for ten minutes after its last word.
- **Live content is not compared.** The host says where a map, Look Around, a web view or video is, both in the preview it draws and on screen. The exact pass leaves those parts out of the comparison and takes them from the screen, since a map or a picture from the network never matches pixel for pixel.

### Deploying

**Order: the Worker and the page first, then the Macs.** No Mac with this branch shares a canvas before its Worker and page are deployed.

- A size is part of a picture's subject (`@size` in `subjectKey`). A Worker or page from before this treats every size as the same picture, and the canvas would show a random size of a screen.
- A viewer's hints need a Worker that passes on `inView` as `inViewHint`. An older Worker drops it (it ignores a message it cannot read), and then a size a friend picks is drawn only when the owner picks it too.
- The smaller log: an older Worker refuses `frames.captured` (the sizes of a state in one entry; the Mac logs the refusal and goes on, and those sizes are missing on the shared canvas) and has no `/details/<hash>`. Against a Worker that answers 404 there, the Mac sends stills without their details for ten minutes at a time instead of retrying each one, so the queue does not stall; those stills show without regions or change boxes. An older page ignores `frames.captured` and shows new frames without regions. Old entries in the log read as before.
- What older Macs do with the new ops, checked against b19f741 and v0.4.1: a room entry they do not know (`frames.captured`) is copied down and skipped by their reducer, a server message they cannot read (`inViewHint`) is dropped, and a page message (`inView`) to an older daemon is dropped. Extra fields on a frame (`subject.size`, `sizePreview`, `details`) pass an older Worker's shape check, which only checks the fields it knows.

### Checked in the review before merging

- **Every place that runs a project's code asks the gate as it starts:** the build, the host's launch, each reload (asked again just before the code goes in), a restart from the build, and the Duo's launch and reloads. A draw, an open and an exact still only ask a host that is already running; bringing the host forward never starts it (it did: `simctl launch` of a stopped host started it without the gate or the library), and an open with no host throws instead of opening a link.
- **No git on a project outside `git.ts`:** the hot paths read trees through `diffTrees` and `avecGit`. The one other git call clones InjectionLite into Avec's own folder, with no system or global config.
- **Someone else's hint** is admitted by the room at comment level, at most 500 keys of 600 characters, one per half second per connection; on the Mac it is cut to states of screens in the map at sizes the map draws, at most 32 sizes are remembered, and it can only draw in a host the gates already let run, never build.
- **Tests never reach the owner's own Avec:** every test runs through `npm test`, which loads `scripts/test-guard.mjs`; this branch adds no e2e scripts. Nothing here talks to port 4747 or the LaunchAgent; the one `launchctl` call is inside a simulator (`simctl spawn … launchctl kickstart` of its input services).
- **Simulators:** Avec drives only the simulator a project names and the Duo simulator it makes for itself; it boots neither one it did not make nor any other.
- **Ids from a viewer, the room or the log** are read with `own()`, and the new timers (drawing what was asked for, the Duo going idle) run inside `guarded()`.
- **Nothing crosses projects:** what is in view, the chosen sizes, the last redraw, live content and each host's folder are kept per project, and a room's hint for a project this Mac does not share there is dropped.

### Measured with hot reload off (the shipped default, 7 December)

On 792b362 merged with main, through a throwaway daemon (own HOME, AVEC_HOME and port) on the clone, on a simulator made for it:

| What | Seen |
| --- | --- |
| First build and capture, no library | 98 stills in about 12.5 min; no `hot-reload` folder, nothing injected |
| A turn (one edit to NearbySheet), build and capture | 16 exact stills, 167 to 170 s from the save; with all five flows walked again, about 11 min to the end of the capture |
| A size picked by the owner, drawn by the host without the library | iPhone Air for every screen: 50 previews in 18.4 s; iPhone SE 3, picked while the capture still ran, 50 previews in 13.5 s once it ended |
| What the owner has in view changed | Nothing to redo: with no library every still of a build is already exact ("no preview changed") |
| The host ended by hand, then a turn | A build as usual, 16 exact stills in 167 s; no "simulator stopped" notice and no line about a reload (0 in the log), since nothing was reloaded |

- One false failure on the way: the host never read its request folder when `AVEC_HOME` was given in another letter case than the folder on disk (`…/home` for a folder made as `…/HOME`). macOS opens either; the simulator's app does not. My test setup, not a real install; Avec could pass the folder through `realpath` to be safe.
- The flow "siren-check" failed at step 4 in both turns ("Nothing on screen matches Siren.matchRow"); the stills were unaffected. Not looked into.

### The reload crash: what is known (7 December, time-boxed, unsolved)

- **It reproduces on demand.** Reloading NearbySheet.swift alone into a freshly launched host with IncidentDetail's live state open crashed it 3 of 3 times (twice before the change below and once after it). That is the case to work from.
- **Three signatures, all inside SwiftUI's graph update, none in the project's own frames** (from the simulator's crash reports, which macOS symbolicates for system frames; it stopped writing them for this app after about twenty in a day):
  - `ViewBodyAccessor.updateBody` → `__swift_assignWithCopy_strong` → `swift_retain` at 0x8 (IncidentDetail reloads);
  - `ResolvedButtonStyleBody.StyleBodyAccessor.updateBody` → `BodyAccessor.setBody` → `AGGraphSetOutputValue` → `swift_getTypeName` on type metadata at 0x3fe0000000000000, the bits of the number 0.5 (NearbySheet reloads, 2 of 2 reports);
  - under lldb, `traceRuleBody` → `AGGraphGetCurrentAttribute` reading freed memory, with the stack too damaged to show more.

  A number read where type metadata should be, and a retain of a value that is not there, both mean a value is read with another type's layout.
- **Not the opaque-type setting.** The recompile keeps `-enable-experimental-feature OpaqueTypeErasure` (checked in the kept compile command; InjectionLite's command cleanup at 6deabed strips only output and index options), so the reloaded file erases `some View` exactly as the build did.
- **Not NearbySheet's button style alone.** `FlatControl: ButtonStyle` lived in NearbySheet.swift. Moved to SheetHeader.swift and the host rebuilt, a NearbySheet reload still crashed (1 of 1).
- **Not a missing redraw.** The host already rebuilds the preview under a new identity on every reload (`.id(AvecReload(…))` over `AnyView`), which is what InjectionNext asks of SwiftUI apps (`enableInjection`), and the crash happens anyway.
- **What the crashing files share is not obvious.** IncidentDetail has a MapKit `Map` and `LookAroundPreview`; NearbySheet has no map view. Neither declares `@Observable` types or statics. TimeMachine, ExtraViews and Pins have `@State` and `@Environment` too and reloaded cleanly every time. AppClock (statics, no views) and PreviewSheet (no environment) never crashed.
- **The likeliest cause, not proven:** each reload links a new copy of every type declared in the reloaded file (its metadata and witness tables), while views still alive in the graph (the sheet, the map's representable, the button style) keep the first copy. SwiftUI then meets two "same" types with different identities. Next steps: build InjectionNext's own sample with a view that holds a `UIViewRepresentable` and a custom `ButtonStyle`, to see if it crashes the same way; then reload a NearbySheet with its views moved out one at a time, to find the declaration that does it.

### The reload crash, second session (7 December, time-boxed, stopped reproducing)

A direct harness on my own simulator: a fresh host each time, one preview open, one reload request, the host rebuilt with the hot settings between steps (4 to 12 s).

- **It does not depend on what is on screen.** NearbySheet's reload crashed with ExtraViews' "Siren check" on screen as well as its own "Nearby list" (2 of 2 each); ExtraViews reloaded cleanly with either on screen (2 of 2).
- **A bisection of NearbySheet.swift pointed at nothing.** With `Route` moved out, then the menu views, NearbySheet still crashed (2 of 2 each). With `IncidentRow` and `UrgencyBadge` moved out it reloaded cleanly, but moved back in, private as before, it still reloaded cleanly (3 of 3). Nothing in the file's declarations explains it.
- **After that it never crashed again**, in any form: the original NearbySheet.swift and SheetHeader.swift restored (2 of 2), a real edit to NearbySheet (2 of 2), IncidentDetail edited with "Incident, live" on screen (2 of 2), the first reload after a fresh simulator boot (2 of 2), and six edit-and-reload turns over IncidentDetail, NearbySheet and ExtraViews on one host, with the engine's cache on and off (6 of 6 each). Six crashes before, none in about 30 reloads after.
- **What changed between the two:** the step where the host did not compile (a private type used from another file) made the engine fail one NearbySheet compile. On a failed compile InjectionLite drops that file's entry from its long-term cache of compile commands and fetches a fresh one from the build log. That cache is one file, `/tmp/InjectionLite_<app>_<sdk>_builds.plist`, read before the build log, kept across hosts, builds and Avec homes, and dropped per file only when a compile fails. So a reload may compile with a command from an older build. Its own guard is narrow: a command whose `-filelist` is gone is replaced (a planted command pointing at the other derived folder was replaced at once), but one whose files still exist is used as it is. IncidentDetail's cached command today lacks `OpaqueTypeErasure` (from before that setting) and still reloads cleanly, so a missing flag alone does not crash it. The old NearbySheet entry is gone, so it cannot be checked: **the cache is a lead, not a cause.**
- **Change made:** a host with reloads now runs with `NO_CACHING=1`, so every reload compiles with the command the current build left in the kept log, and nothing in /tmp is shared between Avec homes or projects of the same name. Hot reload stays off by default: this is not a known fix.
- **Next, when hot reload is tried again:** the 20-edit session over seven files that crashed 3 of 17 reloads, on a host started with the cache off. If it no longer crashes, the cache was it; if it does, the crash reports again, since this session saw none.

### The reload crash, third session (7 December): 0 crashes in 67 reloads

On what ships (main with the guard merged, `NO_CACHING=1`), through a throwaway daemon with hot reload on for the lane, each turn a prompt, one edit, a stop:

| Session | Project, files | Reloads | Crashes | Builds (caps, restarts) |
| --- | --- | --- | --- | --- |
| 1 | zwaailicht clone: IncidentDetail, NearbySheet, AppClock, PreviewSheet, TimeMachine, ExtraViews, Pins | 16 | 0 | 4 |
| 2 | the same 20 edits again | 16 | 0 | 4 |
| 3 and 4 | Kassa, a second app written for this (a custom `ButtonStyle`, a wrapped `UITextView`, sheets, an `@Observable` model, `Canvas`, `Form`): 7 files | 17 and 18 | 0 | 3 and 2 |

- **67 reloads, 0 crashes**, 32 on zwaailicht and 35 on Kassa. The same zwaailicht session crashed 3 of 17 before. Reloads took 1.1 to 7.8 s, median 2.2 s.
- **What changed is not pinned down.** The second session's lead was InjectionLite's long-term command cache. A test against it: NearbySheet's command from another build, one where `Incident` had one more stored property, put in the cache, and NearbySheet reloaded with the cache on. The engine tried it, dropped it within 70 ms and compiled again from the build log: no crash in 4 reloads, the same as with the cache off (2). So a stale command in the cache does not get through on its own; what made the crash stop is still unknown.
- **Found on the way, not fixed:** a flow step whose accessibility tree comes back with a 0 × 0 screen right after the app launches ("search-address", step 0, here) makes the whole capture fail ("no valid screen size"). After a build, that means the host is never launched with the library, and the next change builds again. It cost 3 turns in session 1. `Simulator.capture` could fall back to the last good size it already keeps (`this.screen`).
- **Fixed on the way:** a project in a temporary folder (/private/tmp, /private/var) never reloaded, because Xcode logs those paths as /tmp and /var. Compile commands are now looked for under both (112e6a4).

### Measured and estimated

Measured, on the clone through a throwaway daemon (iPhone 18 Pro simulator, iOS 27.0, Xcode 27):

- Seconds per reload by files in the library, 1.8 s for one to 4.5 s for six; 3 of 17 reloads in a 20-edit session crashed the host; the crash rates per pair in the table above.
- After a crash, the host does not start again until its simulator restarts (every time it was tried); a restart from the build launched twice and crashed again twice.
- A size picked after a turn that ran a flow: 14 previews in 4.0 s. NearbySheet with its map: 5 exact stills in 16.9 s, at most 0.00% apart.
- The other numbers under Measured above.

Estimated or chosen, not measured:

- The caps (6 files, 5 s): chosen from the session; a project with heavier files may need others.
- Whether the crash depends on zwaailicht's views; no other project was tried.
- The deploy order and what older Macs and Workers do: read from their code, not run against a deployed Worker.
- The cost of the smaller log and the details files at scale (about 390 bytes a frame in a group is measured; a canvas's whole day is not).

### Nobody has seen yet

- The canvas in a browser: the size control, the "Preview" mark, a preview being replaced by its exact still without a flash, comments on a preview staying pinned.
- The Duo on the canvas, and a Duo reload after a turn.
- Any of this on Jip's own Mac or daemon.

## Web lanes: hot reload (design, 7 December)

**What a web lane has today.** The canvas shows a web lane's pages live, through Avec's proxy in front of the project's own dev server, so its HMR already updates what the owner sees. The stills are what a version keeps: history, the room, comments pinned to a page, the overview. After a turn every mapped page is taken again, up to four per batch, each one cold: a new browser context, the page loaded, its steps clicked through, fonts, the page's own requests, a scroll to the bottom and back, then the picture.

**What hot reload adds.** The pages someone has in view stay open in the snapshot browser between versions, already past their steps. The dev server's HMR reaches them as it reaches the live page. When a version is made, each warm page is shot as soon as the update has landed and the page is quiet again: no load, no steps, no fonts. Pages not in view are taken cold as today, in the background.

- **When the update has landed:** the files that changed since the page's last still, those it could show (on Vite, the modules it loaded; elsewhere every changed file but the map and notes), need an HMR line in the page's console (`[vite] hot updated`, `[Fast Refresh] done`) that came after the newest of them was saved, then 250 ms with no more lines (Vite logs one per module). The line must also come after the page's last still, so a copy that kept older save times cannot pass an old line. No such line within 3 s, a file gone, a diff that failed, or on Vite a stylesheet, HTML or config file it never loaded by that path (an `@import`, `index.html`, the Tailwind config): the page is taken cold, so a still never carries a version it does not show. A page that loaded again or moved while it was shot is retaken cold. Nothing it could show changed: no wait. Then the quiet wait the cold path already uses (`web-quiet.ts`).
- **When a warm page cannot be trusted, it is taken cold:** it reloaded itself (a full reload loses its steps), it shows the dev server's error overlay, its URL moved, the map changed its recipe, or the preview restarted on a new origin. The version check stays as it is: a still is kept only if the tree on disk is still the version's (`assertCaptureTree`).
- **Limits:** at most 12 warm pages per lane and 24 across lanes, the least recently used closed first. A warm page has the cold page's deadline (and 5 s to say whether it can be trusted): one whose script hangs is closed and taken cold, so it never holds up the shared capture queue, and that subject is not kept open again for 5 minutes. A lane's pages close when its preview stops or its server exits on its own, when it retires, when its hot reload is turned off or it is guarded, and when nobody has had it in view for 3 minutes (the canvas says what is in view again each minute). One browser for every lane's warm pages.
- **Same setting as native:** a web lane uses it when the project's hot reload is on (`hotReload` in settings, else `HOT_RELOAD_DEFAULT`). Off, nothing changes.

**Measured first** (scratch Vite + React app, four pages: two routes in light and dark, an edit to the title, three rounds): cold, 3.6 to 3.8 s for the four stills; warm, 1.8 to 1.9 s from the save, every title right, every page took the update without a reload. On a heavier app the gap should be wider, since load, fonts and data are what the warm path skips; not measured yet.

**Built** (4318c89, `capture/web-warm.ts`): behind the project's hot reload setting, on by default since the flip above. Never while the project is guarded: asked just before each page is kept and again when the capture ends, and a page kept open is closed when the project becomes guarded or its preview stops. The pages the owner's page says are in view (the `interest` list, up to 12) are kept open; any other page is taken cold as before. Tests: a page kept open takes the update without loading again and its still shows it; a page that reloaded itself or shows the error overlay is taken cold; at most 12 pages per project, oldest closed first; the wait for the HMR line ends on the line or after the time given.

**Measured through the daemon** (the same app behind Avec's proxy, the four pages in view, a turn per edit of the title, four turns each way):

| From the save to all four stills of the version | Seconds |
| --- | --- |
| Hot reload off (cold pages) | 4.8 to 4.9 |
| Hot reload on (warm pages) | 2.5 to 6.0: 2.5 and 3.1 twice, 4.8 and 6.0 once each |

- Every version's four stills differ from the version before (new picture, a change above 0), so no warm page was shot before its update.
- **The two slow turns, looked into:** not the 3 s wait as such. Five more warm turns with the wait timed: the HMR line came every time (0 ms waited), 2.4 to 2.8 s from the save to all four stills. The slow first turn had no warm pages: the first capture runs when the preview starts, before the owner's page has said what it has in view, so it was taken cold. The 6.0 s turn did not come back; its cause is not known. The review found the old wait could also end on a late line from the version before, so a still could carry a version it did not show; the wait now counts only lines after the save, settles, and takes the page cold when none comes (above). That bug would make a still wrong, not slow, so it does not explain the slow turns. The first still arrives 1.1 to 1.4 s after the save either way: making the version and the queue, not the page.
- On this small app the gain is about 2 s a turn for four pages. A heavier app (fonts, data, a long load) should gain more; not measured.

## Rounds from a copy (8 December)

**What was wrong (measured).** A capture round compiled from the live folder and checked it against its version before and after every build and reload. A chat that starts its next turn within seconds saves again before even a 2 s reload is done, so the round ended with "Source changed" and nothing at all. On the testbed, eight quick turns (two saves each, 5 s a turn, 2 s apart): versions 1 to 7 each ended about 4 s in with no stills; only version 8 had any, and its round was still running 6.7 minutes after the last turn. The planner's first reading (skipped versions lose their screens) was not it: each round already compares every still with the tree it was drawn from, so a screen only a skipped version touched is retaken anyway (test in `coverage.test.ts`).

**Built** (`round-copy.ts`). A round compiles from Avec's own copy of its version's tree, in `rounds/<lane id>` in Avec's data folder (private to the user, like the guarded copy). It is made only once that version may run now (the gate), and is checked against the copy, which only Avec writes, so edits in the live folder never end a round. It finishes under its own version; the next round goes to the newest version, with the changed files of any version it skips carried forward (`carried`). At most one round behind.

**Measured after** (the same eight turns, the same testbed, hot reload on): version 1's round was not ended by the saves that followed. It reloaded 2 files in 3.2 s, drew its previews in 19 s and walked the 5 flows, and was done 3.5 minutes after the last turn with 90 stills. The next round went straight to version 8 (2 to 7 skipped, by design): 4 files reloaded in 4.4 s, previews 20 s later (about 3.8 minutes after the last turn), done at 7.9 minutes with 64 stills. Versions with stills: 2 of 8 (before: 1, whose round had not finished 6.7 minutes after the last turn). Most of the wait is version 1's flows (about 4 minutes), which the newest version's previews queue behind.

**Measured again** (same eight turns, after the review fixes and the flow skip). Testbed: versions 1, 4, 6 and 8 got stills (4 of 8); 1 and 4 had their previews 22 s and 21 s after they were made, and walked no flows (a newer version waited). Version 6's reload took 5.07 s, just over the 5 s rule that rebuilds the preview host instead (`RELOAD_MAX_MS`), and the round after a rebuild takes its stills one launch at a time: about 7.7 minutes. Version 8 waited behind it: previews 7.9 minutes after the last turn, done at 12.2 (flows). Second project (the testbed with a build step that writes an ignored generated Swift file): versions 1, 3, 7 and 8 got stills; version 8's previews 38 s after the last turn, done 4.6 minutes after it (flows). Its build wrote the generated file in the copy; the live file kept its content and time. Variance between runs comes from that 5 s rule; the copy is not involved in it.

**Measured on the final code** (after the second review; each series twice, 8 December). Testbed: 4 of 8 versions with stills both times; the newest version's previews 30 s and 33 s after the last turn, its round done 4.6 minutes after it (flows). Second project: 4 of 8 both times; previews 38 s and 39 s after the last turn, done 4.5 minutes after it. Every reload took 2.96 to 4.40 s, so no rebuild came up. Before rounds from a copy: 1 of 8, and the newest round still running 6.7 minutes after the last turn.

- **One copy per project, updated in place.** git brings it from one version's tree to the next (`read-tree --reset -u` with an index of its own): only files that differ are written, the rest keep their times, so builds in it stay incremental. A lock file left by a git that was killed is removed first (only Avec's git uses that index). The round's check compares every tracked file of the copy with the tree, so a build step that rewrote one ends the round; the next round writes it back from the tree.
- **Its own build folder** (`derived/<id>-round`): `avec build` builds the live folder and rounds build the copy, so with one shared folder every build would see the other's paths and start over. Hot reload compiles the copy's files with the commands its own build logged.
- **Files the project ignores** are copied from the live folder at every round, also when the tree is the same (a new `.env` is seen), so a build step that generates one (SwiftGen, a secrets generator) writes the copy's, never the live project's. Copied off the event loop, as APFS clones (no bytes until one side changes), and at most 20,000 entries or 512 MB a round, smallest files first: a cap only ever leaves out the bulk (an old archive), never a config. What is left out is named on the round once each time it changes, and again with a build that fails; a file Avec cannot read is left out and named the same way. Only a copy that cannot be written (a full disk) fails the round. Such a note sits beside the stills; it does not make the round a failure. Measured with a 1 GB ignored folder: 0.66 s the first round, 40 ms after (it stops at the cap); 400 MB plus 15,000 small files: 2.9 s, then 0.39 s; the event loop never waited more than 2 ms.
- **Left out of the copy:** `.git` at any depth, folders that hold their own `.git` (a nested repository or worktree, whose `.git` leads to the live one), other projects' folders, caches and outputs (`isOutput`, plus `.venv`, `target`, `.gradle`, `.dart_tool`, `SourcePackages` and the like), FIFOs, sockets, and links that leave the project. A link into the project is made relative, so it leads to the copy's own entry. Nothing ignored replaces what the version tracks, also where the names differ only in case.
- **Dependency folders** (`node_modules`, `Pods`, `Carthage`, `vendor`, `bower_components`, `.bundle`, `*.xcframework`, at any depth) are real folders in the copy whose entries link to the live folder's: large, and a build reads them. Being real folders, a path such as `Pods/../LocalPod` (a development pod) leads into the copy, not the live project (tested on the path; not tried with a real CocoaPods project).
- **A build's leftovers** in the copy (a file it added that the version does not track) are removed when the copy moves to the next version, so a folder Xcode compiles whole never takes one into a later version.
- **Folders in the copy are its own**: made 0700 whatever the live folder's mode, and removed (a read-only one made writable first) under the project's lock, so a copy being made is never removed under it.
- **An overtaken round** is shown as skipped for the newer version, not as a failure.
- **When a newer version waits** and may run (one held for the owner's yes does not count), the running round finishes the stills it is taking and files them under its version, but walks no flow; a flow it was walking is not filed at all, so a flow's row never mixes two versions. It also builds nothing: no rebuild for slow reloads, and if its reload would need a build it ends, and the newest version's round builds. A version whose flows were skipped shows the nearest earlier flow stills, as skipped versions do.
- **Slow reloads** make the next change a build only after two in a row over 5 s (`RELOAD_SLOW_RUNS`). Measured reloads of two to four files took 2.96 to 4.4 s, once 5.07 s; that single one used to cost a 7.7 minute round.
- **The Duo and reloads** use the copy only when it holds the tree asked for; otherwise the live folder, checked as before.
- **Disk:** the project's tracked and ignored source once (dependency folders linked), plus a second build folder. Both removed when the project retires (checked every 5 minutes).
- **Guarded projects** are unchanged: they build from the approved copy, with hot reload off. A guard that starts mid-round ends that round (its build is stopped; a reload that waited for the copy becomes a build).
- **The agent's own build** (`avec build`) still builds the live folder: it asks whether the chat's edits compile.
- **Web lanes** are unchanged: a web round reads the dev server, which serves the live folder, so an older version's pages can no longer be shot once the folder moved. Serving a round from the copy would need a second dev server per project; not done. An older web round still stops for a newer version.
- **Stills in the middle of a turn:** not built. They would need a still filed under something other than a version (a version is made when a turn ends), which is a change to what a version is, not a small one.

## Background and invisible (0.6.0, 9 December)

Avec's own work no longer competes with the person or with each other's chats: rounds build and shoot in a simulator of
Avec's own, at background priority, giving way only to an explicit build of the person's.

**Benchmark, measured** (`packages/daemon/e2e/bench-writers.ts`, one pair, back to back on one quiet Mac: no other test
run seen, 1-minute load 3.4 and 4.1 at the start of each run). The testbed copy, 2 writers × 3 edits each, the person's
own build in a loop beside them. Baseline: 0.5.4 plus only the timing code the benchmark reads (dd4c049). After: v0.6.0.

| | 0.5.4 | 0.6.0 |
|---|---|---|
| Agent build calls (build_app) | 9, three of them "changed while it waited, build again" | 6, none retried |
| build_app median / longest | 39.8 s / 328 s | 9.9 s / 84.5 s |
| Time agents spent in build_app | 1,140 s | 198 s |
| Writers done (all turns) | 1,059 s | 113 s |
| The person's build, idle → beside Avec (median) | 3.2 s → 4.2 s (×1.30) | 3.4 s → 3.7 s (×1.09) |
| Avec's CPU, total / per version | 312 s / 52 s | 140 s / 23 s |
| Avec done after the last edit | 341 s | 136 s |
| Last edit to the newest version's previews | 6.3 s | 112 s |

- The agents' waits are what changed most: in 0.5.4 a build_app waited for the simulator a round held (38 s median
  `device-wait`) and was told to build again when the project moved meanwhile; in 0.6.0 rounds have their own simulator
  (4 s median wait).
- The person's build is slowed 9% instead of 30%.
- **Worse:** the newest previews came later (112 s against 6.3 s). Rounds run lowered, so one takes longer (previews
  step 294 s in all against 17 s), and waited 9.9 s for the person's builds in all. 0.5.4's 6.3 s is partly luck of the
  timing: its writers' last build_app calls took over 300 s each, so the last round had run by the time the last edit
  landed. Not yet measured: the same pair with the person's build loop off.
- One pair, small numbers: an estimate of the direction, not of exact sizes. The earlier 3 × 4 attempt was dropped:
  another session's full test runs ran beside it (load 28 to 37).

**Giving way** (`yielding.ts`, measured constants). A round waits only for an explicit build of the person's
(`xcodebuild`, `swift-build`), or for Xcode's build service compiling for 5 s on end (`SERVICE_MS`; indexing does not
count), at most 15 s a round (`maxYieldMs`), with a hard cap of 120 s across waits. On battery it waits 8 s of quiet
(`QUIET_ON_BATTERY_MS`). Xcode at a path with spaces is found.

**Tool calls name the chat's tree with the snapshot hint** (`snapshotAsync(root, true)`): on a 20,000-file tree 0.27 s a
call against 1.7 s (8 s cold), measured. What decides whether something may build still hashes every file.

**git runs at normal priority**, also for background work: lowered, a call took 41 ms against 7 ms (measured), and a
round makes many.

**Web stills** (0.6.0 and after). Chromium runs lowered for a round. A page that misses its own deadline that way is
taken once more with its browser lifted (lifted the moment the deadline passes, so its close and the second try are not
starved). Every page attempt has a watchdog: its deadline and 60 s (`BROWSER_STUCK_MS`), then the browser's process
group is killed; a close waits at most 10 s (`BROWSER_CLOSE_MS`). Before, a browser that died left helpers holding
Playwright's pipe open and a capture waited forever. Measured: 21 runs of the web retry tests, three at a time with
every core busy (load average 60 to 318), all passed and exited in 104 to 117 s.

### Previews soon again: the utility level (9 December, after 0.6.0)

**Cause, measured** (synthetic load on this Mac, M4 Max, 12 performance and 4 efficiency cores; 8 busy threads):
normal 2.4 s; the background level 0.6.0 used (`taskpolicy -b`) 60 to 68 s, 27 times slower (efficiency cores only,
slowly clocked; 2,000 small files written 2.6 s against 0.5); the utility level (`taskpolicy -c utility`) 4.4 s, and one
thread as fast as normal (12 threads 7.2 s). Beside 12 busy threads of the person's, theirs took ×1.6 to ×1.75 as long
with Avec at normal, ×1.13 at background, ×1.08 to ×1.2 at utility. Throughput and latency tiers and `nice` changed
nothing.

**Built.** What Avec starts itself in the background (builds, simulator calls, copies) runs at the utility level. It
can only be set when a program starts, so a background build someone comes to wait on stays at utility. The preview
host, which the simulator starts, runs at normal and is lowered to background only while the person builds (checked
every second, `followThePerson`); lifted when someone opens it. Rounds still wait while someone waits on Avec. Chromium
for web stills is unchanged (lowered after the fact, lifted on a missed deadline).

**Measured** (2 writers × 3 edits, one run each, quiet start: load 3.7 to 4.1, no other runs seen).

The person's build loops nonstop beside the writers (the worst case):

| | 0.5.4 | 0.6.0 | utility |
|---|---|---|---|
| Agent build calls: median / longest | 42.1 s / 342 s | 9.9 s / 84.5 s | 11.1 s / 49.2 s |
| Told to build again | 3 | 0 | 0 |
| The person's build beside Avec | ×1.31 | ×1.09 | ×1.16 |
| Last edit to the newest previews | 6.1 s | 112 s | 10.6 s |
| Avec done after the last edit | 348 s | 136 s | 36 s |
| Writers done | 1,118 s | 113 s | 77 s |
| Avec's CPU per version | 56.6 s | 23.4 s | 20.5 s |

The person does not build (someone prompting agents, the common case):

| | 0.5.4 | utility |
|---|---|---|
| Agent build calls: median / longest | 32.2 s / 232 s | 22.9 s / 36.1 s |
| Told to build again | 3 | 0 |
| Last edit to the newest previews | 4.2 s | 27.5 s |
| A round's reload and previews | 2.6 s + 19.7 s | 2.6 s + 19.6 s |
| Avec done after the last edit | 240 s | 53 s |
| Writers done | 784 s | 76 s |

- A round now draws as fast as 0.5.4's. The newest previews still come later when the person is idle: 5.5 s of the
  27.5 is the round waiting for the agents' own builds, and 0.5.4's 4.2 s is its slow agents (their last build calls
  took minutes, so the round ran before the last edit landed), not a faster round.
- The person's build: ×1.16 in the worst case, against ×1.09 at the background level. One run each: read the
  difference as an estimate.

## Open for Jip

1. **Status bar on size previews:** draw a fixed one on them, or crop it from every picture? On the Duo the status bar is a column on the right.
2. Is there an app that builds for iPad or Mac to test those groups with?

