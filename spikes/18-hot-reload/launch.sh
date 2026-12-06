#!/bin/zsh
# Launches the preview host on the spike simulator with the hot-reload library inserted.
#   launch.sh <derivedDataPath> <previewFile> <previewName> [extra env assignments...]
here=${0:A:h}
dd=${1:A} file=$2 name=$3; shift 3
sim=$(cat $here/build/sim-main.txt)
lib=$here/build/shim-dd/Build/Products/Debug-iphonesimulator/PackageFrameworks/AvecHotReload.framework/AvecHotReload
log=$(ls -t $dd/Logs/Build/*.xcactivitylog | head -1)
mkdir -p $here/out
: > $here/out/reload.jsonl
env SIMCTL_CHILD_DYLD_INSERT_LIBRARIES=$lib SIMCTL_CHILD_AVEC_RELOAD_LOG=$here/out/reload.jsonl \
  SIMCTL_CHILD_INJECTION_DIRECTORIES=$here/testbed/ios/Zwaailicht,$dd/Logs/Build "$@" \
  xcrun simctl launch --terminate-running-process --stdout=$here/out/stdout.log --stderr=$here/out/stderr.log $sim com.ocho.zwaailicht.previewhost \
  -previewFile "$file" -previewName "$name" -avecNow 2026-01-15T09:41:00+01:00 -HotReloadingBuildLogsDir "$log"
