#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
cd candidate
failed=0
# Visible and upstream restore the scrollbar at launch. Other changes are applied before the gesture.
for sample in reference-1 normal-1 visible-1 nomask-1 opaque-1 timeline-1 canvas-1 rail-1 composer-1 solid-1 animation-1 upstream-1 upstream-2 animation-2 solid-2 composer-2 rail-2 canvas-2 timeline-2 opaque-2 nomask-2 visible-2 normal-2 reference-2; do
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
