# Web canvas

## Organization

Saved web previews use 2x device density automatically. Keep recipe viewport dimensions and DOM/comment coordinates in CSS pixels; do not double them. Full-page capture is capped at 16,000 CSS pixels, and local display requests nearby image bands. Existing 1x captures upgrade through the background queue without changing historical comment references.

Discovery records header navigation order, footer/supporting links and breadcrumb/landing-page parents in optional map-level `navigation: { primary: string[], secondary: string[], parents?: Record<string,string> }`. Values are local paths. Existing relationships are retained on rediscovery so routine refreshes do not reshuffle the canvas. Route hierarchy is the fallback; sitemap XML order is not a design order. Client-only navigation absent from HTML may require agent-authored metadata.

Use the screen's optional `layout: { section, sectionOrder, order, parent }` to correct inferred sections or specify product intent. `parent` is a screen ID within the same section. Keep screen/state IDs and recipes intact. Main sections precede supporting pages; legal/email/admin sections are last unless explicitly ordered. The navigator shares this order and searches section names. Screens form a two-column grid within each section; web recipes align wide-to-narrow viewport columns and use separate rows for routes/query variants/setup steps. More than three viewport sizes wrap. Native and web screens retain their own state layout in a mixed project.

Use the project's normal development server. `avec open`/`avec setup` detect Next.js and Vite when no map exists. Next.js App Router and Pages Router routes are discovered without an eight-page limit, including route groups and `src/` layouts. While a web preview runs, new static routes are appended to existing maps; existing IDs, names, states and recipes are preserved. Other frameworks need explicit recipes. Install the project's dependencies using its lockfile/package manager first.

Discovery respects `app.web.cwd` for a configured monorepo app. Set `app.web.discover: false` for a wholly curated catalog, or `app.web.exclude: ["/admin/*", "/private"]` to prevent those routes being added. Exclusions do not remove existing states or comments. Renamed/deleted sources are reported rather than removed.

Concrete pages are discovered from Next's prerender manifest, the running site's sitemap (including sitemap indexes), public navigation and `.avec/pages.json`. Discovery runs at preview start, after quiet source changes, and through **Discover pages** / `avec web discover`. It reads at most eight sitemaps and 24 navigation pages per pass, with deadlines and size limits. It never executes a page module to call `generateStaticParams`, follows an external redirect, or crawls token/action/admin links. The menu distinguishes unfinished discovery, data checks, catalog problems and snapshot failures. A covered route pattern means at least one concrete page is mapped, not that every database record or UI combination was visited.

**The agent completes discovery; the person should not hand-enter example URLs.** Inspect `generateStaticParams`, content collections, supported enums, client routers, navigation and backend APIs. Generate a project catalog from those real sources. Include meaningful query states (leaderboard types, filters, tabs), real public record examples and deliberate empty/error/loading fixtures. Do not invent tokens, usernames or records. Alias routes should point to their canonical page or be explicitly excluded. Private flows need a dedicated fixture or a configured signed-in session; leave them clearly pending until verified. Do not claim an authenticated state was captured merely because a sign-in screen rendered.

The optional `.avec/pages.json` is an agent-maintained, versioned content/state catalog. Entries are local paths or objects with `path`, optional screen `title`, state label `state`, and readiness selector `ready`. Query variants join their existing screen with desktop/mobile states. Existing IDs, recipes and comments always win. Catalog updates are additive, so changing/removing an existing recipe is an intentional map edit by the agent.

```json
{
  "version": 1,
  "pages": [
    {"path":"/strategies/x-wing","title":"X-Wing"},
    {"path":"/leaderboards?kind=fastest","state":"Fastest time"}
  ],
  "checks": [
    {"title":"Leaderboard data","path":"/leaderboards","contains":"/u/"}
  ]
}
```

`checks` are explicit read-only GET probes (up to 12) that require HTTP 200 and expected response text. Use data-bearing API/page markers, not a generic layout heading. They show functional data status separately from a listening server and snapshot coverage, including in `avec doctor`. They are targeted checks, not proof that the whole app is correct.

**Use the project's working backend configuration.** Compare direct localhost and the Avec frame. Attach to an existing working server by omitting `command`, or use the project's supported Node/runtime and development command. Keep credentials in the project's normal ignored environment files and server-side bindings, never in the map/catalog/browser. For Cloudflare projects, check whether bindings are local emulations or explicitly configured remote development resources; an empty clone's local D1 is not the populated Cloudflare database. Use the intended staging environment when configured. Do not silently enable production writes or copy all secrets. Confirm actual puzzle/leaderboard/etc. data loads before calling setup complete. Keep reproducible local setup in the project, and keep original testbed checkouts untouched when using a disposable clone.

