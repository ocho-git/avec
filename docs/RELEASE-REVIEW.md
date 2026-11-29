# Release review

**Status, 29 Nov 2026:** everything below is fixed and deployed. Round one (27 Nov): `4e8d58c`, `3460067`, `a683da2`, `f9f0c6a`. Round two, covering the residual risks and the "Later" list: `54fdb39`. Released as v0.4.0.
- Firebase key: restricted to avec.dev and avec-cli.firebaseapp.com, and to Identity Toolkit and Token Service.
- Commit emails: left as they are (decided by Jip).

What is still true:
- Any process running as the Mac's user can read the owner and agent keys. The keys stop web pages, the simulator and pulled apps, not local code.
- Codex approvals through the side chat (`conversationCommand`) still take the room's word for who the person is. Claude approvals and grants are signed by a browser key the Mac trusts.
- A compromised room can make an approval look answered on the canvas, but the Mac no longer acts on it.
- Trusted browsers can be removed only with `avec devices --remove`, not from the page.
- Run requests (a change waiting for the owner) are not emailed.
- A take whose build waits loses it if the daemon restarts.

27 November 2026, branch `codex/codex-integration` at `80d4527`. Read-only review ahead of making the repository public. Nothing was changed. Every finding says **verified** (ran it, or read the exact code path end to end) or **inferred** (follows from the code but not exercised).

Short version: no secrets were ever committed. The real risks are on the owner's Mac. The local daemon trusts too much: any page on port 5173, the simulator, or a pulled app can act as the owner. And a person who may only prompt an agent can, through a woken turn and a build, run code on the owner's Mac. The setup path is not ready for someone who isn't Jip.

How this was done:
- I checked publishing and security myself.
- Two read-only helper reviews covered setup and the Claude/Codex connection, and comment delivery and permissions. I re-read the key lines of each before listing them here.
- Tests run by the helpers: cloud `core`/`share` and daemon `approvals` (13/13 pass), CLI tests (1/1), root typecheck (pass), and `claude plugin validate packages/plugin` (loads, one warning).


## Must fix before release

### 1. Any page on `localhost:5173` controls the daemon as its owner
- **Where:** `packages/daemon/src/server.ts:109` and `:447`. `devOrigins` defaults to `http://localhost:5173` and `http://127.0.0.1:5173` in every install, not just Avec's own dev mode.
- **Why:** 5173 is Vite's default port, so most web projects (including ones Avec previews) serve there. Any script on such a page can open `ws://127.0.0.1:4747/sync`. The daemon treats that socket as the Mac's owner (`server.ts:842`, `admit(..., me, ...)`). It can then:
  - post comments that prompt agents;
  - answer `approval.answered`, which approves tool use (`approvals.ts:119`);
  - start web previews and builds, and change delivery.
- **Fix:** only trust the dev origins when the daemon is started for Avec's own development (an explicit flag or env var). Better still, see item 2.
- **Verified:** live, `curl -H 'Origin: http://localhost:5173' 127.0.0.1:4747/health` returns 200, and another origin returns 403. The approve path was verified by reading.

### 1b. A person allowed only to prompt an agent can run code on the owner's Mac
- **Where:** `packages/daemon/src/wake.ts:160-164`. A woken turn may use bare `Read`, `Edit`, `Write`, `MultiEdit` and `build_app` without asking. `build_app` and the daemon's own after-turn and take builds run the project's build: Xcode run-script phases, `app.web.build`, `app.web.command` (`server.ts:209-210`, `:283-293`, `:609-616`; `web.ts:71`, `:151`).
- **Why:** level 2 ("prompt agents") is meant to be below level 3 ("start processes"). Here, a comment can ask the agent to add a run-script or change a `package.json` script, then build. That runs any command on the owner's Mac with no approval. A bare `Read` may also let the agent read files outside the project (`~/.ssh`, `.dev.vars`) and paste them into a reply or the repo. Whether Claude Code limits bare `Read`/`Edit` to the working folder in `-p` mode needs measuring.
- **Fix:**
  - Scope the rules to the project: `Read(./**)`, `Edit(./**)`, `Write(./**)`. Deny `.git/**` (hooks), `.env*`, `.dev.vars` and `.avec/**`.
  - When a turn prompted by a non-owner changed build inputs (project file, `package.json`, scripts, `.avec/map.json`), any build after it counts as starting a process. That needs level 3, or an owner approval.
