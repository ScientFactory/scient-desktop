#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
cd candidate
failed=0
for sample in reference-1 normal-1 guarded-1 settle-1 hybrid-1 hybrid-2 settle-2 guarded-2 normal-2 reference-2; do
  tree=candidate
  export TRIAL="${sample%-*}"
  if [[ "$TRIAL" == reference ]]; then tree=reference; fi
  export WHEELS=12
  if [[ "$sample" == *-2 ]]; then export WHEELS=19; fi
  export RESULTS="$RUNNER_TEMP/$sample.ndjson"
  : > "$RESULTS"
  prefix="$root/measurements/$sample"
  echo "Measuring $sample"
  if node scripts/metrics/web/client-metrics.ts run --checkout "$root/$tree" --out "$prefix.json" --skip-build --cases "short,long" --loads thread --switch-rounds 5 --long-turns 20; then
    jq -e '(.runs | length)==1 and (.runs[0].skipped | length)==0' "$prefix.json" || failed=1
  else
    failed=1
  fi
  jq -s '.' "$RESULTS" > "$prefix-stages.json"
  jq -e --arg trial "$TRIAL" 'length==20 and all(.[]; .visibility.trial==$trial and .visibility.following!=null and .visibility.final!=null and .visibility.visibleFrames>=3 and ((.visibility.reading!=null)==(.name=="long" and .round>=2))) and ([.[]|select(.visibility.reading!=null)]|length)==3' "$prefix-stages.json" || failed=1
done
exit "$failed"
