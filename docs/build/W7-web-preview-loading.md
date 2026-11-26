# Faster local web previews — 25 November 2026

## Changes

- Stored screenshots already consist of 64 × 64 tiles. Region reads now decode only intersecting storage tiles; image dimensions come from metadata without reconstructing the screenshot. Both viewport crops and 1024-pixel detail bands use this path.
- Below the interactive zoom threshold, each visible web frame requests one 160–320-pixel-wide crop of its current viewport. It requests no detail bands. New captures prewarm 160- and 320-pixel overview copies; existing captures generate them on demand.
- At interactive zoom, only visible vertical bands and one adjacent band on either side load. Canvas clipping is included, as well as the frame's internal scroll. Intersection observation prevents image work outside the browser viewport.
- Image replacements fetch and decode before replacing existing pixels. Changing resolution keeps the previous decoded copy visible. Leaving the viewport unmounts image work and releases object URLs.
- The client allows six active downloads, prioritizing the focused page and visible bands over adjacent buffers. The daemon allows two variant encodes. Cached variants bypass that queue. Obsolete queued requests are cancelled; an encode already underway may finish and populate the cache.

## Evidence

Before implementation, the disposable Sudoku lane had 169 of 169 snapshot subjects saved and no capture failures. Its blank overview frames were therefore an image delivery problem, not missing captures.

For the same 2560 × 25664 How to play capture, four concurrent uncached 640-pixel-wide bands (indices 4–7) completed in **1650 ms before** and **103 ms after**. Individual completion times changed from 467/867/1265/1650 ms to 70/84/96/103 ms. Encoded output sizes were identical: 12306/12984/5350/4682 bytes. A fresh 160-pixel overview crop took 24 ms and 3334 bytes. This is a local cold-variant benchmark, not a claim that all page captures or full canvas loads are 16 times faster.

In-app browser acceptance on the disposable Sudoku lane:

- Overview: all 167 displayed preview images decoded, each 160 pixels wide, with zero detail-band images. The overview visibly filled instead of retaining the previous grid of empty frames.
- At 100%: only the two visible How to play frames loaded images, each with its overview and bands 0–2. Desktop detail was 2560 pixels wide; mobile detail was 780 pixels wide, preserving 2× density.
- Scrolling the desktop saved page to 1708 CSS pixels advanced its bands to 2–4; total mounted images remained eight. Off-screen frames loaded no image elements.
- Returning to overview released all detail-band images and restored 167 decoded overview copies.

Full suite: **477 passing tests**, root/canvas typechecks and production canvas build pass. New tests verify exact RGB/RGBA region pixels across partial tile boundaries, prove unrelated missing tiles do not affect region reads, forbid full reconstruction for band/crop requests, check cache bypass and cancellation, and verify visible-band bounds and queue priority.

## Boundaries

This optimizes local web still delivery. Initial webpage capture, missing fixtures, unavailable project data, shared-cloud image delivery and native/history rendering retain their existing behavior. Very fast scrolling can still reveal a new area before its images arrive; a one-band buffer and tiny fallback reduce that interval. No original Sudoku checkout edits, simulator/device use, commit, push or deployment were part of this change.
