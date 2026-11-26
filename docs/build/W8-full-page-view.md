# Viewport and Full page — 25 November 2026

The display switch beside zoom selects the organized viewport grid or a top-aligned horizontal row of complete saved images. Full page is also available in the navigator. It uses the existing screen/section order, keeps each screen's states together, measures the known catalog for stable filtered positions, and retains the source frame's viewport, pinned bands, regions and image metadata unchanged. Native scrolling stills expand; ordinary screenshots keep their captured height.

`full` is a distinct layout identity in the protocol, admission and presence. Background notes, drawings and pasted images therefore do not leak between grid/flows/full layouts. Screen-attached comments continue to refer to the same screens. Project-scoped saved view/camera state restores both display modes independently. The lower zoom bound allows long rows to fit, with fractional percentages below 1%.

Local full-page images use 4096-physical-pixel overview crops and 1024-pixel detail bands, intersecting the canvas viewport plus one adjacent band. Native and historical local stills share this path; shared cloud images retain their existing full-image delivery. Existing decoded pixels stay until a same-band replacement is ready. No iframe is needed to pan through saved pages.

The real browser viewport remains independent of the expanded bitmap height. Live frames use their actual configured dimensions and pause back to the full capture. Below-fold comments store a viewport-relative rectangle plus a restoring scroll offset, while their selection outline remains in document coordinates. Opening a saved comment in Full page mode pans to its document position; Viewport mode restores internal scrolling. The capture-limit notice remains visible at the end of truncated pages.

## Verification

- Full suite passed at 480 tests. A subsequent protocol regression test and focused layout/protocol tests passed; root/canvas typechecks and production canvas build pass.
- In-app browser, disposable Sudoku lane: all 167 frames fit in one top-aligned row; Home expands to 2367 CSS pixels, How to play to 12832, and its capped mobile capture to 16000. Panning over a saved frame moves the canvas with internal scroll remaining zero. Image requests advance to visible bands rather than loading the full source. The selected mode survives reload.
- A test comment near document y=9439 saved the original 1280 × 800 breakpoint with scroll 9039. Reopening in Viewport mode restored an 800-pixel frame at scroll 9039. The test comment was resolved afterward; no agent was tagged.
- Home opened live at exactly 1280 × 800 and paused back to its 2367-pixel saved height.
- Native saved Zwaailicht frames rendered in a top-aligned row, including a 1043-pixel scrolling capture beside ordinary 874-pixel screenshots, with tiled local images and no inner scrolling. Restored that project's Viewport preference afterward.
- No native build, simulator/device interaction, original testbed source edits, commit, push or deployment.

The saved capture is the maximum available height: this mode cannot recover content beyond the existing 16000-CSS-pixel web capture cap or invent uncaptured native content. Newly introduced layout identity requires updated clients/server for shared annotations and presence; this change is running locally, not deployed to avec.dev.

## Tile seam correction

At fractional zoom, abutting image edges exposed the dark background through browser antialiasing. Both expanded and viewport-band renderers now include matching source-pixel gutters, sized to cover at least two displayed device pixels and quantized for cache reuse. Crop and display coordinates expand together; content is not stretched and comment positions do not move. Crops remain bounded by the original image. Verified the previously visible Home-page seams disappeared in the in-app browser at 28%, 63% and 100%; focused image-band tests, canvas typecheck and production build pass.

## Trackpad gesture correction

The surface's capture handler still excluded every `.web-frame-preview`, including expanded pages. Their wheel events escaped without `preventDefault`, allowing browser history swipes. Expanded saved pages now take both wheel axes and plain drag through the canvas handler. Contained previews retain vertical scrolling; horizontal/Shift-wheel pans the canvas. Handled wheel events are cancelled and stopped before child handlers. Root/surface/expanded previews disable overscroll navigation. Comment-picking targets retain their pointer handling; live iframe interaction and Space handoff stay separate.

In-app browser verification: over a full-page saved screen, a -180 horizontal wheel delta moved the canvas +180 pixels, a vertical 120 delta moved it -120, and dragging moved it +50/+40 with internal scroll remaining zero. In Viewport mode, vertical 120 scrolled the page to 120 without moving its frame; horizontal -180 moved the canvas +180 while preserving that inner scroll. The URL remained on the canvas. Native macOS back-swipe animation itself is not synthesized by the wheel test. Canvas typecheck/build and 16 viewport/layout tests pass.
