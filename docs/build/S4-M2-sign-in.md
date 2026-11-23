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

## Set up since (23 November 2026)

- **Firebase, project `avec-cli`:** a web app named "Avec" is registered; Google and email/password sign-in are on (`packages/cloud/firebase.json`, deployed with `firebase deploy --only auth`). Its public config is in `packages/canvas/src/auth/config.ts`.
- **Cloudflare, Ocho account:** R2 is enabled and the bucket `avec-images` exists; the D1 database `avec` exists with its tables; `wrangler.jsonc` names both and routes `avec.dev`. A dry run of the deploy passes. **Not deployed yet.**
- **The Firebase command line fails to sign in under Node 26** (it sends the one-time code twice). It works under Node 20: `PATH="/opt/homebrew/opt/node@20/bin:$PATH" firebase …`.
- **Changing the database id in the config gives local development a new, empty database.** Run `npx wrangler d1 migrations apply avec --local` again, and restart `wrangler dev` after any config change (it answers 500 to sockets until then).

## Still to do for M2

1. **Two switches only the Firebase console has** (Jip): Authentication, Sign-in method, Email/Password: turn on "Email link (passwordless sign-in)". Authentication, Settings, Authorized domains: add `avec.dev`.
2. **The canvas** (canvas session, in progress): the sign-in screen, the list of canvases, people and invites, the page that agrees to a Mac, the page an invite opens.
3. **Deploy:** `wrangler deploy`, then `wrangler secret put SESSION_SECRET`. Then `avec share` against `avec.dev`.
4. A friend on another network opens an invite. Then delete spike 4's Worker, Tunnel and VPC service.

## Decisions made here

- **A Mac is linked to one canvas.** Sharing the same Mac with a second canvas is a second link. Simple, and enough for now.
- **Invites are matched on a fresh sign-in token**, not on an address we stored earlier.
- **The development way in stays behind `DEV=1`**, which exists only in `.dev.vars` on a developer's machine.

## The local page goes to the room (24 November 2026)

While a Mac shares its canvas and its room answers, opening `http://127.0.0.1:4747` sends you to the canvas on avec.dev (`roomPage` in `packages/daemon/src/server.ts`). That is where the people are: who is here, cursors, invites, the huddle and the shared simulator. While the room cannot be reached the page stays local, as before. `http://127.0.0.1:4747/?local` always shows the local page, with the exact stills.
