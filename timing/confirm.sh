#!/bin/bash
# Not part of the 8+8: time process starts (new state), then start again on the SAME state (runtime already installed).
cd /c/bct/timing; until grep -q TOPPEDUP topup.log; do sleep 3; done
. /c/bct/run/cleanenv.sh
for w in bct-pr bct-base; do node spawnprobe.mjs <worktrees>/$w || exit 1; done
./onestart2.sh pr probe-pr-new;   KEEP=1 ./onestart2.sh pr probe-pr-again
./onestart2.sh base probe-main-new; KEEP=1 ./onestart2.sh base probe-main-again
echo CONFIRMED
