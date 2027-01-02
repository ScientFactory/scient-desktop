#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
cd candidate
failed=0
# Only one CSS change per condition, never active during project startup.
for sample in reference-1 normal-1 transitions-1 sidebar-1 timeline-1 outside-1 minimap-1 answer-1 keyframes-1 animation-1 upstream-1 upstream-2 animation-2 keyframes-2 answer-2 minimap-2 outside-2 timeline-2 sidebar-2 transitions-2 normal-2 reference-2; do
  export TRIAL="${sample%-*}"
  tree=candidate
  if [[ "$TRIAL" == reference || "$TRIAL" == upstream ]]; then tree=reference; fi
  prefix="$root/measurements/$sample"
  export GESTURE_LOG="$RUNNER_TEMP/$sample.ndjson"
  : > "$GESTURE_LOG"
  echo "Measuring $sample"
  if node scripts/metrics/web/client-metrics.ts run --checkout "$root/$tree" --out "$prefix.json" --skip-build --cases scroll-long --loads none --trace --switch-rounds 4; then
    jq -e '(.runs | length)==1 and (.runs[0].skipped | length)==0 and (.runs[0].steps | length)==4' "$prefix.json" || failed=1
  else
    failed=1
  fi
  node "$root/probes/.github/raster-probe/geometry.mjs" "$GESTURE_LOG" "$prefix-geometry.json" || failed=1
  node "$root/probes/.github/raster-probe/scroll-window.mjs" "$prefix-artifacts/trace.json" > "$prefix-window.json" || failed=1
done
exit "$failed"
