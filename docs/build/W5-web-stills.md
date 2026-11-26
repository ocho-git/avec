# Scrollable web stills and comment viewports — 25 November 2026

- Capture warms lazy content with a bounded scroll pass, returns to the top, then saves the document up to 16,000 pixels. Captured DOM regions use document coordinates, including elements below the fold. A truncated capture has a visible end marker.
- Frames retain their original image geometry, viewport, recipe and capture metadata. Legacy viewport-only captures are upgraded through the existing small background batches, without removing old images or comments.
- Local web previews scroll without a live iframe or running project server. Only visible and adjacent 1024-pixel image bands are mounted. The initial serialized full-source reconstruction was replaced by direct region reads and bounded priority queues in `W7-web-preview-loading.md`. Ordinary thumbnail widths, canvas visibility culling and the three-live-frame budget remain in use.
- Changing dimensions opens live CSS layout; pausing returns to the captured viewport. A saved image is never stretched to pretend that it reflowed.
- Comments freeze page, exact viewport, scroll, target rectangle and source version at selection. Saved comments also retain an admitted frame reference; cross-subject, mismatched route and mismatched viewport references are rejected. Normal image-retention cleanup preserves referenced images.
- Opening a saved comment restores its original image and scroll. Opening a live comment restores route, dimensions and scroll after configured setup steps. Pins are scoped to their viewport. Both agents receive these fields and an explicit distinction between an exact saved image and a live page's reference snapshot.

Verification:

- Full suite: 466 passing tests. Additional coverage exercises lazy content, below-fold regions, bounded capture, original geometry, admitted saved references and image retention. Root/canvas typechecks and production canvas build pass.
- In-app browser, disposable one-page fixture: scrolled a 3653-pixel saved page; created a saved comment at 1280 × 800 / scroll 800; resized live to 777 × 800 and created a comment at scroll 1567; reopened each and verified restored dimensions, scroll and saved/live mode. The saved image remained visible with the project preview stopped. Only nearby image bands were mounted.
- Real Sudoku test checkout: How to play desktop saved at 1280 × 12832, scrolled to 2160 with three loaded image bands, no live iframe required. Its longer mobile view shows the capture limit. Existing previews refresh in the background.
- No original Sudoku checkout changes, simulator/device interaction, commit, push or deployment.

Boundaries: the 16,000-pixel cap avoids runaway feeds and oversized image exports. Lazy-load warming is best-effort within three seconds; nested scroll containers, video, form changes and arbitrary transient live state require the live page. Shared/native/history image-band delivery remains separate work; their existing tall-still renderer is retained.
