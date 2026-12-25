#!/bin/bash
cd /c/bct/timing; until grep -q CONFIRMED confirm.log; do sleep 3; done
KEEP=1 ./onestart2.sh pr probe-pr-again
[ -s raw/probe-main-again-calls.jsonl ] || KEEP=1 ./onestart2.sh base probe-main-again
echo AGAINDONE
