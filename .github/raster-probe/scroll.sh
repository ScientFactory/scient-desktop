#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
cd candidate
failed=0
# Change one variable at a time on a disposable build.
for sample in reference-1 upstreamall-1 normal-1 deep-1 all-1 extra-1 extra-2 all-2 deep-2 normal-2 upstreamall-2 reference-2; do
  export TRIAL="${sample%-*}"
  tree=candidate
  if [[ "$TRIAL" == reference || "$TRIAL" == upstreamall ]]; then tree=reference; fi
  prefix="$root/measurements/$sample"
  export GESTURE_LOG="$RUNNER_TEMP/$sample.ndjson"
  : > "$GESTURE_LOG"
  echo "Measuring $sample"
  if node scripts/metrics/web/client-metrics.ts run --checkout "$root/$tree" --out "$prefix.json" --skip-build --cases long,scroll-long --long-turns 36 --loads none --trace --switch-rounds 4; then
    jq -e '(.runs | length)==1 and (.runs[0].skipped | length)==0 and (.runs[0].steps | length)==4 and (.runs[0].switches | length)==4' "$prefix.json" || failed=1
  else
    failed=1
  fi
  node "$root/probes/.github/raster-probe/geometry.mjs" "$GESTURE_LOG" "$prefix-geometry.json" || failed=1
  node "$root/probes/.github/raster-probe/scroll-window.mjs" "$prefix-artifacts/trace.json" > "$RUNNER_TEMP/window.json"
  jq -e '.wheelEvents == 25 and .frames > 0 and .windowMs > 0 and .rasterMs != null' "$RUNNER_TEMP/window.json"
  mv "$RUNNER_TEMP/window.json" "$prefix-window.json"
done
exit "$failed"
