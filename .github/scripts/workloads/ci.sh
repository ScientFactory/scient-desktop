#!/usr/bin/env bash
# Runs one job's probes against built ./reference (T3) and ./candidate (Scient) checkouts.
# Usage, from the directory holding both: ci.sh interactive|conversations|electron|soak-t3|soak-scient
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$PWD/workload-results"
homes="${RUNNER_TEMP:-/tmp}/workload-homes"
mkdir -p "$out"
t3="t3=bundle:$PWD/reference/apps/server"
scient="scient=bundle:$PWD/candidate/apps/server"
probe() { node "$here/workloads.mjs" "$@" --harness "$PWD/candidate" --home "$homes"; }
status=0
case "$1" in
  interactive)
    probe seed --target "$t3" --target "$scient"
    probe run --target "$t3" --target "$scient" --rounds 2 --levels 0,5,10 \
      --only send,panels,document,source,rendered,stream-scroll,agents,large-project \
      --out "$out/interactive.json" || status=$?
    # Alone, on fresh servers: nothing else may be running.
    probe run --target "$t3" --target "$scient" --rounds 2 --idle-seconds 120 --only idle --out "$out/idle.json" || status=$?
    ;;
  conversations)
    probe seed --target "$t3" --target "$scient" --threads "${CONVERSATIONS:-500}" --large-files 300
    probe run --target "$t3" --target "$scient" --rounds 2 --threads "${CONVERSATIONS:-500}" --only conversations \
      --out "$out/conversations.json" || status=$?
    probe seed --target "$t3" --target "$scient" --large-files 300
    probe run --target "$t3" --target "$scient" --rounds 2 --only conversations --out "$out/conversations-few.json" || status=$?
    ;;
  electron)
    probe seed --target "$t3" --target "$scient"
    xvfb-run --auto-servernum --server-args="-screen 0 1512x900x24" node "$here/electron-launch.mjs" --harness "$PWD/candidate" --homes "$homes" \
      --target "t3=unpackaged:$PWD/reference" --target "scient=unpackaged:$PWD/candidate" \
      --rounds 3 --launches 4 --drop-caches --soak-minutes "${ELECTRON_SOAK_MINUTES:-5}" \
      --out "$out/electron.json" || status=$?
    ;;
  soak-t3 | soak-scient)
    target="$t3"; [[ "$1" == soak-scient ]] && target="$scient"
    probe seed --target "$target" --large-files 300
    probe run --target "$target" --rounds 1 --only soak --soak-minutes "${SOAK_MINUTES:-270}" --soak-pause 30 \
      --out "$out/$1.json" || status=$?
    ;;
  *) echo "unknown job $1" >&2; exit 2 ;;
esac
for file in "$out"/*.json; do python3 "$here/summary.py" "$file" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"; done
exit "$status"
