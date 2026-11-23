# Open work

What is half done, waiting, unproven or not started. Updated 23 November 2026. Keep this current: when something here is finished, remove it; when something is left half done, add it.

## Half done

| What | Where it stands | Next |
| --- | --- | --- |
| Stream sized to the viewer (`docs/build/P1-stream-ladder.md`) | Live on avec.dev: 1x, 2x and 3x, a viewer picks and steps by itself. Tried from one browser on the Mac's own network only | Jip opens the readout on his phone and a second laptop; numbers into the note; tune the thresholds from them |
| Canvas memory on a phone (shared notes, `canvas-performance.md`) | Page-side fixes are live: pictures sized from the current zoom, 2x at most, a budget, release on leaving. Peak in the audit fell from 847 MB to 143 MB, in headless Chrome | See whether the phone still crashes. Safari's real limit is not known |
| Tall stills | Still decoded whole (up to 1206 × 6303) to show one screen of them | The daemon and the room crop a band on request (`?w=&y=&h=`); the page asks for the band it shows |
| Loading a canvas | The whole log arrives as one message and is replayed at once: 1.1 s on a slow phone today, a 4 s freeze at ten times the log | Send in chunks and apply between frames; then current stills first; then keep the log in the browser and ask only for what is new |
| Regions of old stills | Every superseded still keeps all its regions in memory | Drop them once a newer version of the same state exists; fetch on compare |
| Clearing old stills (`docs/build/P2-stills-as-tiles.md`) | Built, switched off | Jip sets `"keepStillsDays": 30` in `settings.json` when he wants it. R2 copies are not cleared by anything yet |
| Thumbnails on the Mac | 117 MB in `images/scaled/`, now more than the stills themselves (80 MB) | Make them on demand with a size cap, or clear them with the stills they belong to |
| Face crop in the huddle | Third version (hold still, one slow move) is live | Jip's verdict |
| Profiles (avatar, name, username) | Live | Jip's verdict |
| Email-link sign-in | Switched on in Firebase on 23 November after a friend hit "not switched on yet" | Confirm with that friend that the link arrives and signs in |
| Notification email | One test landed in spam | See one real notification arrive; look at why spam (new domain, no history) |

## Never proven

- A friend on another network: opening a canvas, commenting, watching and driving the simulator.
- A second Mac: linking it, pulling a build onto it.
- Stream delay over distance, and on a poor connection.
- The helper that makes smaller streams while the screen is moving (cost and delay).
- The huddle with several real cameras and microphones; screen share between two people.
- The room sleeping on Cloudflare when nobody moves (cost).
- Whether 30 pictures a second at 2x is enough for a laptop viewer.

## Not started

From the plan (`docs/PLAN.md`):

- Hot reload per lane.
- Map and Play views.
- A direct stream from the Mac to the viewer (WebRTC), or through Cloudflare's media servers. Today it is relayed through the room.
- Reply to a notification by email.
- A stop button for someone else's running request.
- Web lanes (the sudokuadaycom testbed).
- Step 5: lanes (several branches side by side, each with its own agent and app).
- Step 7: a real phone, and the in-app kit.

Asked for by Jip, to do after performance:

- A pass over the UI design, in its own session.

## Small things noticed

- A trained zstd dictionary for tiles might bring them closer to WebP tiles in size. Not measured.
- `wrangler` says an update is available (4.166 to 4.167).
- After a deploy the room keeps running the old code for a minute or two. A check right after deploying can mislead.
- The Simulator button is missing for a few seconds right after a Mac reconnects.
- The npm package name and GitHub organisation are still to be chosen (see `docs/HANDOFF.md`, "Open items").
