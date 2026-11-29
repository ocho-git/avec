# Running your own avec.dev

You only need this to host shared canvases yourself. Local canvases on your Mac need none of it.

The shared part is one Cloudflare Worker in `packages/cloud`, with a Durable Object per canvas, R2 for images, D1 for people and canvases, and Firebase for sign-in. `packages/cloud/wrangler.jsonc` holds the ids of the avec.dev deployment. Change them to yours before you deploy.

## 1. Make the resources

In `packages/cloud`, signed in with `npx wrangler login`:

```bash
npx wrangler d1 create avec                     # prints a database_id
npx wrangler r2 bucket create avec-images
npx wrangler d1 migrations apply avec --remote
```

For huddles, make a RealtimeKit app in the Cloudflare dashboard and an API token for it. For sign-in, make a Firebase project with Google sign-in turned on and a web app in it.

## 2. Change the ids

In `packages/cloud/wrangler.jsonc`:

| Field | Set it to |
| --- | --- |
| `account_id` | your Cloudflare account id |
| `routes[0].pattern` | your domain, instead of `avec.dev` |
| `d1_databases[0].database_id` | the id `d1 create` printed |
| `vars.FIREBASE_PROJECT` | your Firebase project id |
| `vars.ORIGIN` | `https://` and your domain (used in email links) |
| `vars.REALTIME_ACCOUNT` | your Cloudflare account id |
| `vars.REALTIME_APP` | your RealtimeKit app id |

Also:
- `packages/canvas/src/auth/config.ts`: your Firebase web app's `apiKey`, `projectId`, `appId` and `authDomain`.
- `packages/cloud/.firebaserc` and `firebase.json`: your Firebase project, and `https://<your domain>/__/auth/handler` as a redirect URI.
- `packages/cloud/src/worker/auth.ts`: the sender address `notifications@avec.dev`, for email on your domain.

## 3. Set the secrets

These never go in the config file:

```bash
npx wrangler secret put SESSION_SECRET    # a long random string; signs sign-in cookies
npx wrangler secret put REALTIME_TOKEN    # the RealtimeKit API token, for huddles
```

Without `SESSION_SECRET` nobody can sign in. Without the RealtimeKit values, huddles are off and everything else works.

## 4. Deploy

```bash
npm run build -w @avec/canvas
cd packages/cloud && npx wrangler deploy
```

The Worker serves `packages/canvas/dist` as well, so build the canvas first.

## 5. Point Macs at it

In the app checkout on each Mac, run `avec share https://<your domain>`. The Mac keeps that address. The canvas's **Share** button uses avec.dev unless the daemon runs with `AVEC_ROOMS=https://<your domain>`.

## Releases from a fork

`avec update` and the daily update check read releases from `ocho-git/avec`. A fork changes `REPO` in `packages/daemon/src/update.ts` to its own `owner/repo`, and publishes archives named `avec-<version>-darwin-<arch>.tar.gz` with a `.sha256` beside each.
