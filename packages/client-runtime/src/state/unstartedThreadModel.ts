import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import { defaultInstanceIdForDriver } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveSelectableModel } from "@t3tools/shared/model";

import type { EnvironmentThreadShell } from "./models.ts";
import { isProviderCheckPending } from "./providerInstanceDisplay.ts";

/**
 * An unstarted thread's model is only a seed, such as the Codex default of the thread the server
 * makes at startup. A seed whose provider instance is removed, disabled, or known not to be
 * installed (not one still being checked) gives way to the client's default for a new thread.
 * SCIENT-FORK: so does the startup seed when the Codex installed doesn't offer that model.
 */
export function resolveUnstartedThreadModelSelection(
  thread: Pick<EnvironmentThreadShell, "modelSelection" | "latestRun" | "itemCount" | "runtime">,
  providers: ReadonlyArray<ServerProvider>,
  resolveDefault: () => ModelSelection | null,
): ModelSelection {
  const selection = thread.modelSelection;
  if (thread.latestRun !== null || thread.itemCount > 0 || thread.runtime) return selection;
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  const unusable =
    provider === undefined
      ? providers.length > 0
      : !provider.enabled ||
        provider.status === "disabled" ||
        // SCIENT-FORK:START — exactly the seed: a pick on another instance or with options stays.
        (provider.driver === "codex" &&
          selection.instanceId === defaultInstanceIdForDriver(provider.driver) &&
          !selection.options?.length &&
          provider.status === "ready" &&
          selection.model === DEFAULT_MODEL &&
          provider.models.length > 0 &&
          resolveSelectableModel(provider.driver, selection.model, provider.models) === null) ||
        // SCIENT-FORK:END
        (!provider.installed && !isProviderCheckPending(provider));
  return (unusable ? resolveDefault() : null) ?? selection;
}
