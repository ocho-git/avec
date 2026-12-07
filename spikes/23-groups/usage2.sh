#!/bin/zsh
# Second pass: each group from boot, host launched at once, sampled every 30 s for 5 minutes to see it settle. Then two at once.
cd "$(dirname $0)"
B=../18-hot-reload/build
P=$(cat $B/sim-main.txt); I=$(cat $B/sim-ipad.txt); D=$(cat $B/sim-duo.txt)
up() { xcrun simctl boot $1 2>/dev/null; xcrun simctl bootstatus $1 -b >/dev/null; }
down() { xcrun simctl shutdown $1 2>/dev/null; }
track() { local label=$1; shift; for i in $(seq 1 10); do node groups.mjs usage "$label-t$((i*30))" "$@"; sleep 20; done; }
down $P; down $I; down $D; sleep 20
for i in 1 2 3; do node groups.mjs usage none2; done
for pair in "iphone $P" "ipad $I" "duo $D"; do
  set -- ${=pair}
  up $2; node groups.mjs launch $2; track $1 $2; down $2; sleep 20
done
up $P; up $I; node groups.mjs launch $P; node groups.mjs launch $I; track iphone+ipad $P $I
down $P; down $I
for i in 1 2 3; do node groups.mjs usage none2-after; done
echo finished
