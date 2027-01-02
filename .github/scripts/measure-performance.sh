#!/usr/bin/env bash
# Both checkouts use the candidate's harness. Its comparison reports regressions with exit 1.
set -euo pipefail
out="$PWD/measurements/$1"
runner="$2"
shift 2
mkdir -p "$out"
cd candidate
status=0
node "$runner" ab "$PWD/../reference" "$PWD" "$@" --rounds 2 --out-dir "$out" \
  > "$out/report.md" 2> "$out/progress.log" || status=$?
cat "$out/progress.log" >&2
tee -a "$GITHUB_STEP_SUMMARY" < "$out/report.md"
for file in "$out"/{a,b}.json; do
  jq -e '(.runs | length) == 2 and all(.runs[]; (.skipped | length) == 0)' "$file" >/dev/null || {
    echo "::error::Incomplete benchmark or skipped workload in $file"
    exit 1
  }
  jq -r --arg side "$(basename "$file")" '[.runs[].loads[]?.landingPath // empty] | unique[] | "\($side) setup landed on \(.)"' "$file" >> "$GITHUB_STEP_SUMMARY"
done
if [[ "$status" == 1 ]] && grep -q '^Worse: ' "$out/progress.log"; then
  grep '^Worse: ' "$out/progress.log" >> "$GITHUB_STEP_SUMMARY"
  # Gate repeatable bundle growth against the PR base. Timing and cross-product differences are advisory.
  if [[ "${GITHUB_EVENT_NAME:-}" == pull_request && "${PERFORMANCE_BASELINE:-main}" == main ]] &&
    grep -Eq '^Worse: .*\.cold\.(scripts|scriptKiB)(,|$)' "$out/progress.log"; then
    echo "::error::Cold script count or size regressed. Inspect the bundle manifests and page loads."
    exit 1
  fi
  echo "::warning::Potential regression. Check the comparison and repeat on a quiet runner."
else
  exit "$status"
fi
