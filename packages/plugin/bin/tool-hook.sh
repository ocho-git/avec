#!/bin/sh
# Claude Code's tool hooks, before and after every tool call, passed on to the daemon's /hooks route.
#
# They start nothing while no project on this Mac is paused: the daemon keeps a file named `watching` in its folder
# only while one is, so a tool call costs a few milliseconds otherwise. That holds only while a daemon that says so is
# running (`watches`, with its process id): an older Avec never writes `watching` and relies on every call, so without
# that word every call is sent. What the daemon does not get here it counts as unseen, so a failure only ever pauses more.
#
# Nothing a project sets decides where the key is read, where it goes, or what runs (a project can set environment
# variables for Claude and its hooks): every program is named by its full path, curl reads no config file (`-q`), uses
# no proxy, and runs with an empty environment. The folder is in the account's own home as the system knows it, not
# HOME, and the address is loopback. Tests pass `--avec-home=` and `--avec-daemon=`, which only the plugin's own files can.
home=$(/usr/bin/id -P 2>/dev/null | /usr/bin/cut -d: -f9)
dir="$home/Library/Application Support/Avec"
daemon=
for arg in "$@"; do
  case "$arg" in
    --avec-home=/*) dir=${arg#--avec-home=} ;;
    --avec-daemon=*) daemon=${arg#--avec-daemon=} ;;
  esac
done
if [ ! -e "$dir/watching" ]; then
  pid=$(/bin/cat "$dir/watches" 2>/dev/null)
  case "$pid" in
    ''|*[!0-9]*) ;;
    *) kill -0 "$pid" 2>/dev/null && exit 0 ;;
  esac
fi
key=$(/bin/cat "$dir/agent-key" 2>/dev/null)
case "$key" in *[!A-Za-z0-9_-]*) exit 0 ;; esac
[ ${#key} -eq 43 ] || exit 0
[ -n "$daemon" ] || daemon=$(/bin/cat "$dir/address" 2>/dev/null)
case "$daemon" in
  http://127.0.0.1:[0-9]*|http://localhost:[0-9]*) ;;
  *) daemon=http://127.0.0.1:4747 ;;
esac
case "${daemon#http://}" in *[!A-Za-z0-9.:]*) exit 0 ;; esac
# When it was sent, to the second and rounded down: the daemon counts a call that reached it too late as unseen, and
# rounding down only ever makes a call look later.
sent=$(/bin/date +%s)000
/usr/bin/env -i /usr/bin/curl -q -s --noproxy '*' -m 4 -o /dev/null -X POST -H 'content-type: application/json' -H "x-avec-agent: $key" --data-binary @- "$daemon/hooks?tools=1&sent=$sent&wait=4000" 2>/dev/null
exit 0
