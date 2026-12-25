#!/bin/bash
# onestart.sh <base|pr> <name> : one full start of an unmodified build with new state, the ticking page first, then stop.
# The page is opened 60 s after the server first answered, and only once the window shows the thread.
L=$1; N=$2; W=<worktrees>/bct-$L; O=/c/bct/second; RAW=$O/raw; OPEN_AFTER=60; cd /c/bct/run
[ -z "$(git -C $W status --porcelain)" ] || { echo "NOT CLEAN $N"; exit 1; }
[ -d $W/.scient-next ] && rm -rf $W/.scient-next
rm -f app-$L.log thread-$L.json
date +"%T start $L $N $(git -C $W rev-parse HEAD)"; bash start.sh $L >/dev/null || exit 1
for i in $(seq 1 90); do S=$(sed -nE 's/.*serverPort=([0-9]+) webPort.*/\1/p' app-$L.log 2>/dev/null | tail -1); [ -n "$S" ] && break; sleep 1; done
for i in $(seq 1 1200); do curl -sf -m 2 http://127.0.0.1:$S/.well-known/t3/environment >/dev/null && break; sleep 0.3; done
UP=$(date +%s%3N)
for i in $(seq 1 300); do curl -s -m 3 http://127.0.0.1:9477/json/list | grep -q "scient-next-dev:" && break; sleep 0.5; done
typeperf '\Processor(_Total)\% Processor Time' '\PhysicalDisk(_Total)\% Disk Time' -si 5 -sc 50 > $RAW/$N-load.csv 2>/dev/null &
bash cli.sh $L project add "C:/bct/project-$L" --title "Browser test" >/dev/null 2>&1
bash cli.sh $L thread start "C:/bct/project-$L" "Run the browser test script" --title "Browser click test" --provider testAgent --model test --json 2>/dev/null | tail -1 > thread-$L.json
for i in $(seq 1 40); do curl -sf -m 2 http://127.0.0.1:47820/tools >/dev/null && break; sleep 1; done
( . ./cleanenv.sh; E=$(curl -s http://127.0.0.1:$S/.well-known/t3/environment | grep -oE '"environmentId":"[^"]+"' | cut -d'"' -f4); node show.mjs $L $E >/dev/null 2>&1
SHOWN=$(date +%s%3N); LEFT=$(( UP + OPEN_AFTER*1000 - SHOWN )); [ $LEFT -gt 0 ] && sleep $(printf '%d.%03d' $((LEFT/1000)) $((LEFT%1000)))
OPEN=$(date +%s%3N); echo "{\"start\":\"$N\",\"sha\":\"$(git -C $W rev-parse HEAD)\",\"serverAnswered\":$UP,\"threadShown\":$SHOWN,\"driverStarted\":$OPEN}" > $RAW/$N-meta.json
timeout 400 node /c/bct/evidence/driver/driver.mjs time2-$N 47820 9477 timing > $RAW/$N-driver.txt 2>&1; echo "shown +$(( (SHOWN-UP)/1000 )) opened +$(( (OPEN-UP)/1000 )) driver $?" )
curl -s -m 5 http://127.0.0.1:47820/end >/dev/null; sleep 1
powershell -NoProfile -ExecutionPolicy Bypass -File stop.ps1 -ConsolePid $(cat app-$L.pid)
for i in $(seq 1 40); do netstat -ano | grep -qE ":(9477|47820|$S) .*LISTEN" || break; sleep 1; done
sleep 2; mv /c/bct/evidence/calls-time2-$N.jsonl $RAW/$N-calls.jsonl; cp app-$L.log $O/trace/$N-app.log
cp $W/.scient-next/scient-next-dev/logs/server.trace.ndjson $O/trace/$N.ndjson; cp $W/.scient-next/scient-next-dev/logs/event-loop-stalls.ndjson $O/trace/$N-stalls.ndjson 2>/dev/null; rm -f /c/bct/evidence/shots/time2-*
grep -oE '\] .* \([0-9]+ ms\)$' $RAW/$N-driver.txt | grep -oE '\([0-9]+' | tr -d '(' | tr '\n' ' '; date +"%T done $N"
