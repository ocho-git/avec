# Step 4, M2: sign-in, people and the link

**Server side built and run locally. Not finished:** there is no sign-in screen in the canvas yet, Firebase itself has not been touched, and nothing is deployed. 23 November 2026.

## What exists

| Piece | Where |
| --- | --- |
| Checking a Firebase ID token against Google's keys; our own signed session cookie; secrets kept only as hashes | `packages/cloud/src/identity.ts` |
| People, canvases, members, invites, linked Macs. D1, with the same statements tested on SQLite | `packages/cloud/src/directory.ts`, `migrations/0001_people.sql` |
| The API: `/api/session`, `/api/me`, `/api/canvases`, `/api/c/<canvas>/members` and `/invites`, `/api/invites/accept`, `/api/link/…`, `/api/hosts/<id>` | `packages/cloud/src/api.ts` |
| Who is let into a room: a signed-in member, or a linked Mac of a member, of that canvas | `packages/cloud/src/worker/auth.ts` |
| `avec share [address]` and `avec unshare` | `packages/cli/src/main.ts` |
| A Mac's own secret in `share.json`; starting from nothing in a different room | `packages/daemon/src/share.ts`, `store.ts` |

## How it works

- **Signing in.** The page signs in with Firebase and posts the ID token once. The Worker checks it (signature, project, issuer, times) and sets its own HttpOnly cookie, good for 30 days. No token is ever in a URL.
- **Who may open a canvas** is our own list. Signing in makes you a person; it puts you on no canvas. A canvas you are not on answers as if it did not exist.
- **An invite** is a link for one email address, good for a week, usable once. It only works for someone signed in with that address, confirmed by the sign-in provider. Only its hash is stored.
- **Linking a Mac.** `avec share` asks the Worker for a code and shows a link. The owner opens it signed in, picks the canvas, agrees. The command then collects the Mac's secret, once, and writes it to `share.json` (readable by the owner only). The Worker keeps only its hash. Unlinking a Mac, or taking its owner off the canvas, shuts it out.
- **A change from another site is refused.** Requests that change something must come from our own page.

## Tried locally (no Firebase: a development sign-in stands in for it)

| What | Result |
| --- | --- |
| `avec share http://127.0.0.1:8787`, agreed to as "Jip" | the Mac got its secret, `share.json` is `-rw-------`, the lane synced into the new canvas in 97 s |
| The owner | let in |
| A signed-in person who was not invited | refused |
| Someone else signing in with the invited person's link | refused |
| The invited person | let in |
| A still without signing in, and as the invited person | 401, and the picture |

Token checking is tested with a signing key of our own in place of Google's (wrong project, wrong issuer, run out, from the future, changed after signing, unsigned, another key).

## Still to do for M2

1. **Firebase.** Its command-line sign-in on this Mac has run out (`firebase projects:list` answers 401). Jip runs `firebase login --reauth`; then: register the web app in project `avec-cli`, turn on Google and email-link sign-in, read out the web config.
2. **The canvas** (canvas session): the sign-in screen, the list of canvases and "new canvas", people and invites, the page that agrees to a Mac (`/link?code=…`), the page an invite opens (`/join/<code>`).
3. **Deploy** to the Ocho Cloudflare account on `avec.dev`: create the D1 database and the R2 bucket, set `SESSION_SECRET`, apply the migration, route the domain. Ask Jip first if any of it costs money.
4. A friend on another network opens an invite. Then delete spike 4's Worker, Tunnel and VPC service.

## Decisions made here

- **A Mac is linked to one canvas.** Sharing the same Mac with a second canvas is a second link. Simple, and enough for now.
- **Invites are matched on a fresh sign-in token**, not on an address we stored earlier.
- **The development way in stays behind `DEV=1`**, which exists only in `.dev.vars` on a developer's machine.
