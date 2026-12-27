#!/bin/zsh
# go.sh module.mjs args… : sends one scenario to the running driver and prints its result
cd "$(dirname "$0")/q"; n=$(date +%s)$RANDOM; echo "$*" > $n.tmp; mv $n.tmp $n.go
for i in {1..440}; do if [[ -f $n.out ]] && grep -q '@@DONE' $n.out; then break; fi; sleep 0.25; done
grep -v '@@DONE' $n.out | cut -c1-3500
