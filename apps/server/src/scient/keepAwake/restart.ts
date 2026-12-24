// SCIENT-OWNED: narrow, server-authoritative preflight for unattended desktop updates.
import { isLiveSubagentShell } from "@t3tools/contracts/orchestrationV2";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type { ClientActivityLease } from "@t3tools/contracts/background";
import type { TerminalSummary } from "@t3tools/contracts/terminal";

export function canRestart(
  localSession: AuthSessionId,
  threads: ReadonlyArray<Parameters<typeof isLiveSubagentShell>[0]>,
  terminals: ReadonlyArray<Pick<TerminalSummary, "status" | "hasRunningSubprocess">>,
  leases: ReadonlyArray<
    Pick<ClientActivityLease, "recentlyInteracted" | "sessionId" | "visible" | "focused">
  >,
): boolean {
  return (
    !threads.some((thread) =>
      isLiveSubagentShell({
        ...thread,
        pendingBackgroundTasks:
          thread.pendingBackgroundTasks?.filter((task) => task.kind !== "monitor") ?? [],
      }),
    ) &&
    !terminals.some((term) => term.status === "starting" || term.hasRunningSubprocess) &&
    !leases.some(
      (lease) =>
        lease.sessionId !== localSession &&
        (lease.recentlyInteracted || (lease.visible && lease.focused)),
    )
  );
}
