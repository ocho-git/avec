# M6: Flows view, pen and pictures

**Done** in the canvas, by the canvas session. 23 November 2026. I checked its tests, types and screenshots; I did not drive the pen by hand.

## What exists

| Piece | Where |
| --- | --- |
| Flows view: a row per flow in map order, steps left to right, the screen's preview states stacked under the step, what was tapped and typed between steps, a place held for a step that could not be reached, a last row for screens in no flow | `packages/canvas/src/layout/flows.ts` |
| Pen: strokes on a still anchor to that still (and, for a flow step, to that step); strokes in empty space belong to that view; five colours; undo of your own last stroke; an eraser that removes whole strokes | `packages/canvas/src/model/ink.ts` |
| Pictures: paste or drop a PNG or JPEG, up to 20 MB; select and delete | `packages/canvas/src/model/pictures.ts`, `MediaPanel.tsx` |
| The view and where you were in it survive a reload | `packages/canvas/src/model/place.ts` |
| Upload route, `media.added` and `media.removed`, `Anchor.flowId` and `stepIndex` | `packages/daemon/src/server.ts`, `packages/protocol` |

## Done when: met

"A zwaailicht flow reads left to right with its states, and a drawing on a frame follows it into Grid."

- Flows on the real zwaailicht data: 5 flows, 14 connectors with their tap and typed text, the two unreachable `add-place` steps shown as "Not reached", screens in no flow in the last row.
- A stroke drawn on a still shows on that still in both views. A stroke drawn on a flow step stays on that step and does not land on the preview of the same screen, which is a different picture.

## Measured (the canvas session's figures)

Headless Chrome on the M4 Max, 100 frames: Grid and Flows at 1440 × 900, and Flows at 375 × 812, all 60 fps drawn, 95th percentile under 18.6 ms, no main-thread task over 16 ms. The same with 60 strokes on the page.

Checked with touch at phone width: one finger draws one stroke; two fingers pinch and draw nothing.

## Decisions made here

- **Pen width is 3 page pixels at any zoom.** A stroke stays readable zoomed out and fine zoomed in.
- **Pressure is used for a pen only.** A mouse or a finger draws a steady line.
- **A stroke belongs to a still when more than half its points are on it**, otherwise to empty space in that view.
- **Pictures upload first, then are placed by their hash.** A hash that was never uploaded is refused.

## Not done

- Moving or resizing a picture.
- Erasing part of a stroke.
- Map and Play views (step 3).
- The pen was not tried with a real stylus or on a real phone.
