#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
mode="$1"
case "$mode" in
  profile) flags=(--cases "short,long,scroll-long" --loads "thread,home") ;;
  renders) flags=(--cases "short,long,scroll-long,working" --loads none --renders) ;;
  panels) flags=(--cases "medium,diff,surfaces,terminal,working" --loads none) ;;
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
  if [[ "$mode" = profile && -s "$PROFILE_LOG" ]]; then
    node "$root/probes/.github/diagnostics/summarize.mjs" "$tree" "$PROFILE_LOG" "$prefix-summary.json" || failed=1
  fi
done
exit "$failed"
