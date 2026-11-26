# Claude and Codex in Avec

Implementation plan, 24 November 2026. Based on the read-only code and upstream protocol investigation in this chat.

## Outcome

Claude and Codex can both participate in a lane. At Jip's request, a lane can now link to an existing Codex desktop chat: comments go to that chat's persistent inbox, and the right panel opens the app instead of owning another session. Unlinked lanes retain the managed sidebar conversation described in the original plan below. Existing Claude hooks and conversations keep working. Private chat traffic stays outside the shared canvas log. Canvas comments remain explicitly addressed requests with short replies and before/after pictures.

## Original plan (before desktop routing)

1. **Runtime and contract.** Pin Codex 0.169.1, generate the protocol types used by the adapter, and prove initialization, model discovery and history without touching an existing chat. Add a request/notification transport with timeouts, process cleanup and typed server requests.
2. **Sessions and lifecycle.** Give each provider a persistent conversation binding. Extract shared turn start/change/end handling from Claude hook parsing. Route comments, replies, wake state and build feedback by provider/session. Recover interrupted sessions and keep Git authoritative.
3. **Codex driver.** Start/resume threads, queue prompts, stream safe chat items, interrupt/steer, handle owner approvals and user questions, provide the Avec MCP tools, and retain history across daemon restarts. Serialize managed edits to a shared checkout.
4. **Chat transport.** Add provider-specific subscriptions and private chat actions to the local daemon and shared room. Validate and authorize on both sides. Support updates to existing streamed items and reconnect without duplicating prompts. Retain legacy messages for older clients.
5. **Panel.** Separate Claude and Codex circles in the top bar, one conversation visible at a time, independent drafts and scroll positions, streaming replies, status, stop, questions and approval cards. The selected circle determines the destination. Both providers use the same chat composer.
6. **Attached sessions and setup.** Add a Codex plugin manifest and command hooks, reuse canvas-ready, report hook trust/runtime/account problems clearly, and expose CLI setup/diagnostics. External idle Codex sessions receive queued comments at their next hook opportunity; do not try to steal a desktop-owned thread.
7. **Capture and verification.** Queue captures arriving during an existing capture. Test routing, privacy, recovery, malformed events, approval ownership, streaming and process cleanup. Exercise the panel in the in-app browser against an isolated daemon, then run the repository checks and document remaining measured limitations.

## Boundaries

- No production deployment or restart of the user's existing daemon is needed to implement and verify this change.
- Tests use isolated data folders and throwaway repositories, not the zwaailicht or Sudoku projects.
- Simultaneous implementation in different worktrees continues to use Avec's takes machinery. Managed conversations sharing a checkout run editing turns serially; attached external processes cannot be locked by Avec.
- Desktop chat takeover is not promised: Codex rejects a second writer. A plugin connects external sessions; the native panel owns its own persistent thread.
- App-server request and item payloads stay on the Mac. Only explicitly permitted, filtered messages cross the room.

## Progress

- [x] Runtime and generated contract
- [x] Provider-aware sessions and lifecycle
- [x] Codex driver
- [x] Local and shared chat transport
- [x] Two-provider panel and browser verification
- [x] Plugin, CLI setup and diagnostics
- [x] Recovery, capture scheduling and regression checks

## Verification

- `npm test`: 419 tests passed. New coverage includes two-provider comment delivery, permission revocation, owner-only approvals (including forged question answers), MCP approvals, questions, idempotent sends, native-thread resume, orphan-turn recovery, cancellation, shared-checkout serialization, streaming upserts, private message parsing, malformed JSONL, process cleanup and the command-hook bridge.
- Root, canvas and Cloudflare TypeScript checks passed. The production canvas build passed (Vite reports its large-chunk advisory).
- Actual pinned Codex 0.169.1: initialization, existing ChatGPT login, model discovery, native thread creation, streamed response, owner approval of an Avec MCP call, tool result, daemon restart and native thread resume verified. After restart, Codex correctly recalled the prior tool error without receiving that error again in the prompt.
- In-app browser: the initial Claude/Codex/Both views, independent drafts, streaming, steering, approval denial, a multiple-choice question, stop and queued-message cancellation, page reload and daemon reconnect verified. All work used disposable repositories and separate daemon ports 4758/4759. The fake runtime is explicitly labelled Test Codex; the live test used the owner's existing login. The visual check also found and fixed existing image-ref cleanup that blanked mounted stills during React development reattachment.
- Actual local Cloudflare Durable Object, under `wrangler dev --local` with isolated storage: authenticated command routing, targeted chat delivery, command acknowledgements, private traffic absent from the log, and access revocation passed. Reproduce with `node packages/cloud/test/manual-conversations.ts` against the documented local configuration.
- `plugin/read` on the pinned runtime recognizes all three Codex hooks, `avec:canvas-ready`, and the `avec` MCP server. **Use the compatibility manifest:** this release's loader skips hooks in the portable root-manifest format, despite newer documentation describing that format. The measured `.codex-plugin/plugin.json` layout avoids that mismatch.

