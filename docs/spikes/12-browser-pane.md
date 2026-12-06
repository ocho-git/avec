# Spike 12: the canvas in the app's Browser pane

**Result: pass for the pane; the plugin opening it by itself needs Jip.** Run 29 November 2026 from a desktop Code session, against a throwaway daemon on port 4799.

## What was tried

From this desktop session (the Browser pane's own tools, as Claude in a chat would call them):

1. `preview_start` with the daemon's origin `http://127.0.0.1:4799/` (a 403 page, as expected without the cookie).
2. Navigate to the owner link `/open?key=…&to=/?local`.
3. Read the page, reload, read again.

## Result

| What | Result |
| --- | --- |
| The pane is a frame? | No: `window.top === window`. The daemon's `frame-ancestors 'none'` and `X-Frame-Options: DENY` do not get in the way |
| The owner link | Worked: the 303 set the `SameSite=Strict` cookie and the canvas loaded ("Projects · Avec", the empty local list) |
| After a reload | Still signed in: the pane keeps cookies |
| Engine | Chromium 156 inside Claude ("Claude/7.37095.0"); `isSecureContext` is true on `http://127.0.0.1` |
| A launch.json | Not needed: `preview_start` takes a URL directly |

There is no `$` call that opens the pane. Two ways a plugin can get the canvas there:

- **Claude opens it.** The note asks Claude to call `preview_start` with the link. This spike is exactly that, so it works.
- **The plugin calls the tool itself:** `$.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url })`. Written as `/s12-open` in `spikes/12-browser-pane/`; validates; not tried, because a mod cannot be loaded into this session without the session's own mods folder.

## What changes in the plan

- The pane works for the canvas. Keep the daemon's framing headers.
- **The key in the URL is visible to Claude** in this flow (the tool call carries the link). That is one more reason for the one-time owner link (Phase 0, item 6): a code that works once for a minute is harmless in a transcript; the key is not.
- In the terminal there is no pane: open the browser as today.

## Needs Jip (two minutes)

1. Add `"CLAUDE_CODE_PLUGIN_DIRS": "<repo>/spikes/12-browser-pane"` to the `env` block of `~/.claude/settings.json`, reopen Claude, start a Code session, type `/s12-open http://127.0.0.1:4747/`. Check: does the Browser pane open on your daemon's page (it will say you are not the owner; that is fine)? Copy the line `/s12-open` prints. Remove the `env` line afterwards.