- **Verified:** the rule list and the build paths. **Inferred:** how far bare `Read`/`Edit` reach (measure it).

### 1c. Comment text can break out of its quotes in what the agent is shown
- **Where:** `packages/daemon/src/lanes.ts:608-625` (`#present`). The text is wrapped as `"${comment.text}"` with no escaping, beside lines like `From Avec on this Mac: …` and `Written by …`.
- **Why:** a comment can close the quote and add a fake "From Avec on this Mac" note, or a fake comment "Written by Jip", to the agent's context. The side-chat parser (`chat.ts:37`) then shows the forged author to everyone who can see that chat. The agent still can't approve its own tools, but this is the main prompt-injection lever.
- **Fix:**
  - Put each comment in a block fenced by a random per-delivery delimiter, or JSON-encode it.
  - Send the Mac's own notes in a separate part the comment can't reach.
  - Add the author's role (owner, or member at level N), not just a display name, which can be chosen to look like someone else's.
- **Verified:** by reading.

### 2. Origin checks are the only lock on the daemon, and anything on this Mac can reach it without an Origin
- **Where:** `server.ts:443-448`. A request with no `Origin` header is always allowed.
- **Who can reach it this way:**
  - **The simulator.** It shares the Mac's loopback. Someone at level 2 can drive the simulator through the stream (`stream.ts:191-199`). They can open Safari in the simulator and go to `http://localhost:4747`. That page's Origin is the daemon's own, so it passes. That person now has the owner's page and can approve tool use. **This turns "prompt agents" (2) into "approve tool use" (4) on someone else's Mac.**
  - **An app pulled from another Mac** (`/pull`). It runs in the simulator and can call `127.0.0.1:4747` with plain URLSession (no Origin).
  - **Any dev server or script** the lane starts (`app.web.command`, build scripts) on the owner's Mac, from code an agent or a teammate wrote.
- **Fix:** give the daemon a per-install secret:
  - written to `~/.avec/` with mode 0600;
  - sent by the plugin and the CLI as a header;
  - set for the local canvas as an HttpOnly `SameSite=Strict` cookie through a one-time link that `avec open` prints.
  - Then refuse everything without it, except `/health`.
  - Also refuse the daemon page and `/sync` when the request comes from the simulator's Safari. A secret fixes that too, since the simulator has no cookie.
- **Verified:** the reachability and the code path were read, and the level-2 gate on stream input was read. **Inferred:** the full Safari-in-simulator walk-through was not run.

### 3. Any linked Mac on a canvas can replace another Mac's build, and others then run it
- **Where:**
  - `packages/cloud/src/worker/index.ts`, `/c/<canvas>/builds/<version>` PUT. It checks only that the caller is *a* host on that canvas.
  - `packages/daemon/src/share.ts:242-253` installs whatever it downloads.
