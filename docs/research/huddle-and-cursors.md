# Huddle, face bubbles and cursors

Researched 22 November 2026. **V** verified from a primary source that day; **I** inferred.

## Recipe, in order of effort

1. **Cursors and presence (days).** The canvas's Durable Object with hibernating WebSockets and a small presence protocol. Presence carries cursor, selection, viewport, chat and laser. Throttle on the client to 33 to 50 ms, binary frames, smooth with `perfect-cursors`.
2. **Voice (1 to 2 days).** Cloudflare RealtimeKit Core SDK, one meeting per canvas, a Worker mints tokens. Speaking rings from `lastActiveSpeaker`.
3. **Face bubbles (about a week).** Camera, MediaPipe Face Detector, sender-side square crop, publish. Round `<video>` elements, docked and draggable.
4. **Screen share as a frame (2 to 3 days).** `enableScreenShare`, then `screenShareTracks` rendered as a world-positioned `<video>`.
5. **Floating outside the tab (2 to 4 days).** Document Picture-in-Picture.
6. **True round floating bubbles (2 to 4 weeks, later).** A Swift menu-bar app, or Tauri, with a transparent always-on-top window loading a `/bubbles` route.

## Media on Cloudflare

| | Facts (V) |
| --- | --- |
| RealtimeKit | 10,000 audio/video participant-minutes included per month, then $0.002 a minute; audio-only $0.0005. Billed per second from join to leave. Core SDK `@cloudflare/realtimekit` 2.1.0, Apache-2.0 |
| Realtime SFU | $0.05 per GB egress, first 1,000 GB a month free, ingress free. No rooms or presence: you build those. Codecs H.264, H.265, VP8, VP9, AV1, Opus |
| TURN | Free with the SFU |

Twenty hours of four-person huddles is 4,800 participant-minutes: free.

The Core SDK gives participant maps, `lastActiveSpeaker`, `videoTrack`, `audioTrack`, `screenShareTracks`, simulcast, device switching, video middlewares and a noise-cancellation package.

Move to the raw SFU later only for full control. Cloudflare's reference for it is a Worker plus one Durable Object per room.

## Face bubbles

- **Detection:** MediaPipe Face Detector, 128 by 128 input, a box plus six keypoints, `@mediapipe/tasks-vision`, Apache-2.0. (V)
- **Recipe:** detect at 5 to 10 Hz, smooth the box with a spring, crop on the sender to a 240 to 320 px square using a canvas and `captureStream`, publish that. It hides the room and needs about 100 to 200 kbps. (I)
- **Placement:** default to a docked, draggable cluster. Offer attach-to-cursor as a mode. A ring on each cursor that lights up when speaking. (I)
- **Sound:** start with the browser's `echoCancellation`, `noiseSuppression` and `autoGainControl`. Add a "same room" toggle that mutes playback between people sitting together. (I)
- **Spatial audio:** skip for groups this size. (I)

## What made Around good

- Faces cropped to small circles floating over other windows, with pan and zoom keeping the face in view. (V)
- The founder's framing: "too much presence gets in the way of your work". (V)
- Colour filters that de-emphasise video. (V)
- Around shut down on 31 March 2025. (V)

## Outside the browser tab

- **Document Picture-in-Picture:** Chrome and Edge 116+, Firefox 151+. Not Safari. Always on top, holds arbitrary DOM, one window per tab, needs a user gesture. (V)
- It is a rectangular opaque window with a title bar. Draw round bubbles inside it: a strip of faces, not free-floating circles. (I)
- Chromium minimum size 240 by 52 px. (V)
- Safari fallback: composite to a canvas, `captureStream()`, standard video Picture-in-Picture. Test per version. (V, shaky)
- Not possible from a web page: transparent, frameless or round windows over other apps. (I)

## Cursors

- `perfect-cursors`: MIT, v1.0.5, unmaintained but tiny. Copy it in. (V)
- Durable Object pricing: incoming WebSocket messages billed 20 to 1; outgoing free; hibernated objects cost nothing. Workers Paid includes 1M requests. (V)
- Four people at 20 messages a second for 20 hours is about 288,000 billed requests: inside the included amount. (I)
- Features: cursor chat ("/" to open, fades), follow (viewport bounds in presence, break on any input), spotlight, laser and fading ink (never persisted), selection outlined in the person's colour. (I)
- Timers and alarms prevent hibernation, so throttle on the client and fan out on receipt. (V)

## Screen share

- `getDisplayMedia`: Chrome, Edge, Firefox, Safari on desktop. Needs a user gesture and prompts every time. (V)
- No Simulator sound: Chrome on macOS captures tab audio only. (V)
- Cap at about 1920 px wide and 10 to 15 fps with `contentHint = "detail"`. (I)

## Sources

- https://developers.cloudflare.com/realtime/realtimekit/pricing/
- https://developers.cloudflare.com/realtime/sfu/pricing/
- https://developers.cloudflare.com/realtime/sfu/example-architecture/
- https://github.com/cloudflare/realtime-examples/tree/main/video-room
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API
- https://developers.google.com/edge/mediapipe/solutions/vision/face_detector
- https://github.com/steveruizok/perfect-cursors
- https://techcrunch.com/2020/03/18/around-video-calling/
