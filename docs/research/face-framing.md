# Keeping a face in a bubble without the picture twitching

Researched 23 November 2026, after two rounds of fixes left the huddle's face crop "very shocky". Sources are at the end. **I** marks what is inferred, not read.

## The finding

Products that do this well do not follow the face. They hold the picture still while the person stays inside a zone, and when the person leaves it they make one slow move with a speed limit. Our crop chased every detection, so the detector's noise went straight into the picture, however well it was smoothed.

## What others do

| Who | When the picture moves |
| --- | --- |
| Google Meet | Frames once and does not re-centre, "so there are no motion distractions". A Reframe button. Follows continuously only with a virtual background |
| Apple (a framing patent, not a product spec) | The box stays put until the subject comes within a threshold of its border, waits (for example 5 s), then moves with ease-in and ease-out that limit speed and acceleration |
| Google AutoFlip, `KinematicPathSolver` (open source, the best reference) | A median over a time window; no motion while the error is under `min_motion_to_reframe`; once moving, stops when inside `reframe_window`; speed low-passed and capped. Google's tests: a 1.2° dead zone, 18° a second |
| OBS face tracker | A dead band, then a ramp out of it so there is no step at its edge, into a PID controller. Face at 0.70 of the screen by default |
| Logitech room cameras | Re-frame after 5 to 12 s depending on the speed setting |

No published numbers were found for Center Stage itself, Around, Zoom, Teams or NVIDIA Broadcast.

## The detector

- BlazeFace's own paper puts its jitter at 3 to 5% of the distance between the eyes. At 720p that is 3 to 5 px every frame (I), which shows in a 400 px crop.
- The Face Detector task does no smoothing over time. The Face Landmarker does (a One Euro filter), for one face in stream mode.
- One Euro tuning, from its author: set beta to 0, lower the cutoff until a still subject shows no jitter, then raise beta until fast moves lag acceptably.
- Eyes are probably steadier to follow than the box: their midpoint for position, their distance for size (I).

## Drawing and sending

- `drawImage` takes fractional source coordinates. Never round the crop.
- A `MediaStreamTrackGenerator` passes frames on at once with no pacing. Uneven writes from the Worker become uneven video. Keep the camera frame's own timestamp.
- The processor drops the oldest frame when the consumer is slow: look for gaps in timestamps.
- The encoder may lower the frame rate when bitrate is short. Ask for `maintain-framerate` (I).

## What we will do

1. **Frame wider.** The face about half the crop's width, so ordinary head movement stays inside a still picture.
2. **Hold still.** No movement while the face's centre is within about 12% of the crop's side of the middle and its size within about 18%.
3. **Move once, slowly.** When it has been outside that for 300 ms: one move of about 1.2 s with capped speed and acceleration, then hold again.
4. **Follow the eyes**, filtered with a median of five and a One Euro filter.
5. **Measure before believing.** Log per frame: timestamp, write time, crop position. Freeze the target: if the picture still twitches, the cause is the pipeline or the encoder, not the path.

## Sources

- https://raw.githubusercontent.com/google/mediapipe/master/mediapipe/examples/desktop/autoflip/quality/kinematic_path_solver.cc
- https://raw.githubusercontent.com/google/mediapipe/master/mediapipe/examples/desktop/autoflip/quality/kinematic_path_solver.proto
- https://raw.githubusercontent.com/norihiro/obs-face-tracker/main/src/face-tracker.cpp
- https://raw.githubusercontent.com/norihiro/obs-face-tracker/main/doc/properties.md
- https://raw.githubusercontent.com/google/mediapipe/master/mediapipe/tasks/cc/vision/face_landmarker/face_landmarks_detector_graph.cc
- https://patents.google.com/patent/US12106534B2/en
- https://arxiv.org/abs/1907.05047
- https://gery.casiez.net/1euro/
- https://support.google.com/meet/answer/9302964?hl=en
- https://github.com/w3c/mediacapture-transform/issues/96
- https://www.w3.org/TR/mediacapture-transform/
- https://hub.sync.logitech.com/collabosguides/post/3-4-rightsight-2-speaker-view-group-view-PXdfb8qcHkzCMwb
