#!/usr/bin/env bash
set -euo pipefail
here="$PWD/probes/.github/diagnostics"
out="$PWD/measurements/live.json"
base=(--harness "$PWD/candidate" --home "$RUNNER_TEMP/live-fixtures" --large-files 300)
targets=(--target "reference=source:$PWD/reference" --target "normal=source:$PWD/candidate")
node "$here/live-workload.mjs" seed "${base[@]}" "${targets[@]}"
for test in direct local; do
  targets+=(--target "$test=source:$PWD/candidate")
done
node "$here/live-workload.mjs" run "${base[@]}" "${targets[@]}" --rounds 2 --only stream-scroll --out "$out"
jq -e '(.runs|length)==8 and all(.runs[]; (.failed|length)==0 and (.cases["stream-scroll"].streaming.within|length)==3)' "$out"
