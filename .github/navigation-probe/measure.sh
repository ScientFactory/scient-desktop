#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
cd candidate
for sample in reference-1 normal-1 split-1 light-1 light-2 split-2 normal-2 reference-2; do
  tree=candidate
  export TRIAL="${sample%-*}"
  if [[ "$TRIAL" == reference ]]; then
    tree=reference
  else
    mv "apps/web/dist-$TRIAL" apps/web/dist
  fi
  export RESULTS="$RUNNER_TEMP/$sample.ndjson"
  : > "$RESULTS"
  prefix="$root/measurements/$sample"
  echo "Measuring $sample"
  node scripts/metrics/web/client-metrics.ts run --checkout "$root/$tree" --out "$prefix.json" --skip-build --cases short --loads thread,home --switch-rounds 4
  jq -e '(.runs | length)==1 and (.runs[0].skipped | length)==0 and (.runs[0].loads | length)==16' "$prefix.json"
  jq -s '.' "$RESULTS" > "$prefix-stages.json"
  jq -e --arg trial "$TRIAL" 'length==8 and all(.[]; .visibility.trial==$trial and .visibility.following!=null and .visibility.final!=null and .visibility.visibleFrames>=3)' "$prefix-stages.json"
  if [[ "$tree" == candidate ]]; then mv apps/web/dist "apps/web/dist-$TRIAL"; fi
done
