import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { connectorsReach, providerAvailable } from "@t3tools/client-runtime/scient-extensions";
import type {
  ConnectorProviderSupport,
  ConnectorSummary,
  ConnectorUpdateInput,
  ExtensionsInventory,
} from "@t3tools/contracts/scient/extensions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { isLoopbackHost } from "@t3tools/shared/preview";

/**
 * The vendor redirects to /oauth/connectors/callback on the active origin. Connect's
 * managed HTTPS tunnel serves that route without app credentials. A forwarded loopback
 * port on the computer isn't reachable from the phone's browser.
 */
export function phoneCallbackOrigin(
  route: PreparedConnection["target"]["_tag"],
  httpBaseUrl: string,
): string | null {
  if (route !== "BearerConnectionTarget" && route !== "RelayConnectionTarget") return null;
  try {
    const url = new URL(httpBaseUrl);
    const host = url.hostname.replace(/\.$/, "");
    if (
      url.protocol !== "https:" ||
      isLoopbackHost(host) ||
      host.endsWith(".localhost") ||
      /^127\.\d+\.\d+\.\d+$/.test(host) ||
      url.href !== url.origin + "/"
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * The phone can't finish the sign-in this connector is waiting for. A signed-in connector
 * needs none, even where this connection could not start one.
 */
export function needsComputerSignIn(
  { auth, status, local }: Pick<ConnectorSummary, "auth" | "status" | "local">,
  callbackOrigin: string | null,
): boolean {
  return (
    (auth.type === "oauth" && status === "needs-auth" && callbackOrigin === null) ||
    (auth.type === "source-control" && status === "needs-credential") ||
    local?.signIn?.state === "needs-user"
  );
}

/**
 * What the next change is built from: the list as last read, or the answer to this page's own
 * change when the read is older. A change's answer can carry the revision the list already had,
 * because the computer counts revisions after it saves, so an equal revision keeps the answer.
 */
export function latestInventory(
  read: ExtensionsInventory,
  answer: ExtensionsInventory | undefined,
): ExtensionsInventory {
  return answer !== undefined && answer.revision >= read.revision ? answer : read;
}

export function connectorAgents(
  providers: readonly ServerProvider[],
  support: readonly ConnectorProviderSupport[],
) {
  return providers.filter(
    (provider) =>
      providerAvailable(provider) &&
      connectorsReach({
        support: support.find((item) => item.providerInstanceId === provider.instanceId),
      }),
  );
}

export function toggleSelection<T>(ids: readonly T[], id: T, on: boolean) {
  const rest = ids.filter((other) => other !== id);
  return on ? [...rest, id] : rest;
}

/** Choosing this account is a distinct server operation. Availability alone cannot override another choice. */
export function projectChange(
  connector: Pick<ConnectorSummary, "withheldIn" | "availability">,
  projects: readonly ProjectId[],
  projectId: ProjectId,
  on: boolean,
): Pick<ConnectorUpdateInput, "projectChoice" | "availability"> {
  if (on && connector.withheldIn?.includes(projectId))
    return { projectChoice: { projectId, chosen: true } };
  const selected =
    connector.availability.type === "projects" ? connector.availability.projectIds : projects;
  return {
    availability: {
      type: "projects",
      projectIds: toggleSelection(
        selected.filter((id) => projects.includes(id)),
        projectId,
        on,
      ),
    },
  };
}
