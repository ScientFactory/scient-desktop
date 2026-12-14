// SCIENT-OWNED: narrow, server-authoritative preflight for unattended desktop updates.
import {
  isLiveSubagentShell,
  type AuthSessionId,
  type ClientActivityLease,
  type TerminalSummary,
} from "@t3tools/contracts";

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
