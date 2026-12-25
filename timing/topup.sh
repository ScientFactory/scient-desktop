#!/bin/bash
# After the series: alternate extra starts until each build has 8 with all 12 presses.
cd /c/bct/timing
until grep -q ALLSTARTS all.log; do sleep 5; done
valid(){ grep -lc '"kind":"result"' raw/$1-0[1-9]-calls.jsonl raw/$1-1[0-9]-calls.jsonl 2>/dev/null | wc -l; }
for k in 09 10 11 12; do
  P=$(valid pr); M=$(valid main); echo "valid pr $P main $M"
  [ $P -ge 8 ] && [ $M -ge 8 ] && break
  [ $P -lt 8 ] && ./onestart.sh pr pr-$k
  [ $M -lt 8 ] && ./onestart.sh base main-$k
done
echo TOPPEDUP
