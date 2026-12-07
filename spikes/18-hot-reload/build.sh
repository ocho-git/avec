#!/bin/zsh
# Builds the testbed's preview host for the spike simulator.
#   build.sh normal|hot <derivedDataPath>
# normal: what the daemon does today (coverage counters on).
# hot: the same plus what InjectionLite needs: the compile commands in the log, interposable symbols, no compilation cache.
set -e
here=${0:A:h}
mode=$1 dd=$2
sim=$(cat $here/build/sim-main.txt)
extra=()
if [[ $mode == hot ]]; then
  extra=(EMIT_FRONTEND_COMMAND_LINES=YES 'OTHER_LDFLAGS=$(inherited) -Xlinker -interposable' COMPILATION_CACHE_ENABLE_CACHING=NO)
  # PRIVATE=1: private declarations get exported symbols, so a reload can rebind them (spike 21).
  [[ -n $PRIVATE ]] && extra+=('OTHER_SWIFT_FLAGS=$(inherited) -Xfrontend -enable-private-imports')
fi
xcodebuild build -project $here/testbed/ios/Zwaailicht.xcodeproj -scheme ZwaailichtPreviewHost -configuration Debug \
  -destination "id=$sim" -derivedDataPath $dd -clonedSourcePackagesDirPath $here/build/spm -quiet \
  CLANG_COVERAGE_MAPPING=YES CLANG_ENABLE_CODE_COVERAGE=YES $extra 2>&1 | grep -E "error:|BUILD FAILED" || true
