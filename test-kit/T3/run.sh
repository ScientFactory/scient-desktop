#!/bin/bash
# run.sh <snippet file or - for stdin>: hands one snippet to the running T3 driver and prints its output
D=/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-kit/T3/run; n=$(( $(ls $D | grep -c '^cmd-') + 1 ))
cat "${1:--}" > $D/tmp.js && mv $D/tmp.js $D/cmd-$n.js
for i in $(seq 1 600); do [ -f $D/out-$n.txt ] && { cat $D/out-$n.txt; exit; }; [ -f $D/ended ] && { echo DRIVER ENDED; exit 1; }; sleep 0.1; done; echo "NO ANSWER"
