#!/bin/bash
D=/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-kit/T3/run; touch $D/stop
for i in $(seq 1 100); do [ -f $D/ended ] && break; sleep 0.1; done; pgrep -f T3/driver.mjs && echo "still running" || echo stopped
