#!/bin/zsh
# run.sh script [args]: runs one test script with the right Node, hides pairing lines
cd "$(dirname "$0")"
~/.local/share/scient-node/node-v26.15.1-darwin-arm64/bin/node "$@" 2>&1 </dev/null | grep --line-buffered -v -iE 'pairing|/pair' | cut -c1-3500
