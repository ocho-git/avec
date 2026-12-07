#!/bin/zsh
# Launches the preview host on a simulator with the hot-reload library and asks it to draw previews off screen.
#   render.sh <sim> <outDir> <onScreenFile> <onScreenName> <previewsJSON> [waitMs]
here=${0:A:h}; spike18=$here/../18-hot-reload
sim=$1 out=${2:A} file=$3 name=$4 previews=${5:A} wait=${6:-150}
dd=$spike18/build/dd-hot
lib=$spike18/build/shim-dd/Build/Products/Debug-iphonesimulator/PackageFrameworks/AvecHotReload.framework/AvecHotReload
log=$(ls -t $dd/Logs/Build/*.xcactivitylog | head -1)
rm -rf $out; mkdir -p $out
: > $spike18/out/reload.jsonl
env SIMCTL_CHILD_DYLD_INSERT_LIBRARIES=$lib SIMCTL_CHILD_AVEC_RELOAD_LOG=$spike18/out/reload.jsonl \
  SIMCTL_CHILD_INJECTION_DIRECTORIES=$spike18/testbed/ios/Zwaailicht,$dd/Logs/Build \
  xcrun simctl launch --terminate-running-process --stdout=$out/stdout.log --stderr=$out/stderr.log $sim com.ocho.zwaailicht.previewhost \
  -previewFile "$file" -previewName "$name" -avecNow 2026-01-15T09:41:00+01:00 -HotReloadingBuildLogsDir "$log" \
  -renderOut $out/pass -renderDevices ${DEVICES:-$here/devices.json} -renderPreviews "$previews" -renderWaitMs $wait "${@:7}" >/dev/null
for i in {1..200}; do [[ -f $out/pass/done ]] && break; sleep 0.1; done
[[ -f $out/pass/done ]] && cat $out/timings.jsonl || { echo "no done"; tail -5 $out/stderr.log; }
