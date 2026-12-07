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

Branch `jip/fast-capture-5f70de`, not pushed. Everything below was measured through a throwaway daemon on the throwaway zwaailicht clone, on an iPhone 18 Pro simulator, with one edit to `IncidentDetail.swift` that coverage traces to 6 states (12 pictures in light and dark).

### What happens after a save

1. The daemon checks the change: a stored property added, removed or retyped, a new file, or a file with no kept compile command goes to today's build. The disk must equal the version's tree before the reload and after it, or nothing is drawn.
2. The running preview host takes the change by hot reload. A reload is all or nothing: if one file of several does not compile, the host is stopped and started again on the code it was built with.
3. Every changed state is drawn off screen in the host, light and dark, with element regions read in the app: the project's own size always, and another iPhone size only when someone has it chosen now or chose it in the last 30 minutes (remembered per project). These are size previews; the canvas marks them "Preview".
4. Then the exact still of each changed state at the project's own size, only for pictures someone has in view: its preview with the status bar from one picture of the first screen on screen, kept only once the rest of that first screen matches the top of the preview. Where it does not, the preview stays, marked "Preview", and the log says why and by how much. Nothing is scrolled or stitched, so a tall screen costs what one that fits costs. Each replaces its preview as the same screen of the same version, without moving anything on the canvas. With nobody watching live, this pass runs straight after the previews, before the app is built for the flows. It stops when a newer change or a live view comes. A picture whose preview did not change keeps the exact still of the version before. A picture not in view stays a preview until someone looks at it; then its exact still is taken for the same version.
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
- **Still marked "Preview" after the pass:** with live content left out of the comparison, none of the 12 on the last eight IncidentDetail passes, and 1 of 12 once before that (ambulanceOnly, 0.5%). IncidentDetail live in light, 30.8% apart every run before, now matches: its Look Around view is live content. NearbySheet (a map, 4 of 60 before at 0.6 to 2.3%) was not in view in these runs, so it is not measured again.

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

### What still goes to a build

- A stored property added, removed or retyped (the host would crash).
- A new file, a file that is not Swift, a file with no kept compile command.
- A reload the engine itself doubts ("needs a rebuild"), or one that does not finish in 60 s; the log now says the last thing the engine said.
- Anything while a gate waits: the first build's yes, or the hold.

### What building it found

