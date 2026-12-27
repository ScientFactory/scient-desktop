#!/bin/zsh
# git in a scient-desktop worktree with a clean environment, Node 26 and the worktree's own
# tools first on PATH, so the commit hook uses this checkout's formatter and linter.
# Usage: wgit.sh <worktree> <git arguments...>
dir=$1; shift
for v in ${(k)parameters[(R)*export*]}; do
  case $v in
    T3CODE_*|SCIENT_*|ELECTRON_RUN_AS_NODE|DISABLE_UPDATES|VITE_*) unset $v ;;
  esac
done
export PATH="$dir/node_modules/.bin:$HOME/.local/share/scient-node/node-v26.15.1-darwin-arm64/bin:$PATH"
cd $dir && exec git "$@"
