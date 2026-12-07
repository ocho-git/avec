# Home page, design pass

`before/` and `after/` are the same four states of a Mac's own home page, rendered with
`node packages/daemon/e2e/home-shots.ts --out docs/design/home/<before|after>` (a throwaway daemon, scratch projects):
no projects yet, several projects (one with a still, one also on a second branch), the same with something waiting,
and 390 wide.

What changed, nothing else:

- **The guide column** was a fixed 560 px, so at laptop widths each project took the whole row and its phone ran far
  off the card. It now takes 320 to 400 px, and two projects sit side by side at 1180 wide.
- **"All projects"** in the bar was a black primary button for a link that leaves the page. It is now an outlined,
  quiet button; nothing on the page competes with the hold card's blue answer.
- **Inline code** ("Run `avec open` …") was the browser's default monospace at body size, with wide gaps. It now uses
  the same monospace as the guide's snippet, a size smaller, on a soft chip.
