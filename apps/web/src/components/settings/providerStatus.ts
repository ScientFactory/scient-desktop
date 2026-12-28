import { getProviderInstanceSummary as sharedSummary } from "@t3tools/client-runtime/provider-status";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource, msg } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import { providerStatusMessageText } from "../../scient/providerConnection/providerStatusMessageCopy";
// SCIENT-FORK:START — a custom endpoint names its server and where it was set, whatever else
// the card shows for the account.
export function providerEndpointText(
  auth: Pick<ServerProvider["auth"], "type" | "endpoint" | "endpointSource">,
  resolve: MessageResolver,
): string | null {
  if (auth.type !== "customEndpoint" || auth.endpoint === undefined) return null;
  const endpoint = auth.endpoint;
  if (auth.endpointSource === "claude-settings")
    return resolve(
      msg`Sends requests to ${{ endpoint }}. Set by ANTHROPIC_BASE_URL in Claude's settings.`,
    );
  if (auth.endpointSource === "environment")
    return resolve(
      msg`Sends requests to ${{ endpoint }}. Set by the ANTHROPIC_BASE_URL environment variable, in this provider's settings or on this computer.`,
    );
  return resolve(msg`Sends requests to ${{ endpoint }}.`);
}
// SCIENT-FORK:END

// SCIENT-FORK:START — keep installation diagnostics out of the row and show custom endpoints.
export function getProviderSummary(
  provider: ServerProvider | undefined,
  enabled = provider?.enabled ?? true,
  resolve: MessageResolver = mSource,
) {
  const summary = sharedSummary(provider, enabled, resolve);
  if (!enabled || !provider?.enabled || provider.status === "disabled") return summary;
  if (provider.availability === "unavailable") return summary;
  if (!provider.installed) return { ...summary, detail: null };
  if (provider.status === "warning" && provider.message) {
    return { ...summary, detail: providerStatusMessageText(provider.message, resolve) };
  }
  return summary;
}
// SCIENT-FORK:END