- **On Xcode 27 the Device Hub cuts a simulator's own touch and keyboard input on every boot.** Taps and swipes reach nothing, in any app, with or without hot reload, so tall screens were not stitched and flow taps failed, on today's path too. It is the OS, not a Mac permission. Before anything runs on a simulator, Avec now checks the flag the Device Hub sets (0.1 s) and, when it is set, clears it and restarts the input services (2 s, once per boot), then attaches serve-sim again. A whole preview is still never replaced by a one-screen exact still, in case a stitch fails.
- **A scrolling screen is drawn whole off screen where its scroll view grows with the window.** In zwaailicht, 10 of 30 states draw whole: NearbySheet list and withAlert, IncidentDetail live, ambulanceOnly, large and cleared, Menu default and policeHidden, Neighbourhood figures, VehicleTiles all. The other 20 fit on one screen.
- **A size preview has no status bar.** The exact still brings it.
- **A host behind another app reads nothing.** iOS suspends it once the app is in front for the flows or the live view. With the exact pass moved before the flows, the next reload waited 60 s for an answer and went to a build, and a size picked then drew nothing for 23 s. The host is now marked behind when the app comes forward and brought to the front before a reload, an open or a draw (a `launch` of a running app, about 0.3 s), and once more when an open gets no answer in 2 s.
- **A system prompt over the app never ends up in a still.** Every picture on a simulator reads the accessibility tree before and after it is taken. A prompt is found by its structure, in any language: the tree's root has no name (an app's root carries the app's name; with a system prompt up it is blank, measured), none of the app's own elements are there, and there are two to four buttons. It is answered by where its buttons are, as iOS lays them out: side by side, yes is on the right; two stacked, yes is the lower one; three or more stacked (location), yes is the second from the bottom and no the bottom one. Then the picture is taken again, up to three prompts; past that no picture is kept and the log says so. The answer is yes unless the screen map says no: `launch.deny` lists permissions to refuse. What `simctl privacy` can set (location, photos, contacts, calendar, camera, microphone and the like) is revoked before launch, so iOS asks nothing; notifications are refused by the side-by-side prompt and tracking by the two stacked one, which `simctl` cannot set. Measured on the clone: a reinstall showed the location prompt, it was found by the blank root and answered "Allow While Using App", and the picture was of the app. A prompt stays up over any app, the preview host too. **Not covered:** alerts the app draws itself (they are part of its screens, and they have the app's name at the root), and a stacked prompt of another permission while a different stacked one is denied (the answer is by shape, not by which permission).
- **A host stops once two reloaded files are in it and one of them is IncidentDetail, and starting it over does not help.** In seven crash reports the host stopped while redrawing, each time with a bad pointer in SwiftUI's body update (`ViewBodyAccessor.updateBody`, address 0x3fe0000000000008: the bits of the number 0.5 plus 8, read as a pointer), always with two of InjectionLite's libraries loaded (`eval1` and `eval2`). IncidentDetail then AppClock, IncidentDetail then PreviewSheet and AppClock then IncidentDetail all stopped; PreviewSheet then AppClock, and any one file reloaded again and again (about twenty runs), never did. Starting the host again from its build and reloading every changed file in one go was built and measured: the two hosts started that way (PreviewSheet after IncidentDetail, IncidentDetail after AppClock) crashed in the same place, 8 s after they started. So it was taken out: a second file reloads into the running host as before, and a host that stops is noticed within 2 s and built again (about 3 minutes to exact stills).
  - What it is not: the edits only changed a string or a number, so no type changed size (InjectionLite checks that and said nothing), and `some View` is erased, so the body's type did not change. Static properties are not it either (AppClock's reloads fine). InjectionLite's key-path hook is off for this app (only on with The Composable Architecture) and its generics hook only touches generic classes; the reloads replaced no classes.
  - The likely cause, not proven: each library brings its own copy of its file's type metadata and protocol conformances, and InjectionLite only swaps functions, getters and setters, not metadata accessors or witness tables. With two libraries, SwiftUI can hold a view whose layout comes from one copy while its body comes from another. IncidentDetail is the one file with views that other files' previews build (the incident sheet) and with live content.
  - The fix to try next: link every file changed since the build into one library, so there is never more than one copy (InjectionLite links one file per library today, `Recompiler.link`). Not built.
- **A map is capped at 1,500 pictures per change** (states with a preview × sizes × appearances).
- **Network images get no second pass yet.**
- **What is in view, and the chosen size, come from every viewer.** The canvas says which pictures it has in view, and again every four minutes; on a shared canvas the room passes that on to the Mac as a hint (`inViewHint`). Comment level is enough to send it. It is bounded (at most 500 keys of 600 characters), at most one every half second per connection, only after hello, only for a project with a running host, and it can only say which sizes and screens to draw first: the Mac ignores what is not in the map, and drawing still needs the project's gates. A page's hint counts for ten minutes after its last word.
- **Live content is not compared.** The host says where a map, Look Around, a web view or video is, both in the preview it draws and on screen. The exact pass leaves those parts out of the comparison and takes them from the screen, since a map or a picture from the network never matches pixel for pixel.

### Deploying

- A size is part of a picture's subject (`@size` in `subjectKey`). A Worker or canvas from before this treats every size as the same picture, and the canvas would show a random size of a screen. **The Worker and the canvas deploy before any Mac sends sizes.**
- A viewer's hints need a Worker that passes on `inView` as `inViewHint`. An older Worker drops it, and then a size a friend picks is drawn only when the owner picks it too.
- The same order holds for the smaller log: an older Worker refuses `frames.captured` and has no `/details/<hash>`; an older canvas ignores `frames.captured` (it skips ops it does not know) and shows new frames without regions or change boxes. Old entries in the log still read as before.

### Nobody has seen yet

- The canvas in a browser: the size control, the "Preview" mark, a preview being replaced by its exact still without a flash, comments on a preview staying pinned.
- The Duo on the canvas, and a Duo reload after a turn.
- Any of this on Jip's own Mac or daemon.

## Open for Jip

1. **Status bar on size previews:** draw a fixed one on them, or crop it from every picture? On the Duo the status bar is a column on the right.
2. Is there an app that builds for iPad or Mac to test those groups with?
