#!/bin/bash
# start.sh <base|pr> : fresh state, then `pnpm dev:desktop` in its own hidden console
set -e
L=$1; W=<worktrees>/bct-$L
. /c/bct/run/cleanenv.sh
export SCIENT_DEV_IDENTITY=off T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT=9477 T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=0
mkdir -p /c/bct/empty-agent-root; export SCIENT_AGENT_ROOT='C:\bct\empty-agent-root'
[ "$KEEP" = 1 ] || node /c/bct/evidence/driver/setup-app.mjs "$(cygpath -m $W)/.scient-next" 47820 "C:/bct/project-$L"
cd $W
powershell -NoProfile -Command "\$p = Start-Process cmd.exe -ArgumentList '/c pnpm dev:desktop > C:\\bct\\run\\app-$L.log 2>&1' -WorkingDirectory '$(cygpath -w $W)' -WindowStyle Hidden -PassThru; \$p.Id | Out-File -Encoding ascii C:\\bct\\run\\app-$L.pid"
cat /c/bct/run/app-$L.pid
