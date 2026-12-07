#!/bin/zsh
# Cold builds of the same commit, normal and hot alternating, each into an empty derived-data folder.
here=${0:A:h}
for i in 1 2 3 4 5; do for mode in normal hot; do
  rm -rf $here/build/cold
  s=$(date +%s.%N 2>/dev/null || python3 -c 'import time;print(time.time())')
  s=$(python3 -c 'import time;print(time.time())')
  $here/build.sh $mode $here/build/cold >/dev/null
  e=$(python3 -c 'import time;print(time.time())')
  ok=$([[ -d $here/build/cold/Build/Products/Debug-iphonesimulator/ZwaailichtPreviewHost.app ]] && echo ok || echo FAIL)
  echo "{\"mode\":\"$mode\",\"run\":$i,\"seconds\":$(python3 -c "print(round($e-$s,1))"),\"result\":\"$ok\"}" | tee -a $here/out/cold.jsonl
done; done
rm -rf $here/build/cold
