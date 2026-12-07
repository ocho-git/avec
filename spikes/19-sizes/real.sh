#!/bin/zsh
# Boots a real simulator of one size, shows each preview on screen in the host and takes a screenshot.
#   real.sh <sim> <deviceSlug> <outDir>   (previews from three.json)
here=${0:A:h}; app=$here/../18-hot-reload/build/dd-hot/Build/Products/Debug-iphonesimulator/ZwaailichtPreviewHost.app
sim=$1 slug=$2 out=${3:A}; mkdir -p $out
xcrun simctl boot $sim 2>/dev/null; xcrun simctl bootstatus $sim -b >/dev/null
xcrun simctl status_bar $sim override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 --cellularBars 4
xcrun simctl ui $sim content_size large; xcrun simctl ui $sim appearance light
xcrun simctl install $sim $app
xcrun simctl launch $sim com.apple.springboard >/dev/null 2>&1
python3 -c "import json;[print(p['file']+'|'+p['name']) for p in json.load(open('$here/three.json'))]" | while IFS='|' read file name; do
  xcrun simctl launch --terminate-running-process $sim com.ocho.zwaailicht.previewhost -previewFile "$file" -previewName "$name" -avecNow 2026-01-15T09:41:00+01:00 >/dev/null
  sleep 4
  xcrun simctl io $sim screenshot "$out/$(echo "$name" | sed -E "s/[^A-Za-z0-9]+/-/g")@$slug.png" >/dev/null 2>&1
done
ls $out
