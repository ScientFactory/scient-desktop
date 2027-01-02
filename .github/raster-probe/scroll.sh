#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
cd candidate
failed=0
# Change one variable at a time on a disposable build.
for sample in reference-1 normal-1 nomask-1 bare-1 canvas-1 inset-1 grain-1 contain-1 wide-1 narrow-1 narrow-2 wide-2 contain-2 grain-2 inset-2 canvas-2 bare-2 nomask-2 normal-2 reference-2; do
  export TRIAL="${sample%-*}"
  tree=candidate
  if [[ "$TRIAL" == reference || "$TRIAL" == bare || "$TRIAL" == narrow ]]; then tree=reference; fi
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
  node "$root/probes/.github/raster-probe/scroll-window.mjs" "$prefix-artifacts/trace.json" > "$RUNNER_TEMP/window.json"
  jq -e '.wheelEvents == 25 and .frames > 0 and .windowMs > 0 and .rasterMs != null' "$RUNNER_TEMP/window.json"
  mv "$RUNNER_TEMP/window.json" "$prefix-window.json"
done
exit "$failed"