## Implementation

- `daemon/src/codex/rpc.ts`: owned stdio process, bounded JSONL, bidirectional request dispatch, timeouts and cleanup. Generated types are copied from the exact installed binary by `daemon/scripts/codex-types.mjs`. Takes use the pinned CLI too.
- `daemon/src/conversations.ts`: per-lane native Codex thread, durable private history and request receipts in local SQLite metadata, resumable runtime, a serialized checkout queue, explicit questions/approvals, idle shutdown, and lane-scoped MCP credentials. Accepted prompts are recorded before running. Uncertain work after a crash is marked failed for review, never automatically replayed.
- `daemon/src/lanes.ts`: provider-aware sessions and actors; separate comment delivery receipts per provider; follow-up replies stay assigned to each addressed provider. Claude transcript paths are bound by hooks, so an unrelated transcript's modified time cannot replace the selected conversation.
- `protocol/src/conversation.ts` and `wire.ts`: validated private messages alongside the legacy chat protocol. Local daemon and hosting Mac enforce permissions independently of the room. The room rechecks permission on delivery and removes revoked subscriptions.
- `canvas/src/ui/ConversationsPanel.tsx`: separate, mounted composers and histories, provider selection through the top-bar circles. The initial tabs and Both view were removed at Jip’s request; Claude and Codex now share `ChatComposer.tsx`, including dictation. Same-id streamed messages replace prior text. Rendering retains the existing safe text renderer.
- Capture jobs coalesce pending requests and share the managed checkout queue; preview and flow captures keep the version selected when their capture begins. Build feedback is addressed to the provider that caused it.

The revised circle navigation and shared composer passed 259 canvas tests, TypeScript and the production build. Browser verification confirmed switching and independent drafts without provider tabs.

## Setup and boundaries

Build the updated canvas and restart Avec when ready to use the change. The implementation task did not restart the existing daemon or deploy the shared Worker. Shared canvases need both the updated Worker and the hosting daemon.

`avec doctor` checks runtime/login/model availability. `avec codex login` handles login through Codex. `avec setup codex` installs the local marketplace plugin; the owner must review and trust its hooks in Codex, then open a new chat. No existing user plugin configuration or hook trust was changed during implementation.

The Codex panel owns its native thread; it does not embed the proprietary desktop UI or take over another app's active writer. It retains the latest 300 safe chat items locally, while Codex retains the full native conversation context. External Codex hooks connect that external session to canvas comments and version snapshots; they do not give it Claude's async idle wake mechanism. Comments arrive at the next supported hook opportunity. Claude's existing chat/wake path remains in place.

Arbitrary MCP sign-in URLs and custom elicitation forms are declined with a setup explanation; command, file, permission and MCP-tool approval requests, plus normal Codex questions, have dedicated handling. Only the owner can approve. Additional permissions are granted for the current turn, never persistently from an approval card.

Managed turns and automatic captures are serialized. External terminals can still edit the same checkout independently; Avec cannot lock those processes. No new iOS simulator capture or external trusted desktop-hook execution was run in the user's real projects. The build-tool smoke test intentionally reached the no-simulator response in a disposable lane.

## Cold-start comment fix

An owner’s first `@codex` canvas comment previously stayed queued until a panel message or explicit wake had opened the runtime. Comment delivery now starts managed Codex for people with process-start permission and recovers undelivered eligible comments after the daemon HTTP listener starts. Prompt-only editors still cannot start a sleeping process; an owner wake or approval can release their waiting work. Existing delivery receipts prevent replay. The circle and panel distinguish a live runtime from one that is ready to start.

Regression verification: 423 tests passed, root/canvas TypeScript and the canvas build passed. The original local comment `cm_5qCr5jC21JkQMWhA` was delivered after restart, and real Codex began the requested task and presented its first command approval in the browser. Tool approval remains the owner’s decision.

## Native desktop plugin connection

The first desktop connection test found the installed skill but no MCP tools. Desktop logs and a pinned-runtime reproduction showed MCP initialization failing: Codex 0.169.1's compatibility manifest loader does not expand `${PLUGIN_ROOT}` in MCP arguments. It does resolve a relative MCP `cwd` against the plugin installation. Version 0.2.1 therefore launches `node bin/tools.mjs` with `cwd: "."`. Keep the compatibility manifest because this version's portable manifest does not load our hooks.

