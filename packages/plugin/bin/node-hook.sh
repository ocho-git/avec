#!/bin/sh
# Starts one of the plugin's Node scripts for Claude Code with nothing a project can set: a project's settings can set
# environment variables for Claude and everything it starts (NODE_OPTIONS, NODE_PATH, a proxy, PATH), so the script
# runs with an empty environment and a Node a release ships beside it, or the one this Mac's daemon runs on (it says
# which in `node` in its folder). Only
# before a daemon has said so is `node` looked up on PATH. Tests pass `--avec-home=`, which only the plugin's own files can.
home=$(/usr/bin/id -P 2>/dev/null | /usr/bin/cut -d: -f9)
dir="$home/Library/Application Support/Avec"
for arg in "$@"; do
  case "$arg" in --avec-home=/*) dir=${arg#--avec-home=} ;; esac
done
script=$1
shift
case "$script" in hook.mjs|wait.mjs|tools.mjs) ;; *) exit 0 ;; esac
bin=$(cd "$(/usr/bin/dirname "$0")" && pwd -P)
# A release's own Node beside this script first, then the daemon's.
node="$bin/node"
[ -x "$node" ] || node=$(/bin/cat "$dir/node" 2>/dev/null)
case "$node" in /*) [ -x "$node" ] || node= ;; *) node= ;; esac
[ -n "$node" ] || node=$(command -v node 2>/dev/null)
[ -n "$node" ] || exit 0
exec /usr/bin/env -i HOME="$home" PATH=/usr/bin:/bin LANG=en_US.UTF-8 "$node" "$bin/$script" "$@"
