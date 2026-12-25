#!/bin/bash
# Uncounted first start of each build, then PR and main alternately until each has 8 valid starts.
cd /c/bct/second
./onestart.sh pr warm-pr; ./onestart.sh base warm-main
valid(){ grep -l '"task":"timing"' raw/$1-[0-9][0-9]-calls.jsonl 2>/dev/null | wc -l; }
for k in 01 02 03 04 05 06 07 08 09 10 11 12; do
  P=$(valid pr); M=$(valid main); echo "valid: pr $P, main $M"; [ $P -ge 8 ] && [ $M -ge 8 ] && break
  [ $P -lt 8 ] && ./onestart.sh pr pr-$k
  [ $M -lt 8 ] && ./onestart.sh base main-$k
done
echo SERIESDONE