External Codex `build_app` now requires the app checkout's absolute `cwd`; the MCP process's own cwd is the plugin directory. Managed Codex and Claude retain their existing working-directory fallback and lane-token checks.

Verified on 24 November: installed 0.2.1 through `avec setup codex`; pinned Codex reports all three MCP tools with no startup error. A read-only ephemeral app-server session successfully called `read_comment_context` for `th_PLIJstjYVRHSe6ND` and retrieved the original text-colour request. Four focused plugin/hook/RPC tests and root TypeScript passed. The in-app browser still shows the original canvas comment. The existing desktop chat must reload its MCP connection; an actual model tool call in that chat and automatic idle desktop delivery remain unverified. No Zwaailicht source was edited and no canvas reply was posted during this test.

## Linked desktop delivery (24 November, supersedes the earlier delivery limitation)

The lane owner can now choose **Link Codex chat** under the Codex circle and paste a native chat link or UUID. Avec reads that chat's metadata through the pinned app server, verifies its canonical working directory matches the lane, and stores the binding privately on this Mac. It never resumes the desktop chat in another app server. **Use sidebar chat instead** explicitly removes the binding; an active sidebar turn must first be stopped.

`codex/desktop.ts` invokes pinned `codex queue --thread … --message …` with argument arrays. The desktop app consumes that persistent inbox itself, including while idle. Do not add `--resume`: that option targets a CLI daemon or remote server, not the desktop app. A live test showed queue delivery working even when that option warned no local CLI daemon existed.

`Conversations` routes linked comments into that inbox and blocks managed sends/wakes/new chats for the linked lane. `Lanes` prevents hooks from any chat from claiming comments while this route is selected. Existing author permissions, held comments, released threads, per-provider receipts and follow-up rules still apply. Delivery is logged only after Codex acknowledges its queue. Intent and acknowledgement are persisted separately: interrupted/uncertain sends stop for owner review instead of being automatically replayed or falling back to the sidebar. Explicit retries also have durable command receipts. Closing Codex does not make Avec start another writer; keep the app open for delivery. Closed-app reopening has not been measured.

The panel shows the linked chat's title and **Open in Codex**. The circle, comment composer and comment status identify the desktop destination. Linked chats do not show stale sidebar history or its composer. The current lane's private status stays subscribed even when its panel is closed.

Live verification used the existing native chat `01a20f29-a56e-71d3-b158-b4d105843159` (title “Respond to greeting”) in the Zwaailicht checkout:

- The original pending “pls fix” comment was delivered to that chat (local sequence 732). The desktop chat completed the text-colour request, reported successful app and preview-host builds, and posted its one-line result to the original canvas comment (sequence 736).
- In the in-app browser, a labelled reply-only test created `th_6aFz5iIRtJwB1ptB`. The daemon delivered it to the same native chat (sequence 735); that chat called `read_comment_context` and `reply_to_comment` and posted “Desktop round-trip verified” (sequence 737). No manual message forwarding or sidebar runtime was used.
- Unlinked and relinked through the browser controls, restarted the real Avec daemon, then posted an untagged follow-up in that test thread. The idle native chat received it automatically and posted “Desktop follow-up verified”.
- No managed `turn.started` event appeared during these deliveries. Unit coverage verifies no managed runtime opens, no competing hook consumes the comments, permissions and checkout validation, restart persistence, and no automatic replay of uncertain deliveries. The final full suite passed all 429 tests; the focused conversation/protocol run passed all 22 tests. Root/canvas TypeScript and the canvas production build passed.

The real local daemon is running with Zwaailicht linked to the above chat. The shared Worker has not been redeployed; shared clients need the updated protocol/UI for link controls. Native desktop lifecycle hooks did not emit turn events in this live test, so automatic before/after captures from desktop turns remain a separate open item; comment delivery and replies are verified independently of hook trust.

## Desktop capture diagnosis (24 November)

The completed text-colour edit did not refresh the canvas because no native lifecycle events reached Avec. `hooks/list` found the installed plugin's three hooks enabled but untrusted. After Jip explicitly approved trusting those three hooks, their current hashes were saved through Codex's supported `config/batchWrite` API (`hooks.state`, upsert, `reloadUserConfig: true`). A fresh pinned-runtime inventory reports all three trusted, with no warnings or errors. No global trust bypass was enabled.

The already-loaded desktop chat still emitted no Avec turn events in two read-only checks, one delivered through the persistent inbox and one through the desktop chat tool. The config reload happened in the control app-server process; reloading the desktop app and retesting actual hook execution remains necessary. Trust alone is not evidence of automatic capture working.

