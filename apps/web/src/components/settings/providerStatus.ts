import { getProviderSummary as sharedSummary } from "@t3tools/client-runtime/provider-status";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource, msg } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import { providerStatusMessageText } from "../../scient/providerConnection/providerStatusMessageCopy";
import type { ProviderStatusKey } from "@t3tools/client-runtime/provider-status";

export const PROVIDER_STATUS_STYLES = {
  disabled: {
    dot: "bg-muted-foreground/50",
  },
  error: {
    dot: "bg-destructive",
  },
  neutral: {
    dot: "bg-muted-foreground",
  },
  ready: {
    dot: "bg-success",
  },
  warning: {
    dot: "bg-warning",
  },
} as const satisfies Record<ProviderStatusKey, { readonly dot: string }>;

// SCIENT-FORK:START — a custom endpoint names its server and where it was set, whatever else
// the card shows for the account.
function providerEndpointText(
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
  resolve: MessageResolver = mSource,
) {
  const summary = sharedSummary(provider, resolve);
  if (!provider?.enabled || provider.status === "disabled") return summary;
  if (!provider.installed) return { ...summary, detail: null };
  if (provider.status === "warning" && provider.message) {
    return { ...summary, detail: providerStatusMessageText(provider.message, resolve) };
  }
  if (provider.status === "ready" && provider.auth.status === "authenticated") {
    const endpoint = providerEndpointText(provider.auth, resolve);
    if (endpoint)
      return { ...summary, detail: [summary.detail, endpoint].filter(Boolean).join(" ") };
  }
  return summary;
}
// SCIENT-FORK:END
