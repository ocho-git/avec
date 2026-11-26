# Organized canvases and Retina web stills

25 November 2026.

## Behavior

- The protocol's pure `screenSections` function provides one ordering to the grid and navigator.
- Web discovery stores main-navigation order, footer/supporting links and breadcrumb/landing-page parent relationships. Route prefixes supply fallback hierarchy. A sitemap discovers pages but its XML order is not presented as product navigation.
- Native organization uses mapped flows, forward transitions (excluding back/dismiss/close actions), then source folders/files. It does not parse arbitrary Swift navigation. Explicit screen `layout` metadata supplies tab/feature intent and overrides inferred order on either platform.
- Parents precede details within a section. Cycles/shared destinations are safe. Existing IDs, state recipes, comments and flows remain intact.
- Screens form pairs within sections. Sections use up to four columns chosen from catalog dimensions. Web variants form rows with viewport columns widest first; native states and flow frames wrap at three columns. Section labels have their own space above screen chrome.
- The navigator shows the same sections and searches section names. All/Changed/Open filtering measures the full known frame set, retaining visible frame positions. Structural map changes or resized viewports can reflow the layout; coordinates are not manually pinned.
- Optional `navigation` and per-screen `layout: {section,sectionOrder,order,parent}` are validated. Old maps remain valid. Discovery preserves existing order/relationships and appends new evidence.
- Web captures use deviceScaleFactor 2. Physical image pixels double per axis; viewport/DOM/comment coordinates remain CSS pixels. The background queue treats 1x stills as pending upgrades while leaving them visible. Resolution upgrades establish a new visual-diff baseline. Exact historical comment references remain unchanged.

## Validation

Protocol tests cover web ordering, explicit overrides, native flows and transition-only maps, cycles and malformed metadata. Canvas tests cover viewport matrices, non-overlap, native wrapping, stable filtered placement and section search. Discovery tests exercise navigation extraction through map persistence and idempotent rediscovery. Real Chromium tests cover Retina pixels, CSS-pixel element positions, long pages and image-band resizing.

Validation passed: 473 tests, root and canvas type checks, production canvas build and diff whitespace checks. In-app browser acceptance verified section headings, section-name search including descendant screens, paired placement and native heading spacing using the disposable Sudoku checkout and existing Zwaailicht saved frames. No native source/map edits, simulator launch or production deployment were performed.

After restarting the local daemons, the real Sudoku queue produced Retina stills: How to play saved 2560 × 25664 pixels for a 1280 × 800 CSS viewport; a mobile profile saved 780 × 6744 pixels for a 390 × 844 CSS viewport. Served image bands retained full source width and 1024 physical-pixel height. Eleven Retina frames were present at the verification point; the remaining catalog continued upgrading in the background. This verifies actual capture and serving, not completion of every page in the catalog.

## Canvas input follow-up

Space takes priority over native still scrolling and saved/live web content for both wheel and pointer panning. The surface captures those events before child handlers and temporarily removes web-frame pointer interception; release or window blur restores interaction. A live page can forward Space from non-editable content through its already validated origin/source/channel bridge, transferring keyboard focus to the canvas. Text fields and focused button/link keyboard activation remain unaffected. Background double-click and the percentage button call the same controller toggle; screen, annotation and comment targets retain their own behavior.

Verified in the in-app browser: ordinary saved-page scroll advanced 180 CSS pixels; Space wheel moved the canvas 180 pixels while retaining that page offset; Space drag moved the canvas 120 × 50 pixels; release restored page scrolling. From a focused live iframe, Space transferred focus to the surface, wheel/drag moved only the canvas, and release restored 100 pixels of live-page scrolling. Background double-click changed 100% to fit (3%) and back to 100%. Canvas typecheck/build, 268 canvas tests and 10 real-browser web integration tests passed. Local daemons were restarted to load the updated live-page bridge without launching a simulator.

## Boundaries

Client-only navigation absent from fetched HTML and semantic groups without route/flow evidence need agent-authored layout metadata. Native automatic ordering is only as complete as its map. Very large catalogs still require zoom/navigation; arrangement does not make every page legible simultaneously. Retina capture has four times the pixel count and increased capture/storage cost; snapshots stay serialized, full-page height remains bounded at 16,000 CSS pixels, and local display uses nearby image bands and smaller overview copies.
