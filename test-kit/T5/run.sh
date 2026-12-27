#!/bin/zsh
# run.sh <seconds> script args...
T=$1; shift
exec /usr/bin/perl -e 'alarm shift; exec @ARGV' $T ~/.local/share/scient-node/node-v26.15.1-darwin-arm64/bin/node "$@"
