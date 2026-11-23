# Keeping the running cost low: scope for step 4

Written 23 November 2026, after Jip's friend asked what streaming costs at scale. Prices are from Cloudflare's and Firebase's own pages that day. Bitrates and still sizes are measured on zwaailicht. Everything about 1,000 people is an estimate. Nothing here is built unless it says so.

None of these should change what using Avec feels like. Where one could, it says how.

## The short version

| # | Saving | What it removes | Effort | Could the experience suffer? | Proven? |
| --- | --- | --- | --- | --- | --- |
| 1 | The daemon dials out to its room; no tunnel per Mac | The tunnel limit, Workers VPC | Part of step 4's core | No | No |
| 2 | Stream straight from the Mac to the viewer | The per-GB stream cost | 1 to 2 weeks, with a spike | A second or two longer to connect | No |
| 3 | Stream only while someone is watching | Most stream hours | 1 to 2 days | A blink when you come back | No |
| 4 | Rooms that sleep | Most of the room cost | A rule to hold to, no extra work | No | Cloudflare's pricing says so |
| 5 | Send others lighter stills | Two thirds of storage, four fifths of page weight | 2 to 3 days in step 4 | Only zoomed past full size | Sizes measured; thumbnails done |
| 6 | Firebase sign-in | $7 a person past 50 | 2 to 3 days | No | Prices checked |
| 7 | Delete unused tunnels | Nothing, once 1 is done | None | Yes, with today's set-up | See below |

After all of it, 1,000 people would cost roughly $150 to $200 a month, about 15 to 20 cents each. Before: about $330, or $1,180 if every stream went through Realtime, plus $7,000 for Access.

## 1. The daemon dials out

**Today (spike 4):** a Tunnel from the Mac, a Workers VPC service that points at it, and a Worker bound to that service. The binding names one service and is fixed when the Worker is deployed (it is a line in `spikes/4-serve-sim/worker/wrangler.jsonc`). So a tunnel per Mac could never be made on the fly this way: every new Mac would mean deploying the Worker again.

**Instead:** the daemon opens one outgoing WebSocket to its canvas's room, the Durable Object. The log, comments, wake-ups and touches all travel over it. Nothing listens on the Mac, there is no tunnel, no DNS record, and nothing to clean up.

- This is what step 4 has to build anyway: the room speaking the protocol the daemon already speaks.
- It also removes Workers VPC, which is free only while it is in beta.
- The video needs its own path. That is 2.

## 2. Stream straight from the Mac to the viewer

A ladder, tried in order:

1. **Direct.** A WebRTC data channel between the daemon and the viewer's browser, carrying serve-sim's H.264 bytes exactly as they are. The browser decodes them as it does today. The room only passes the two sides' handshake. No charge per GB, and the shortest path there is.
2. **Relayed,** when a strict network blocks direct. Two candidates to measure:
   - Cloudflare's TURN relay: $0.05 per GB after 1,000 GB a month free.
   - Through the room's own socket: no per-GB charge, but the room stays awake, and the delay is unknown.
3. **Fanned out,** with more than about three viewers of one simulator or a weak uplink: publish once to Cloudflare Realtime. This is already the plan's upgrade path.

Touches and keys ride the same channel.

- **Saves:** the largest line that grows with use. At 20 hours a person and 1,000 people, Realtime for everyone was about $850 a month. If one stream in six needs the relay, it is about $85.
- **Not known:** how often direct works (often said to be 80 to 90% of networks; we have not measured it), and whether a WebRTC library in the daemon is good enough. That is the spike: a direct data channel from the daemon to a browser on another network, delay measured the way spike 4 did (53 ms through Cloudflare is the number to beat).
- **Until then:** the small group can stay on spike 4's path. It has no per-GB cost today.

## 3. Stream only while someone is watching

The stream stops when the simulator panel closes, the tab is hidden, or nobody has touched it for a minute. The last frame stays on screen. It resumes when you look again.

- H.264 already sends almost nothing for a still screen (0.4 Mbps measured against 4.7 with a moving map), so this mostly saves the host's upload and the relay's hours.
- **To check:** that serve-sim sends a keyframe on connect. It sends one every 5 s; waiting that long on return would be felt.

## 4. Rooms that sleep

Cloudflare charges for a room while it is awake, and nothing while it sleeps with its sockets open.

- Cursors go out every 33 to 50 ms, only while they move, as `docs/research/huddle-and-cursors.md` already says.
- Nothing in the room runs on a timer. A timer keeps it awake.
- The earlier estimate of $250 a month assumed each room awake 40 hours. A room that sleeps whenever nobody moves costs a fraction of that.

This is a rule for step 4, not extra work.

## 5. Lighter stills for other people

Measured on zwaailicht's 102 stills:

| Copy | Exact (as stored now) | Packed for size |
| --- | --- | --- |
| Full size | 730 KB | 266 KB (WebP, quality 90) |
| 640 wide | 357 KB | 72 KB |
| 320 wide | 119 KB | 27 KB |

- **Done:** thumbnails are packed for size. They are what a page loads.
- **For step 4:** R2 gets the thumbnails and a high-quality full-size copy. The exact original stays on the host's Mac, where stills are compared.
- Stills are stored by their content, so an unchanged still is stored once. Since the retake rule, far fewer new ones are made.
- Stills of old versions leave R2 after a while unless a comment points at them. The Mac keeps them.
- **Where it could show:** zoomed past full size on a sharp edge. "Show the exact one" can fetch it from the host when the host is on. Jip asked for lossless earlier, so this one is his call.

## 6. Firebase sign-in (decided)

- Free to 50,000 people a month for Google, Apple, GitHub and email. Past that, about half a cent a person. No text-message sign-in: it costs per message.
- The canvas signs in with Firebase. The Worker checks the token itself against Google's public keys, which costs nothing.
- **The gate is ours.** Anyone can make a Firebase account. Who may open a canvas, and at which of the four permission levels, is our own list, checked on every connect. A token cannot be taken back for up to an hour, so the list is what removes someone.

## 7. Deleting unused tunnels

Cloudflare counts tunnels that exist. One that is switched off still counts; deleting it frees its place.

- **With today's set-up, deleting breaks things.** The Worker is bound to one VPC service, which points at one tunnel. A new tunnel means a new service and a new deploy.
- **At the size of a few friends** there are a handful of tunnels against a limit of 1,000. Deleting buys nothing.
- **At a larger size** the answer is 1: no tunnels at all.

So: do not build tunnel clean-up. Do delete spike 4's leftovers (the Worker, its Tunnel and its VPC service) once nobody uses that link.

## Order

1. The room, with the daemon dialling out (1), holding to the sleeping rule (4).
2. Firebase sign-in and our own list (6).
3. Stills to R2 in their lighter form (5).
4. Stream only while watched (3).
5. The direct-stream spike, then the ladder (2).

## What has to be measured first

- A direct data channel from the daemon to a browser on another network: does it connect, and what is the delay.
- The same stream relayed through the room's socket: delay, and whether the room copes with 5 Mbps.
- Whether serve-sim sends a keyframe to a viewer that has just connected.
