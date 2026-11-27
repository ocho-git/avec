# Project sharing and social previews

26 November 2026.

- The local Share panel starts device linking for the open project. Credentials stay in the daemon; the page only gets an approval URL and public status. The existing sign-in and destination choice stays on avec.dev.
- Approval activates Share/Broadcast in place. No daemon restart, terminal command or lost local capture/chat is required. Repeated clicks reuse the pending link; expiry and failures are recoverable. Cancellation cannot activate an old request.
- Sharing filters project operations before image uploads. Comments, annotations, media, iterations, approvals, agent subscriptions, builds and simulator selection all follow that scope. Project links never redirect another local project or the project list.
- Stop pauses the connection and keeps a mode-0600 credential so resume does not create a conflicting new host. Already uploaded data is retained. One connection per daemon is supported currently; the panel explains if another project is sharing. Legacy unscoped saved configurations do not auto-start.
- Metadata publishes immediately, then every frame publishes as its image is ready. A big image no longer holds the whole batch or project header. Long shared WebP copies fit the format's 16383-pixel side limit; original local Retina tiles remain intact.
- Shared pages show opening/syncing/waiting states rather than an empty project. The local panel reports uploaded picture count while catching up.
- `/c/<id>` and `/join/<code>` get project/invitation titles and descriptions in initial HTML, plus distinct public 1200×630 PNG cards. Only the project name is public link metadata: screenshots, members, emails and comments still need authentication. Preview reads never accept invitations. Expired/used email invitations and rotated join codes get generic metadata; invite HTML is not cached and has no-referrer/noindex.

## Validation

Real HTTP/WebSocket acceptance proves metadata arrives while the first image is blocked, only the selected project's image uploads, duplicate clicks reuse the link, credentials are not returned to the page, wrong origins and unknown lanes are refused, and pause/resume keeps the host identity. Separate tests cover cancellation and expiration. Metadata tests cover escaping, canonical URL query stripping, token-free image URLs and invitation lifetime/rotation.

Browser: project-scoped Share panel, preparation, browser approval handoff and cancellation exercised in the in-app browser. Jip connected the Sudoku test project to `https://avec.dev/c/5ppjjffq6k` during acceptance. Hosted visual acceptance and deployment follow the release checks.

Release checks: 495 tests pass; root, canvas and generated-runtime Worker TypeScript checks pass; production canvas build and Wrangler deployment dry run pass. The branded cards were rendered and visually inspected at 1200×630.

### Loading correction

The initial shared connection now renders the canvas shell with quiet frame placeholders and a compact status/retry dock. It no longer replaces the canvas with an account page or native progress bar. The server-rendered project title remains visible while its lane arrives. Existing project preferences retain their lane storage key, and loaded screens remain on reconnect. A missing appearance is distinguished from an initial sync.

Room history is sent in ordered batches of at most 32 entries. The client also times out stalled history after welcome (including partially received history), reconnecting from the last applied sequence without clearing screens. A signed-in member's network failure is no longer mistaken for missing membership.

Validation: deliberately held initial history in a localhost room fixture, inspected the loading canvas in the in-app browser, then released history and verified frames appeared in place. 498 tests pass, including stalled/partial replay recovery and ordered batch/resume coverage. Native fixture screenshots were used without launching a simulator.

### Native history freeze (27 November)

Opening the shared Zwaailicht project froze the browser renderer at one CPU core. Browser CPU profiling identified `coverage` in the change-highlight calculation. A historical IncidentDetail capture had `image.scale: null` (a non-finite capture ratio serialized to JSON), so dividing its dimensions by scale produced Infinity and the four-point pixel scan never finished. Incremental history made this older capture briefly visible before later captures replaced it.

Replay now repairs invalid capture scales from viewport geometry or a compatible previous frame, falling back to pixel size. It retains the screenshot and immutable log, but drops diff boxes computed with the invalid scale. Coverage uses clipped rectangle union area with finite-input checks; its work depends on rectangle count, not screenshot dimensions. New captures reject invalid screen dimensions before storing a still, and comparisons reject invalid scales.

Validation: reproduced the live freeze from the Projects homepage, interrupted the hung script to extract its CPU profile, then replayed the actual native log in 32-entry batches locally. The browser reached v21 and remained responsive with change highlights enabled. 504 tests pass, including a subprocess-bounded regression for infinite geometry, replay repair without log mutation, and capture rejection without overwriting the previous still. No simulator was launched.
