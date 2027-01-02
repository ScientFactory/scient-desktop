#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
cd candidate
failed=0
for sample in reference-1 normal-1 warm-1 gate-1 gate-2 warm-2 normal-2 reference-2; do
  tree=candidate
  export TRIAL="${sample%-*}"
  if [[ "$TRIAL" == reference ]]; then tree=reference; fi
  export RESULTS="$RUNNER_TEMP/$sample.ndjson"
  : > "$RESULTS"
  prefix="$root/measurements/$sample"
  echo "Measuring $sample"
  if node scripts/metrics/web/client-metrics.ts run --checkout "$root/$tree" --out "$prefix.json" --skip-build --cases "short,long" --loads thread --switch-rounds 4; then
    jq -e '(.runs | length)==1 and (.runs[0].skipped | length)==0' "$prefix.json" || failed=1
  else
    failed=1
  fi
  jq -s '.' "$RESULTS" > "$prefix-stages.json"
  jq -e 'length==16 and all(.[]; (.visibility.following != null) and (.visibility.uncovered != null))' "$prefix-stages.json" || failed=1
  if [[ "$TRIAL" == warm ]]; then
    jq -e 'all(.[] | select(.action=="load"); any(.visibility.events[]; .name=="preload"))' "$prefix-stages.json" || failed=1
    jq -e 'all(.[] | select(.action=="switch"); any(.visibility.events[]; .name=="guard-quiet"))' "$prefix-stages.json" || failed=1
  fi
done
exit "$failed"
