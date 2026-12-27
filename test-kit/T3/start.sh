#!/bin/bash
# start.sh [dark]: opens T3's one headless window
K=/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-kit/T3; D=$K/run
if pgrep -f T3/driver.mjs >/dev/null; then echo "already running"; exit 1; fi
mkdir -p $D; rm -f $D/cmd-*.js $D/out-*.txt $D/ready $D/ended $D/stop $D/log
nohup ~/.local/share/scient-node/node-v26.15.1-darwin-arm64/bin/node $K/driver.mjs $D $1 > $D/log 2>&1 &
for i in $(seq 1 120); do [ -f $D/ready ] && { echo ready; exit; }; sleep 0.25; done; cat $D/log
