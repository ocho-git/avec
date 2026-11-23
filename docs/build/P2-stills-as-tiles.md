# Performance, part 2: stills stored as shared tiles

**Built, tested, and running on this Mac's real stills.** 23 November 2026.

## Why

Every distinct still was one lossless WebP, 0.8 MB each. Screens of one app look alike, so most of that is the same bars, backgrounds and rows stored again.

## What exists

| Piece | Where |
| --- | --- |
| The tile store: cut, keep each distinct tile once, put back together exactly | `packages/daemon/src/tiles.ts` |
| One way to read any picture, tiled or not (`hasImage`, `image`, `exactFile`) | `packages/daemon/src/store.ts` |
| Moving old stills over; which old stills may go | `packages/daemon/src/keep.ts` |
| `avec status` says how much the stills take | `packages/cli/src/main.ts`, `GET /stills` |

## How it works

- A still is cut into 64 px squares. Each distinct square is stored once, in `tiles.sqlite` beside the log. The still itself is a list of 12-byte tile names.
- A tile is its pixels, run through the PNG filter that packs it smallest (none, left, above or Paeth), then zstd.
- **Exact.** A still's name is the hash of its pixels. Putting one in compares any tile it shares against what is stored, and reading one checks every tile is there and whole. A damaged store raises an error; it never draws something else.
- **Only the originals on the Mac change.** What a shared canvas gets (a quality 90 copy and thumbnails) is as before, and so are the thumbnails the local page loads.
- A picture that cannot be kept this way exactly (a colour profile, more than 8 bits a channel) stays a file. None of ours is one.
- **Asked for whole**, a still is put together and sent as a PNG (25 ms); the last 24 are kept in `images/rebuilt/`.

## Why zstd tiles and not WebP tiles

Measured on 179 real stills (142.6 MB as files):

| Form | Size | To put one still back together |
| --- | --- | --- |
| One lossless WebP per still (before) | 142.6 MB | one decode |
| 64 px tiles, lossless WebP each | 51 MB | 413 ms |
| 64 px tiles, best filter + zstd 19 (chosen) | 61.7 MB, 67.6 MB on disk | 22 ms |
| 64 px tiles, zstd 19, no filter | 69.6 MB | 9 ms |
| 128 px tiles, zstd 19 | 77.1 MB | 10 ms |

WebP tiles are a sixth smaller but twenty times slower to read, and every comparison reads two stills. So this is **2.1 times smaller, not the 3 times the research note promised**; that number was for WebP tiles. A trained zstd dictionary might close some of the gap; it was not measured (the run was stopped).

SQLite's layout mattered: a table keyed by name with small pages took 112 MB for the same 62 MB of tiles. An ordinary table with 64 KB pages takes 67.6 MB.

## On this Mac's real data

| | Before | After |
| --- | --- | --- |
| The 276 stills the log points at | 266.8 MB in files | 80 MB in `tiles.sqlite`. All 276 came back identical and none failed; 56 were also fetched through the running daemon and compared again |
| Storing a brand-new still | | 0.6 s (most stills share most tiles and take less); the daemon keeps answering meanwhile |

- The conversion runs once in the background when the daemon starts, compares every pixel with the file, and only then removes the file. It can be stopped and run again. Here it took about six minutes with the daemon in use.
- These 276 shrank 3.3 times, more than the 2.1 above, because 97 of them were still PNGs from before stills became WebP.
- **131 pictures (188 MB) in `images/` are pointed at by nothing in the log.** They are from earlier runs. They were left alone.
- `images/scaled/` (thumbnails, 146 MB) is untouched. It holds thumbnails for those 131 too.

## Keeping fewer (off)

- Kept whatever their age: the current still of every screen and state of every lane, and the still each is compared with. Kept besides: anything from the last N days.
- Switched on with `"keepStillsDays": 30` in `settings.json`; then it runs daily. Without it nothing is ever removed.
- `avec status` says what it would free. Today: nothing, since no still is 30 days old.
- A shared canvas's copies in R2 are not touched by this.
