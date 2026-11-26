# Large web catalogs — 25 November 2026

## What changed

- Removed the eight-route starter limit. Next App/Pages Router discovery includes route groups and `src/` layouts. Quiet-source polling appends new static pages to existing maps without changing agent-authored IDs, titles, states or recipes. `app.web.cwd`, `discover: false` and route exclusions support configured monorepos and curated catalogs. Deleted/moved source files are reported, not removed with their comment history.
- The page-count menu reports routes that need concrete example URLs, missing sources, snapshot coverage and persistent per-state failures. Static routes that shadow a dynamic route do not count as examples of that route. Other frameworks, authenticated states, query-dependent pages and content databases still require agent-authored recipes; discovery does not execute application code or invent sample credentials.
- Removed the unbounded visited-iframe cache. Overview pages are lightweight preview images/placeholders using the canvas image-size budget and viewport culling. **Open live** mounts a page; each tab retains at most **three**, replacing the least recently used one. Offscreen retained pages remain mounted within that bound. Pause/reopen reloads the page; resizing preserves the mounted iframe. Multiple tabs each have their own budget.
- Live-frame message listeners and configuration no longer churn on every canvas render. Virtual-frame construction uses an indexed lookup instead of scanning the entire frame list for each state. Controls no longer conflict with canvas pointer capture. Navigator links resolve virtual frames; anchored comment panels reserve room at a zoom's destination instead of cancelling a distant-page jump.
- Automatic snapshot passes cover at most **twelve states**, prioritizing pages opened during the daemon session. Opening a live page requests its mapped snapshot. Full capture is explicit through the page-count menu or `avec capture --web`. One background Chromium capture browser runs across the daemon's projects; pages are isolated and captured sequentially. Each preview publishes immediately and its PNG is released, rather than buffering the entire catalog. Successful same-version captures are reused on retry. A state has a 30-second deadline. Source-tree checks and newer-version cancellation prevent obsolete work continuing through the catalog. Failures survive unrelated successful partial passes and clear when the failed state succeeds.

## Measurements

Single local workflow runs on this Mac, with a repeatable 200-route HTML fixture (`packages/daemon/test/browser-web-scale.ts`), using the in-app browser. These are observed timings, not statistical guarantees, FPS measurements or total browser heap measurements. Other project processes were running; an actual application's cost can be substantially higher.

| Check | Before | After |
| --- | --- | --- |
| Live iframes on a fresh 200-page overview at 7% zoom | 200 | 0 |
| Live iframes after explicitly opening four pages | Unbounded accumulation | 3; first page evicted |
| First saved preview during a full 200-state capture | 103.9 s | 0.393 s |
| Full 200-state capture completed | 125.5 s | 45.6 s |
| Default automatic pass, fresh 200-state catalog | Entire catalog | 12 states in 4.6 s; first in 1.0 s |

The full-capture after measurement preceded the default twelve-state budget; the same progressive capture path remains available through **Capture all pages**. A final browser check verified the bounded default (12/200), on-demand capture of page 190 (13/200), and the explicit full-capture action finishing at 200/200.

The cost of running websites is now bounded independently of the catalog size. Catalog metadata, overview thumbnails and a requested full capture still grow with page count. Framework dev-server compilation/cache memory is outside the iframe budget. This is why a full catalog is not automatically compiled on every source change. No claim of unlimited pages or constant overall memory is made.

## Acceptance

- Full automated suite: **457 tests passed**, including native/runtime/chat regressions, a 300-page route-discovery fixture, a 1,000-activation live-budget test, real Chromium capture/progressive delivery/cancellation/resume, automatic snapshot budgeting, and persistent capture-failure tests. Root/canvas typechecks, canvas production build, skill validation and diff whitespace checks passed. The build retains its existing large-chunk advisory.
- In-app browser: zero overview iframes; search and navigation to distant/uncaptured pages; four live activations capped at three; real button interaction; mobile breakpoint retains the button's state; Pause removes the iframe and reopening resets it; on-demand and full capture coverage; real Sudoku DOM comment selection reports the heading, route and viewport.
- Disposable Sudoku checkout at `tmp/sudokuadaycom-web-test`: **62 pages / 123 states**. Existing Lesson and Print IDs, titles, recipes and comment anchors were preserved. **14 dynamic route patterns** need examples. Full capture saved **121/123** states. `/print/daily` returns 404 for both breakpoints because it requires date/difficulty/paper parameters and available puzzle data; this is displayed as a page-specific setup problem. Backend-dependent pages may render their own data-unavailable UI: a saved screenshot is not proof of functional application readiness.
- Original Sudoku checkout remains unedited. No simulator or physical device was used. Main daemon 4747 and acceptance daemon 4762 run the updated source. Existing native checkout trees matched their recorded versions before restarting, so no native capture was requested.
- No release, deployment, push or new native-chat delivery test was performed. Remote interactive web relay remains outside this work; shared canvases use saved screenshots and comments.

To reproduce: `node packages/daemon/test/browser-web-scale.ts` starts the fixture on 3051 and isolated canvas on 4763. `AVEC_SCALE_PAGES` selects catalog size (up to 1,000); `AVEC_SCALE_CAPTURE_ALL=1` requests a full capture. Use fresh fixture storage when measuring first-capture timing. Stop the fixture process when done.
