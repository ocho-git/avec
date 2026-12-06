# Spike 14: a secure page reaching the local daemon

**Result: fail in Claude's Browser pane; Chrome and Safari need Jip.** Run 29 November 2026. Nothing was sent to avec.dev.

## What was tried

`spikes/14-secure-to-local/server.mjs`: a stand-in for the daemon on `127.0.0.1:4798` that answers any origin, answers private-network and local-network preflights with yes, and logs every request that arrives.

From `https://example.com` in Claude's Browser pane (Chromium 156), six requests: a plain GET, a JSON POST (preflighted), a GET with cookies, the same to `localhost`, an image, and a WebSocket to the daemon.

## Result

| Request | Result |
| --- | --- |
| All four fetches | "Failed to fetch", `net::ERR_BLOCKED_BY_CLIENT`, in 0 to 2 ms |
| Image | Blocked the same way; Chromium also warned "Mixed Content … not upgraded to HTTPS because its URL's host is an IP address" |
| WebSocket | Failed at once |
| Server log | **Nothing arrived** |

`ERR_BLOCKED_BY_CLIENT` is the app refusing, not Chromium: the pane does not let a public page reach this Mac's loopback. That is a sound safety rule and will not change for us.

## What changes in the plan

- **In the Browser pane, "one address" cannot work:** avec.dev there cannot reach the daemon. The pane shows the local canvas (`127.0.0.1`), which spike 12 shows works. That is fine: the pane is on the owner's Mac anyway.
- For the owner's own browser, it rests on Chrome's local-network permission (from what I have read, recent Chrome asks once per site; not verified) and on Safari, which is untested. If either refuses, keep two addresses and make the switch between them one click. Hold your call 3 until Jip's run below.

## Needs Jip (about two minutes per browser)

1. In a terminal in the repo: `node spikes/14-secure-to-local/server.mjs` (binds 127.0.0.1:4798 only; it serves nothing but `{"ok":true}`).
2. **Chrome:** open `https://example.com`, open the console (⌥⌘J), paste:
   ```js
   for (const u of ['http://127.0.0.1:4798/a', 'http://localhost:4798/b']) fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(r => console.log(u, r.status), e => console.log(u, 'failed', e.message))
   ```
   Note: did a permission prompt appear, and what did it say? What did the console print? Did lines `POST /a` and `POST /b` appear in the terminal? If a prompt appeared, allow it and paste again.
3. **Safari:** Settings › Advanced › "Show features for web developers" on; open `https://example.com`, Develop › Show JavaScript Console (⌥⌘C), paste the same line. Same three notes.
4. Stop the server (ctrl+C).
