#!/bin/zsh
# One stored-property edit per fresh launch; says whether the host is still alive 6 s after the save.
here=${0:A:h}; sim=$(cat $here/build/sim-main.txt)
label=$1 file=$2 pattern=$3 repl=$4
git -C $here/testbed checkout -q -- .
for i in 1 2 3 4 5; do
  git -C $here/testbed checkout -q -- .
  $here/launch.sh $here/build/dd-hot Zwaailicht/NearbySheet.swift "Nearby list" >/dev/null; sleep 4
  node $here/measure.mjs $label $here/testbed/$file "$pattern" "$repl" 1 | cut -c1-400
  sleep 3
  alive=$(xcrun simctl spawn $sim launchctl list | grep -c previewhost)
  echo "alive=$alive $(grep -h 'Size of type\|blocked' $here/out/stdout.log | head -2 | cut -c1-200)"
done
git -C $here/testbed checkout -q -- .
