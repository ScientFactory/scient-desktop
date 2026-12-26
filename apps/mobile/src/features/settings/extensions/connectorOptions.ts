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
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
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

/** The computer's answer to this phone's last change, and the connection it arrived over. */
export interface SavedAnswer {
  readonly inventory: ExtensionsInventory;
  /** The count of connections to the computer when it arrived. */
  readonly session: number;
}

/**
 * Keeps a change's answer until a read that began after it lands. Refreshing drops every read
 * in flight, so the next one to land began here; one that began before the change can be older
 * than it. Revisions can't order the two: the computer reads its list before its revision, so
 * an answer can carry the revision of a later list, and the count restarts with the computer.
 */
export function keepAnswer(
  registry: AtomRegistry.AtomRegistry,
  read: Atom.Atom<AsyncResult.AsyncResult<ExtensionsInventory, unknown>>,
  kept: Atom.Writable<SavedAnswer | undefined>,
  answer: SavedAnswer,
): void {
  registry.refresh(read);
  registry.set(kept, answer);
  const stop = registry.subscribe(read, (result) => {
    if (result._tag !== "Success" || result.waiting) return;
    stop();
    // A later change's answer waits for its own read.
    if (registry.get(kept) === answer) registry.set(kept, undefined);
  });
}

/**
 * The list to show and to build the next change from: the last read, or a change's answer while
 * it is kept. Over a new connection there is neither until its first read lands: the read is
 * older than the change, and the computer may have changed since the answer.
 */
export function latestInventory(
  read: ExtensionsInventory,
  answer: SavedAnswer | undefined,
  session: number,
): ExtensionsInventory | null {
  if (answer === undefined) return read;
  return answer.session === session ? answer.inventory : null;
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
