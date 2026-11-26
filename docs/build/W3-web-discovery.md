# Concrete web pages and data — 25 November 2026

## Implementation

`web-catalog.ts` reads a running project's sitemap/indexes and internal navigation, Next's prerender manifest and the agent-maintained `.avec/pages.json`. It does not evaluate arbitrary route modules to invoke `generateStaticParams`. Agents can derive their catalog from that function's data sources, content collections, enums and read-only backend results. A concrete URL is still needed by the browser, but the person no longer has to supply it.

Catalog paths are normalized and deduplicated; query variants become named desktop/mobile states under their page. Additive merges preserve existing IDs, titles, recipes, history and comment anchors. Both agents use the same catalog and updated web skill. Existing maps, native runtimes, explicitly disabled discovery, excluded routes and monorepo cwd remain supported. Agent catalogs also support client routers that filesystem discovery cannot infer.

Runtime discovery runs at start, after quiet source changes and on **Discover pages** / `avec web discover`. It visits at most eight sitemap documents and 24 public navigation pages in a pass, with response-size/time bounds, a 5,000-result cap, cancellation and progress/status. Only URLs matching the application's known routes are accepted from runtime discovery. It never follows external redirects or automatically visits token, action, email or admin links. Missing/private families remain visible with an actionable reason. A scan limit is explicitly reported. There is no claim that one example exhausts a dynamic database or that every UI combination is enumerated.

Optional catalog `checks` make read-only GETs and require HTTP 200 plus expected response content. Results appear separately from the server connection and snapshot counts, including in `avec doctor`. Discovery disabled does not disable explicitly configured data checks. These are targeted data checks, not complete application tests. Server attachment now checks the listening socket instead of treating a slow/data-dependent homepage as an absent server.

A slow state can declare `web.timeoutMs` (1–120 seconds, default 30). Readiness-configured captures wait for DOM content plus the specified selector, avoiding unrelated load events. The normal live-page and automatic snapshot budgets from W2 remain unchanged.

## Sudoku test setup

Only `tmp/sudokuadaycom-web-test` was changed; the original Sudoku checkout was left untouched. The clone was already current with its upstream before editing.

- The empty local emulations were replaced with explicit remote **staging** bindings for `WEBSITE_DB`, `WEBSITE_CONTROL_DB` and `WEBSITE_OBJECTS`. No production settings, database records or credentials were changed. No secrets were copied into the map/catalog.
- The server runs on `127.0.0.1:3047` using a normal Node 24 runtime. Reproduce from the test checkout: `npm exec --yes --package=node@24 -- node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 3047 --webpack`. Older/runtime experiments encountered local-adapter errors; the app-bundled Node runtime could not load native CSS/SWC modules and is not used. No claim of a generally isolated Node-version root cause is made.
- `node spikes/8-web-project/catalog.mjs` reproducibly derives the content catalog, named leaderboard views, current available puzzle and real public profile/replay examples from the project and running backend. It repairs the required print query parameters, preserves existing map identities, and identifies `/sudoku-strategies/[slug]` as a legacy redirect to canonical strategies.
- The print page has a 60-second capture allowance and a precise fonts/grid readiness selector. Its first render was observed around 16 seconds; backend/compilation times vary.
- The catalog contains **201 distinct page paths / 427 breakpoint and query states**, including all 36 strategy guides, 15 configured country hubs, five leaderboard kinds, country/continent views, blog articles, variants, challenge days, puzzle/profile/replay examples and print pages. These counts describe mapped coverage, not 427 independently verified states or all public player records.
- Four route families remain deliberately pending: the authenticated admin email preview and the three email token flows. Discovery does not invent working account tokens, perform real confirmation/unsubscription actions or manufacture authentication.

Cloudflare's supported remote bindings are described in [its documentation](https://developers.cloudflare.com/changelog/post/2025-09-16-remote-bindings-ga/); the installed Wrangler types confirm `getPlatformProxy` enables remote bindings by default when explicitly configured on the binding.

## Validation

- Full automated suite: **461 passing tests**. Root and canvas typechecks, production canvas build and whitespace checks passed. Subsequent focused checks cover the final discovery-disabled/data-check behavior. Existing large-chunk build advisory remains.
- Regression cases include sitemap indexes, relative and external links, dynamic pages, built manifests, named query states, authored-recipe preservation, idempotence, malformed catalogs, action/token exclusion, bounded navigation, cancellation, capture timeout validation and attachment to a listening server with a stalled homepage.
- In-app browser: a discovered X-Wing page renders inside the actual Avec iframe; clicking the site's Leaderboards navigation renders a populated ranking table from Cloudflare in that frame. After the final restart, Home also rendered the November 25 playable puzzle and populated rankings inside Avec. All three application-data checks show Ready. No simulated success data was inserted.
- The 19 affected snapshot states succeeded on retry, including the daily print page; final capture status is Ready with zero recorded failures. This is targeted capture acceptance, not a full capture of all 427 states.
- Main daemon 4747 and isolated acceptance canvas 4762 run the updated implementation. The real native app trees were checked unchanged before restarting; no simulator/device was used.
- No commit, push or deployment. Shared interactive web relay remains separate work.
