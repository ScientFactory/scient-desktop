#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
cd candidate
failed=0
# Each of four cells is measured twice, in reverse order on the second pass.
for sample in reference-full-1 candidate-full-1 reference-empty-1 candidate-empty-1 candidate-empty-2 reference-empty-2 candidate-full-2 reference-full-2; do
  tree="${sample%%-*}"
  prefix="$root/measurements/$sample"
  export GESTURE_LOG="$RUNNER_TEMP/$sample.ndjson"
  : > "$GESTURE_LOG"
  export EMPTY_HEIGHT=0
  if [[ "$sample" == *-empty-* ]]; then
    EMPTY_HEIGHT=$(jq -er '.medianContent | select(. > 0)' "$root/measurements/$tree-full-1-geometry.json")
  fi
  echo "Measuring $sample (height override $EMPTY_HEIGHT)"
  if node scripts/metrics/web/client-metrics.ts run --checkout "$root/$tree" --out "$prefix.json" --skip-build --cases scroll-long --loads none --trace --switch-rounds 4; then
    jq -e '(.runs | length)==1 and (.runs[0].skipped | length)==0 and (.runs[0].steps | length)==4' "$prefix.json" || failed=1
  else
    failed=1
  fi
  node "$root/probes/.github/scroll-probe/geometry.mjs" "$GESTURE_LOG" "$prefix-geometry.json" || failed=1
  node "$root/probes/.github/scroll-probe/scroll-window.mjs" "$prefix-artifacts/trace.json" > "$prefix-window.json" || failed=1
done
exit "$failed"