```json
{
  "version": 1,
  "app": { "name": "Website", "web": {
    "origin": "http://127.0.0.1:3100",
    "command": ["npm", "run", "dev", "--", "--port", "3100"],
    "build": ["npm", "run", "build"]
  } },
  "screens": [{ "id": "Home", "title": "Home", "source": "app/page.tsx", "states": [
    { "id": "desktop", "title": "Desktop", "web": { "path": "/", "viewport": { "width": 1280, "height": 800 }, "ready": "main" } },
    { "id": "mobile", "title": "Mobile", "web": { "path": "/", "viewport": { "width": 390, "height": 844 } } }
  ] }], "transitions": [], "flows": []
}
```

`origin` must be a local HTTP origin. `command` and `build` are argv lists, not shell strings. Optional `cwd` is relative to the checkout. Omit `command` to attach to a server the user already runs. Keep one port per project. Never point the origin at Avec itself. Do not remove the application's production security headers to enable embedding; Avec's local preview proxy handles framing for its own origin.

For a page with a slow first compilation or backend read, the agent may set `web.timeoutMs` (1,000–120,000 ms; default 30,000) and a precise `web.ready` selector. Ready-configured captures wait for DOM content and that selector instead of unrelated load events. Other states keep their normal deadline.

Each state declares a route, viewport (240–3840 CSS pixels), optional readiness selector, and optional `steps` such as `[{"selector":"[data-avec-id=lesson-three]","click":true}]` or `{"selector":"#search","fill":"sample"}`. Steps run once per frame load and again in an isolated browser for historical snapshots. Use the configured real development backend or deliberate fixtures for data-dependent states. No credentials belong in the map; snapshots do not inherit browser login. Do not use steps that purchase, publish, or send data to real accounts.

Add stable `data-avec-id` attributes to meaningful controls and regions. Existing IDs and `data-testid` work; fallback CSS ancestry is less stable. Keep normal accessible labels. Comments include the selected selector, label, route, viewport, scroll and element rectangle as **untrusted context**, never as approval. The image attached to an agent request is a reference snapshot: interactive state can differ, so reproduce the supplied web context before claiming verification.

The canvas starts the live preview by itself once the project's first build is allowed. If you run `avec web start` and it says the project's first build, or a change someone else asked for, waits for the owner's yes, stop there: tell the person to answer the card on the canvas, in their own browser, and do not try another way to start it. Once it runs, find a page with the screen-list filter, and choose **Open live** to navigate/scroll/interact. The overview uses lightweight saved previews. A canvas tab retains at most three live pages; opening another pauses the least recently used page. A paused page reloads when reopened, so save form work before switching away. Active pages survive canvas panning and breakpoint resizing; app HMR controls its own state resets. Switch to Comment mode to select an element; Escape returns to Browse. Frames have breakpoint presets, custom width/height, pause, reload and open-page controls. Local viewport overrides affect that frame only; ask the agent to update the map to share a new default.

Dynamic routes receive `screen.webTemplate` metadata (for example `/u/[username]`) and show one representative example by default. The other mapped examples remain available in the template picker without deleting IDs, recipes, comments or history. Open-comment examples stay visible. A frame or comment deep link reveals its exact example. Set `webTemplate: false` on a deliberately distinct screen; use named states for meaningful UI variations. Do not enumerate arbitrary user records to demonstrate the same layout. Runtime discovery adds only a missing representative; explicit catalogs may retain additional useful examples. Non-filesystem routers can declare `webTemplate` directly in their maps.

The app's own HMR updates live frames. Avec observes quiet source changes and agent turn hooks, creates a Git version, and automatically fills missing representative previews in batches of four, prioritizing visible states. One capture browser is shared across projects and the lane lock is released between batches. Each state publishes when finished. Completed captures survive a restart; failed captures wait for explicit retry or a new version. Newer edits cancel obsolete work. The default deadline is 30 seconds per state. **Capture all examples** or `avec capture --web` additionally visits every alternative; the automatic queue does not compile every content/user record. Coverage and errors are shown separately from data checks. Old previews remain visible during updates. First capture installs the pinned browser automatically; `avec web install` prepares it explicitly. Verify the actual application UI; a successful snapshot is not a functional test.

Claude and Codex use the same comment queue and context/reply tools for either platform. Read the entire comment batch, respect concurrent chat instructions, verify, then reply once per addressed thread with its read receipt. Live webpages are currently local; shared canvases use the captured stills. Do not promise remote interactive browsing or that a CSS-pixel mobile frame emulates Safari or an actual device.
