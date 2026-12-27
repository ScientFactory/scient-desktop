#!/bin/zsh
# Runs a command in a checkout with a clean environment (agent shells inherit the installed app's
# settings and an older Node). Usage: lane.sh <dir> <command...>
dir=$1; shift
for v in ${(k)parameters[(R)*export*]}; do
  case $v in
    SCIENT_DEV_IDENTITY|T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT) ;;
    T3CODE_*|SCIENT_*|ELECTRON_RUN_AS_NODE|DISABLE_UPDATES|VITE_*) unset $v ;;
  esac
done
export PATH="$HOME/.local/share/scient-node/node-v26.15.1-darwin-arm64/bin:$PATH"
export TMPDIR=/private/tmp/sclx
mkdir -p $TMPDIR
cd $dir && exec "$@"