- **Why:** Mac C trusts person A and pulls A's build. Person B's Mac uploads its own app to the same `v_…` key first or afterwards. C installs and launches B's app. Combined with item 2, that app controls C's daemon. The trust question C answered was about A, not B. Images have the same gap: any host can overwrite any still by hash. That only changes pictures, but it can mislead a review.
- **Fix:**
  - The Worker accepts a build PUT only from the host that owns the lane of that version (look it up in the room's state), or keys builds by host: `builds/<host>/<version>`.
  - Record a SHA-256 of the zip in `build.published` and check it after download.
  - For images, accept a PUT only when the hash matches the bytes (hash in the Worker), or key them by host.
- **Verified:** by reading. Not exercised.

### 4. "Trust this person's builds" means "let them run code as you", and the prompt should say so
- **Where:** `server.ts:649-655`. Trust is saved per person for good, in `settings.trusted`.
- **Why:** an iOS simulator app is not a real sandbox. It runs as the Mac user and, with item 2, can drive the daemon. One "yes" lasts forever and covers every later build.
- **Fix:**
  - Ask per build, or per version, not per person forever.
  - Use plain words: "This runs their code on your Mac with your access."
  - Add a way to take trust back (`avec trust --list/--remove`).
- **Verified:** by reading.

### 5. Personal data and private material in what gets published
Checked: tracked files (623) and the full history of both pushed branches (183 commits). No API keys, tokens, private keys, `.dev.vars`, `share.json` or `.env` were ever committed. The only key in history is the Firebase web key (`AIzaSy…`, 4 hits), which is public by design. **Verified.**

What would go public:
- **Your Gmail address** on all 183 commits as author and committer. This is normal for public repos and not a security issue; the only cost is scraper spam. **Decided 29 Nov 2026: left as it is.**
- **Absolute paths under `/Users/jipvandervelde`** in `CLAUDE.md`, `docs/HANDOFF.md`, `docs/build/M3-stills.md`, `docs/spikes/8-web-project.md`, `packages/canvas/fixtures/build.ts:167`, and `spikes/7-coverage/*.mjs`. They name your testbeds (zwaailicht, sudokuadaycom). This is harmless but personal, and it confuses new users. Move them to a local, untracked note, or replace them with placeholders.
- **Screenshots of zwaailicht** in `docs/spikes/img/*.jpg` (7 files). Fine if you're happy showing that app.
- **Cloudflare account id, D1 database id and RealtimeKit app id** in `packages/cloud/wrangler.jsonc`. These are identifiers, not secrets, but a public repo makes `wrangler deploy` by anyone else fail confusingly. Move them to an untracked `wrangler.local.jsonc`, or document that forks must change them.
- **`.avec/`, `output/` and `tmp/` are not in `.gitignore`.** They are untracked today, so one `git add -A` would publish:
  - `output/` (290 MB, including `releases/avec-0.3.0-darwin-arm64.tar.gz` at 260 MB);
  - `tmp/` (1.9 GB, including `huddle-stutter.mov` and smoke scripts).

  Add all three to `.gitignore`. **Verified.**
- **Avec's own lane snapshots** (`refs/avec/lane_*`, 18 refs) and **Codex checkpoint refs** (`refs/codex/turn-diffs/*`) hold commits of the whole working tree, including `output/` and `tmp/` with the 260 MB tarball. They are local only today (`git ls-remote` shows only `main` and `codex/codex-integration`). Never `git push --mirror` or `--all` with refs. Consider whether Avec should snapshot untracked, unignored files at all: in other people's projects this quietly copies large or private files into git objects. **Verified.**

### 6. No licence file
- **Where:** there is no `LICENSE` at the root, and every `package.json` says `"private": true` with no `license` field.
- **Why:** a public repo without a licence is "all rights reserved", so friends technically can't run or modify it.
- **Fix:** add one, for example MIT.
- **Third-party material:**
  - Inter ships with its OFL text (`packages/canvas/src/fonts/Inter-OFL.txt`). Fine.
  - `packages/plugin/.claude-plugin/types/` (about 29k lines) is generated by Claude Code ("Written by Claude Code 2.1.331"). It is better git-ignored and regenerated than published.
  - The MediaPipe wasm and model are loaded from jsDelivr and Google storage at runtime, not shipped.

  **Verified.**

## Should fix

### 7. The canvas can be framed: a clickjacking risk on approvals
- **Where:** neither the daemon's page (`server.ts:926-940`) nor avec.dev's sends `X-Frame-Options` or `frame-ancestors`. Checked live on 4747: there are none.
- **Why:** a page you visit can frame `http://127.0.0.1:4747` or `avec.dev/c/<id>`. Inside the frame the page is fully signed in. The outer page can line up a click with "Allow" on a pending approval.
- **Fix:**
  - Send `Content-Security-Policy: frame-ancestors 'none'` on both.
  - Also send it in `packages/canvas/public/_headers` for avec.dev.
- **Verified:** that the headers are missing. **Inferred:** the attack itself.

### 8. The Firebase sign-in passthrough forwards Avec's session cookie to Google
- **Where:** `packages/cloud/src/worker/index.ts`, the `/__/` branch. `new Request(newUrl, request)` copies every header, `Cookie` included.
- **Why:** `avec_session` (30 days, owner-level on all your canvases) goes to `avec-cli.firebaseapp.com` on every sign-in page load.
- **Fix:** build the upstream request with a cleaned header set: drop `cookie`, `authorization` and `x-avec-*`.
- **Verified:** by reading.

### 9. Sessions can't be revoked
- **Where:** `packages/cloud/src/identity.ts` signs `{p, e}` with no session id, and `/api/signout` only clears the cookie.
- **Why:** a leaked cookie works for 30 days. Through a person's own browser session, it can approve tool use on all their Macs. Removing someone from a canvas stops them (role check per request), but nothing stops a stolen cookie of the owner.
- **Fix:** add a `session_version` per person in D1, put it in the cookie, and bump it on "sign out everywhere". Consider a shorter lifetime for approvals: require a sign-in within the last day to answer one.
- **Verified:** by reading.

### 10. Linking a Mac can be phished
- **Where:** `/api/link/start` needs no sign-in. `approveLink` makes the new Mac act *as the approver* on that canvas (`protocol/src/share.ts:36-37`: a host's person actions become its owner).
- **Why:** anyone can start a link and send you `avec.dev/link?code=…` with a friendly Mac name. If you approve, their machine posts comments as you. Your own Macs then see the author as you, the owner, and prompt your agents at owner level. Approvals are safe here, because a host may only answer requests on its own lanes (`share.ts:120`).
- **Fix:**
  - On the link page, say plainly: "Only approve a code you started on your own Mac in the last few minutes."
  - Show when the code was started and the requesting IP's rough location.
  - Have the CLI open the page itself, so a code typed by hand is the exception.
- **Verified:** by reading.

### 11. The Firebase web key should be restricted
It is public by design, but restrict it in Google Cloud to the `avec.dev` referrer and the Identity Toolkit API. Do the same for `localhost` if dev needs it. **Inferred** (the console wasn't checked).

### 12. Removing a member doesn't reach the Macs
- **Where:** removal closes their sockets and revokes their Macs (`room.ts:68-82`, `directory.ts:289-299`). Their grants stay in the log (`protocol/src/state.ts:214`).
- **Why:**
  - Comments they wrote earlier can still be delivered or approved.
  - Queued side-chat jobs re-check grants, not membership.
  - If they are invited back, the old grant returns without anyone choosing it.
- **Fix:** a room-stamped `member.removed` op. `levelOn` and `mayReachAgent` honour it, and the daemon drops that person's pending work.
- **Inferred.**

### 13. Claude comment delivery is at-most-once
- **Where:** `comment.delivered` is written before the `/wait` response goes out (`lanes.ts:451`). If the connection is already gone, the text is dropped (`server.ts:576`), and `waitingFor` never offers it again. A woken turn that crashes loses its comments the same way.
- **Fix:** mark a comment delivered when the agent acknowledges it (as the Codex desktop path does, `lanes.ts:527`), or re-queue it after a timeout.
- **Inferred.**

### 14. Comments from others run under the owner's current permission mode
If the owner's open Claude chat is in auto or bypass mode, another person's comment is delivered into it and acts with those rights.
- **Fix:** read the permission mode from the hook payload. In those modes, hold comments from anyone but the owner, or route them to a woken turn with the fixed rule list instead.
- **Inferred.**

### 15. The canvas, the daemon and email disagree about what waits for the agent
- `canvas/src/model/asks.ts:24` treats any tag as making the thread the agent's.
- The daemon requires a tag from someone allowed to reach the agent (`lanes.ts:383-385`).
- Email pings need a tag (`protocol/src/pings.ts:43`).

So the canvas can say "waiting for Claude" about something the Mac will never deliver.
- **Fix:** one shared `asksIn` in `protocol`, used by all three.
- **Verified:** by reading.

## Setup and running with Claude Code and Codex

Must fix before release, for anyone who is not Jip:

### S1. SETUP.md doesn't work from outside
- It clones the private `ocho-git/avec`.
- It runs `node <avec>/packages/cli/src/main.ts` once, then uses a bare `avec` that nothing puts on the PATH.
- README gives three different install paths (README:35-41, 49).
- **Fix:** one path, ideally the release archive, since `scripts/install-release.sh` already writes `bin/avec`. Use it in both files.
- **Verified.**

### S2. Nothing keeps the daemon running, and nothing says when it is down
- The daemon only starts from CLI commands (`packages/cli/src/main.ts:29-40`).
- After a reboot or crash, the Claude mod and the Codex hook fail silently (`plugin/hooks/register.mjs:15,28`, `codex-hook.mjs:14`), and `wait.mjs` gives up after 2 minutes.
- **Fix:** an optional LaunchAgent written by `avec setup`, and one line in the chat at session start when the daemon can't be reached.
- **Verified:** by reading.

### S3. A new Claude chat silently fails to connect while an older one is bound
- `native.ts:14` answers `connected:false`, and the mod just retries (`register.mjs:20`). Comments queue for a dead session until someone types `/avec-connect`.
- The reverse also holds: the first interactive chat, even a throwaway one, claims the lane.
- **Fix:** let the new chat take over when the bound session hasn't been seen for about 30 s (`native-seen` is already stored), or log one line telling the person.
- **Verified:** by reading.

### S4. In a dev install, the hooks and MCP servers run a bare `node`
This applies to `hooks.json`, `.mcp.json`, `codex.mcp.json` and `hooks/codex.json`. Apps opened from the Dock often lack Homebrew's PATH, so hooks and tools fail silently. Only the release packaging rewrites these to the bundled node (`scripts/package-release.mjs:41-51`).
- **Fix:** the release path, or have setup write the absolute `process.execPath`.
- **Inferred:** the failure itself.

### S5. Codex version skew is unchecked
- Pinned at 0.169.1 (`daemon/src/codex/rpc.ts:7`), but this Mac's global `codex` is 0.142.5.
- Setup writes into the shared `~/.codex` with the pinned CLI, which the person's own Codex may read differently.
- `scripts/codex-types.mjs` exists, but nothing runs it.
- **Fix:**
  - Have doctor compare the pinned version with the installed app and CLI.
  - Add a test that `CODEX_VERSION` equals the installed package.
  - Add an `npm run codex:types` script.
- **Verified:** the versions.

Should fix:

### S6. Codex desktop turns don't produce before/after yet
The hooks never fired in an already-open desktop chat (C1-codex.md:102-104). SETUP doesn't say a new chat or an app restart is needed. **Inferred** from the build notes.

### S7. `avec doctor` checks less than the docs claim
- `readiness.ts:23-29` only checks the project, the chat, the map, the screens and the round trip.
- It doesn't check that the plugin is installed and its version, that the hooks are trusted, Xcode or a simulator, or the Claude Code version.
- The mod API (`$.prompt.submit`, `$.clock.every`) is recent, and no minimum version is stated.
- **Verified.**

### S8. The plugin can load twice
Setup installs it from the marketplace, but `avec open` and README still print `claude --plugin-dir …`, and woken turns always add `--plugin-dir` (`wake.ts:172`). That could mean two MCP servers and two waiters. Also, `claude plugin install` caches 0.3.0, so after a `git pull` people run the stale copy until the version is bumped.
- **Inferred:** measure how Claude Code handles a duplicate name.

### S9. Setup run from inside an agent shell leaks the agent's environment into the daemon
- The detached daemon inherits that shell's whole environment (`main.ts:33`), including `CODEX_THREAD_ID` and `CLAUDECODE`, and possibly its sandbox.
- `tools.mjs:14` falls back to `CODEX_THREAD_ID`.
- **Fix:** strip the agent variables when spawning the daemon.
- **Inferred.**

### S10. Missing prerequisites in SETUP
- Xcode or the Command Line Tools, and finding a simulator UDID.
- A git checkout and git identity.
- `avec web install` for web projects.
- Node 26 is listed but never checked at runtime.
- MCP tools need a new chat even after `/reload-plugins`.
- **Verified.**

### S11. `avec stop` is fragile
It throws on a stale pidfile, can signal a reused pid, and two daemons share one pidfile (`main.ts:261-264`).
- **Fix:** stop over HTTP.
- **Verified.**

## Later

- **The daemon takes identity from the room on trust** (`share.ts:185`, `approvals.ts:119`). A Worker bug or a compromised Cloudflare account could approve tool use on every linked Mac. Longer term: the owner signs approvals and grants with a key that the Mac registers at link time.
- **Any member can resolve, release or reopen any thread**, which cuts the agent off. They can also remove any drawing or picture (`admit.ts:41-45`, `77-78`, `96-97`).
- **The room keeps a Mac's own timestamps**, which decide "last one wins". It also doesn't re-apply the reply cap or re-parse mentions on what a Mac forwards (`protocol/src/share.ts:43`, `78-86`).
- **A non-owner answer can stall an approval.** The first answer sticks in the shared state (`state.ts:131-138`), so the canvas stops asking even though the Mac ignored it. Only reachable if the room misbehaves.
- **The approval tool errors instead of saying no** when the daemon goes away mid-wait (`plugin/tools.mjs:62-66`).
- **The side panel reads Claude's private transcript files** (`chat.ts:19-21`). They can change with any Claude Code release.
- **`register.mjs` keeps per-session state in module variables.** `claude plugin validate` also warns about a gating hook without `.catch`.
- **External Codex `build_app` needs an absolute `cwd`** (`tools.mjs:9`, `53`).
- **Claude/Codex parity gaps:**
  - Claude only: idle wake, owner approval through the canvas, headless woken turns, and the transcript side panel.
  - Codex: comments arrive at the next hook or the desktop inbox.
  - Neither agent can trigger a capture through a tool.

## What holds up (verified by reading)
- **Firebase ID tokens:** checked properly (RS256, kid, signature, exp, iat, auth_time, aud, iss, sub) in `packages/cloud/src/identity.ts`.
- **Session cookie:** HMAC, `HttpOnly`, `Secure`, `SameSite=Lax`. It is refused when the secret is unset.
- **CSRF on the API:** mutating `/api/*` with a cookie requires a same-origin `Origin`. The `/c/<id>/sync` and stream-view sockets also require a same-origin `Origin`.
- **Invites:** single use, bound to the verified email, 7 days, stored as hashes. Removal deletes membership, revokes that person's Macs, drops open invites, blocks the join link, and kicks live connections.
- **Mac tokens:** 32 random bytes, stored hashed, one canvas per Mac, revocable. A token stops working when its owner leaves the canvas.
- **Daemon binding:** binds `127.0.0.1` and checks `Host` (stops DNS rebinding). The web preview proxy binds `127.0.0.1` on its own random-port origin, with no daemon API.
- **Paths:** static serving and image routes are safe from path traversal.
- **Remote simulator input:** limited to touches, keys and home. The owner's Mac re-checks level 2 itself (`stream.ts:195`).
- **Owner-only approvals:** a Mac takes `approval.answered` only from its own owner (`approvals.ts:119`), whatever the room says. A host may answer only for its own lanes (`protocol/src/share.ts:120`).
- **Escaping:** emails and link previews escape names and quoted text. There are no `innerHTML` or `dangerouslySetInnerHTML` sinks in the canvas or daemon.
- **Dev login:** gated on `DEV=1`, which is only in the untracked `.dev.vars`.