A manual recapture refreshed Siren/matches to version 21. The in-app browser visually confirmed black primary text and grey secondary text on the canvas. That proves the source fix and capture path independently of the remaining native-hook reload issue. The full capture finished with 49 stills in 359 seconds; the live `siren-check` flow could not find `Siren.matchRow.*` at step 4. The preview state itself captured successfully.

## Readable desktop messages

Desktop deliveries now lead with the project and screen/state display names, the commenter's name and quoted message, and a named link back to the discussion. Follow-ups repeat the original permitted request for context; pending comments in the same discussion share one block. Internal thread IDs stay in the link rather than the heading. A single footer retains the tool workflow, the boundary around untrusted comments, and asks for a plain-language outcome in the Codex chat as well as the canvas reply. Existing chat history is unchanged.

The 20 conversation tests and root TypeScript check pass. Coverage includes multiline quoting, grouped discussions, preserving the original request on follow-up, permission-filtered context and local links using the configured daemon port. After restarting the local daemon, an in-app-browser follow-up reached the existing desktop chat with the new format and correctly invoked `read_comment_context` using the ID from its link.

## Shared native-chat workflow (25 November)

Plugin 0.3.0 adds Claude Code's native session mod alongside the existing Codex desktop inbox. `/avec-connect` selects the Claude chat explicitly; `/avec-resume` releases paused canvas delivery. The mod submits readable prompts when the chat can accept them and reports turn lifecycle without copying private conversation text. Native bindings suppress legacy hook/long-poll comment delivery, avoiding two competing consumers. The Claude and Codex circles now show the same native-chat status and pause/resume controls.

A durable per-checkout queue groups brief bursts (500 ms, up to ten comments), waits for exact replies before delivering the next batch, and serializes canvas work across providers. `read_comment_context` returns a receipt for the comments actually read; `reply_to_comment` records exactly those IDs and is idempotent across retries. A later comment cannot be silently cleared by an earlier reply. Unknown delivery outcomes require review; stopping or pausing does not claim to retract messages already accepted by an agent app. Direct chat commands remain outside Avec's lock: use worktrees for simultaneous edits.

Setup now provides `setup`, `connect`, `context`, `reply`, `pause`, `resume` and structured `doctor` diagnostics. Codex setup links the current `CODEX_THREAD_ID` when available. The CLI bridge works before newly installed MCP tools load. Claude supports the user-entered `/reload-plugins` command; existing app instances may still require a new chat for MCP discovery, and host trust is never bypassed. The landing page now offers one setup prompt, with the complete workflow and boundaries in `docs/USING-AVEC.md`.

The release packager produces a versioned macOS archive with the prebuilt canvas, pinned Codex runtime, production dependencies and checksum-verified upstream Node. Node is also inside the plugin copy, so cache installation does not reintroduce a system-Node dependency. The installer checks its checksum and architecture, supports repeat installation and atomically switches the current release. No archive or installer has been published to avec.dev.

Quiet Git changes now produce unattributed versions even when lifecycle hooks are unavailable. Known running turns continue to own their version until they end. Capture checks its source tree before publishing pictures, preserves the previous pictures on failure, and reports screen refresh separately from comment completion. Missing Stop events after a known start can still hold a running turn; this fallback is not a universal hook recovery mechanism. Shared rooms advertise status support so an older deployed Worker continues receiving existing operations without rejecting new status types.

Validation used disposable local daemons and the in-app browser. Claude Code received tagged and untagged comments in one native chat, read their context and posted receipt-backed replies; pause/resume worked through the browser. A final native-only follow-up completed after disabling the competing legacy wake route. Codex received two rapid comments together in its existing desktop chat, accepted a direct-chat correction, and posted one receipt-backed result covering both. These tests explicitly prohibited edits, builds and captures. The install smoke test exposed and fixed Homebrew's dynamically linked Node dependency; the packaged runtime now runs independently. No testbed source was edited.

Acceptance boundaries: native Claude Code terminal delivery was exercised, but Claude Desktop reload behavior was not. Quiet-source detection and capture tree guards have regression tests; no simulator capture was launched during this implementation. Public distribution and shared Worker deployment remain separate release steps. Existing user plugin installations have not been silently replaced or retrusted.

Final checks: all 438 tests passed; root, canvas and cloud TypeScript checks and the production canvas build passed. A fresh archive installation and repeat installation passed. With PATH restricted to `/usr/bin:/bin`, both the installed CLI and the packaged plugin's MCP initialization/tool listing worked. The archive is `output/releases/avec-0.3.0-darwin-arm64.tar.gz`, with its adjacent checksum. The existing daemon on port 4747 was left running; integration acceptance used isolated ports 4758 and 4759, which were stopped afterward.
