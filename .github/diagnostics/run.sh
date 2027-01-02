#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
flags=()
case "$LANE" in
  browser) trials=(reference normal direct mask lines skills) ;;
  react) trials=(reference normal skills direct lines); flags=(--renders) ;;
  *) exit 2 ;;
esac
cd candidate
failed=0
for pass in 1 2; do
  for i in "${!trials[@]}"; do
    index="$i"
    if [[ "$pass" = 2 ]]; then index=$((${#trials[@]}-1-i)); fi
    export TRIAL="${trials[index]}"
    tree=candidate
    if [[ "$TRIAL" = reference ]]; then tree=reference; fi
    prefix="$root/measurements/$LANE-$TRIAL-$pass"
    export COUNTS_LOG="$RUNNER_TEMP/$LANE-$TRIAL-$pass.ndjson"
    : > "$COUNTS_LOG"
    echo "Measuring $LANE $TRIAL pass $pass"
    if node scripts/metrics/web/client-metrics.ts run --checkout "$root/$tree" --out "$prefix.json" --skip-build --switch-rounds 2 --long-turns 20 --cases short,long,working --loads none "${flags[@]}"; then
      jq -e '(.runs|length)==1 and (.runs[0].skipped|length)==0 and
        ([.runs[0].switches[].case]==["short","long","working","short","long","working"]) and
        all(.runs[0].switches[]; .contentMs!=null) and
        (.runs[0].idle|length)==2 and all(.runs[0].idle[]; .seconds>=9.9)' "$prefix.json" || failed=1
      if [[ "$LANE" = react ]]; then
        jq -e '.meta.minified==false and .runs[0].switches[1].renders.renders>0' "$prefix.json" || failed=1
      fi
    else
      failed=1
    fi
    jq -s '.' "$COUNTS_LOG" > "$prefix-counts.json" || failed=1
    jq -e 'length==2 and all(.[]; .trial==env.TRIAL and .LayoutCount!=null) and
      (if env.TRIAL=="reference" then true
       elif env.TRIAL=="direct" then .[0].end.bypass>0 and .[0].end.apply==0
       elif env.TRIAL=="skills" then .[0].end.reuse>0
       elif env.TRIAL=="lines" or env.TRIAL=="mask" then .[0].end.limits>0
       else .[0].end.apply>0 end)' "$prefix-counts.json" || failed=1
  done
done
exit "$failed"
