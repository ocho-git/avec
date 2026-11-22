#!/usr/bin/env node
// Stop hook, started with asyncRewake. Holds a long poll against the local daemon
// while the session is idle. When a comment arrives: print it to stderr and exit 2,
// which wakes the session. Exits 0 quietly if the daemon is gone or it was replaced.
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { session_id } = JSON.parse(input);
const base = process.env.AVEC_DAEMON || 'http://127.0.0.1:4518';

for (let again = 0; ; again = 1) {
  let res;
  try {
    res = await fetch(`${base}/wait?session=${session_id}${again ? '&again=1' : ''}`);
  } catch {
    process.exit(0); // daemon not running: nothing to wait for
  }
  if (res.status === 200) {
    process.stderr.write(await res.text());
    process.exit(2);
  }
  if (res.status !== 204) process.exit(0); // 409: a newer waiter took over
}
