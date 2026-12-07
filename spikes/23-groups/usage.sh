#!/bin/zsh
# Memory and CPU per group: each simulator alone with the host running, then two at once. At most two booted.
cd "$(dirname $0)"
B=../18-hot-reload/build
P=$(cat $B/sim-main.txt); I=$(cat $B/sim-ipad.txt); D=$(cat $B/sim-duo.txt)
up() { xcrun simctl boot $1 2>/dev/null; xcrun simctl bootstatus $1 -b >/dev/null; xcrun simctl install $1 $B/dd-hot/Build/Products/Debug-iphonesimulator/ZwaailichtPreviewHost.app; }
down() { xcrun simctl shutdown $1 2>/dev/null; }
measure() { local label=$1; shift; for i in 1 2 3 4 5; do node groups.mjs usage $label "$@"; done; }
down $P; down $I; down $D; sleep 20
measure none
up $P; sleep 30; measure iphone-idle $P
node groups.mjs launch $P; sleep 15; measure iphone-host $P
down $P; sleep 10
up $I; sleep 30; measure ipad-idle $I
node groups.mjs launch $I; sleep 15; measure ipad-host $I
down $I; sleep 10
up $D; sleep 30; measure duo-idle $D
node groups.mjs launch $D; sleep 15; measure duo-host $D
down $D; sleep 10
up $P; up $I; sleep 30; node groups.mjs launch $P; node groups.mjs launch $I; sleep 15; measure iphone+ipad-host $P $I
down $P; down $I
echo finished
