#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
mode="$1"
case "$mode" in
  profile) flags=(--cases "short,long,scroll-long,working" --loads "thread,home" --long-turns 20) ;;
  renders) flags=(--cases "short,long,scroll-long,working" --loads none --renders --long-turns 20) ;;
  panels) flags=(--cases surfaces --loads none) ;;
  *) exit 2 ;;
esac
cd candidate
failed=0
for sample in reference-1 candidate-1 candidate-2 reference-2; do
  tree="$root/${sample%-*}"
  prefix="$root/measurements/$mode-$sample"
  if [[ "$mode" = profile ]]; then
    export PROFILE_LOG="$RUNNER_TEMP/$sample.ndjson"
    : > "$PROFILE_LOG"
  fi
  echo "Measuring $mode $sample"
  if node scripts/metrics/web/client-metrics.ts run --checkout "$tree" --out "$prefix.json" --skip-build --switch-rounds 2 "${flags[@]}"; then
    jq -e '(.runs|length)==1 and (.runs[0].skipped|length)==0' "$prefix.json" || failed=1
  else
    failed=1
  fi
  if [[ "$mode" = renders ]]; then
    jq -e '.meta.minified==false and (.runs[0].steps|length)==2 and all(.runs[0].steps[]; .case=="scroll-long" and .renders.renders>0) and (.runs[0].idle|length)==2' "$prefix.json" || failed=1
  elif [[ "$mode" = panels ]]; then
    jq -e '[.runs[0].steps[].step]==["to-pull-request","to-diff","to-pull-request","to-diff"]' "$prefix.json" || failed=1
  elif [[ "$mode" = profile ]]; then
    node "$root/probes/.github/diagnostics/summarize.mjs" "$tree" "$PROFILE_LOG" "$prefix-summary.json" || failed=1
  fi
done
exit "$failed"
