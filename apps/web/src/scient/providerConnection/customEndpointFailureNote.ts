import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/** Configuration identifies the intended destination even if no connection opened. */
export function customEndpointFailureNote(
  failure: Pick<OrchestrationV2ProviderFailure, "customEndpoint">,
  resolve: MessageResolver,
): string | null {
  const endpoint = failure.customEndpoint;
  if (endpoint === undefined) return null;
  return endpoint.source === "claude-settings"
    ? resolve(
        msg`Claude’s settings specify ${{ endpoint: endpoint.origin }} as the API address (ANTHROPIC_BASE_URL).`,
      )
    : resolve(
        msg`ANTHROPIC_BASE_URL in the provider or host environment sets the API address to ${{ endpoint: endpoint.origin }}.`,
      );
}
