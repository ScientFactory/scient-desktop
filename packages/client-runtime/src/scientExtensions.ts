import type {
  ConnectorProviderSupport,
  ConnectorStatus,
  ConnectorSummary,
  ConnectorTestResult,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import { msg, type M, type Msg } from "gt-i18n";

/** Shown after a row's name; healthy entries show nothing. `msg()` strings. */
const CONNECTOR_STATUS_TEXT: Readonly<Record<ConnectorStatus, string | null>> = {
  connected: null,
  "needs-auth": msg("Needs sign-in"),
  "needs-credential": msg("Needs credential"),
};

/** `msg()` strings: resolve them where they are shown. */
export const TEST_OUTCOME_LABELS: Readonly<Record<ConnectorTestResult["outcome"], string | Msg>> = {
  ok: msg("Reachable"),
  "needs-auth": msg("Needs sign-in"),
  "needs-setup": msg("Needs setup"),
  unreachable: msg("Unreachable"),
  error: msg({ context: "connector test outcome" })`Error`,
};

/** A turned-off connector says so first; otherwise its health. */
export function connectorStatusText(
  connector: Pick<ConnectorSummary, "status" | "enabled" | "lastError" | "local">,
  resolve: M,
) {
  if (!connector.enabled) return resolve(msg({ context: "connector status, turned off" })`Off`);
  if (connector.local?.problem !== undefined) return resolve(msg("Can't read its folder"));
  if (connector.local?.missingProgram !== undefined) return resolve(msg("Program not installed"));
  if (connector.local?.signIn?.state === "needs-user") return resolve(msg("Needs sign-in"));
  if (connector.local !== undefined && connector.local.missing.length > 0)
    return resolve(msg("Needs setup"));
  if (connector.local !== undefined && connector.lastError !== undefined)
    return resolve(msg("Stopped with an error"));
  const text = CONNECTOR_STATUS_TEXT[connector.status];
  return text === null ? null : resolve(text);
}

export interface ConnectorActions {
  /** The primary action appears only when a grant is needed. */
  readonly signIn: "sign-in" | null;
  readonly canTest: boolean;
}

/**
 * A refused or missing key cannot be repaired by sign-in. Test sends the key once more, so it
 * reconnects a connector whose key works again, for example after its headers were corrected.
 */
export function connectorActions(connector: Pick<ConnectorSummary, "status">) {
  const actions: Readonly<Record<ConnectorStatus, ConnectorActions>> = {
    connected: { signIn: null, canTest: true },
    "needs-auth": { signIn: "sign-in", canTest: false },
    "needs-credential": { signIn: null, canTest: true },
  };
  return actions[connector.status];
}

/** An agent the person has and can use now: installed, turned on and ready. */
export function providerAvailable(provider: ServerProvider): boolean {
  return (
    provider.enabled &&
    provider.installed &&
    (provider.status === "ready" || provider.status === "warning") &&
    provider.availability !== "unavailable"
  );
}

/** Connectors reach an agent only when its instance reports remote MCP support. */
export function connectorsReach(
  option: { readonly support: ConnectorProviderSupport | undefined } | null,
): boolean {
  if (option === null) return true;
  return option.support?.status === "supported" || option.support?.status === "conditional";
}
