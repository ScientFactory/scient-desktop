#!/usr/bin/env bash
# Runs a command and escapes what it prints outside ASCII: the runner's trace writer can crash on
# surrogate pairs in test output. Exits as the command does.
set -o pipefail
"$@" 2>&1 | python3 -u -c '
import sys
for line in sys.stdin:
    sys.stdout.write(line.encode("ascii", "backslashreplace").decode("ascii"))
'
