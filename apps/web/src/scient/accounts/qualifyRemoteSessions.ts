import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AccountsQualifyCase } from "@t3tools/contracts/scient/accounts";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { accountsState } from "./accountsState";
import { runQuietly } from "./quietCommands";

declare global {
  interface Window {
    /** Dev desktops only: `qualify-session-copy.mjs --environment <id>` runs this. */
    scientQualifyRemoteSessions?: (
      environmentId: string,
    ) => Promise<ReadonlyArray<AccountsQualifyCase> | null>;
  }
}

/** Dev builds only, where the desktop offers its own qualification too. */
export function offerRemoteQualification(registry: AtomRegistry.AtomRegistry) {
  if (!import.meta.env.DEV || !window.desktopBridge?.accounts?.qualifySessionCopy) return;
  window.scientQualifyRemoteSessions = async (environmentId) => {
    const result = await runQuietly(
      registry,
      accountsState.sessionsQualify,
      EnvironmentId.make(environmentId),
      {},
    );
    return result._tag === "Success" ? result.value : null;
  };
}
