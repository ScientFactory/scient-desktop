#!/bin/bash
cd /c/bct/timing; for i in $(seq 1 360); do [ $(cat "$1" | grep -c '^install [a-z]* 0') = 2 ] && break; sleep 10; done; [ $i = 360 ] && { echo "INSTALL FAILED"; exit 1; }
for b in base pr; do n=main; [ $b = pr ] && n=pr; ./onestart.sh $b warm-$n-00 || exit 1; done
echo WARMED; for i in $(seq 1 60); do [ -e go ] && break; sleep 5; done
for k in 1 2 3 4 5 6 7 8; do ./onestart.sh pr pr-0$k; ./onestart.sh base main-0$k; done; echo ALLSTARTS
