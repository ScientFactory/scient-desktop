import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { connectorsReach, providerAvailable } from "@t3tools/client-runtime/scient-extensions";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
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

/** What this phone's changes to an environment's connectors leave to build on and to show. */
export interface ChangeLock {
  /** A change is on its way to the computer. */
  readonly sending: boolean;
  /** The last read of the list to land, when it began after this phone's last change ended. */
  readonly read?: ExtensionsInventory;
  /** The computer's answer to the last change: shown until that read lands, never built on. */
  readonly answer?: ExtensionsInventory;
}

/**
 * Sends a change built from `basis`, or refuses it (`undefined`) unless `basis` is a read that
 * began after this phone's last change ended. The computer replaces the list it is sent, so a
 * change built on an older one undoes the change before it. An answer is no basis either: it can
 * be older than its revision says, and the computer may have restarted since.
 */
export function sendChange<E>(
  registry: AtomRegistry.AtomRegistry,
  read: Atom.Atom<AsyncResult.AsyncResult<ExtensionsInventory, unknown>>,
  lock: Atom.Writable<ChangeLock>,
  basis: ExtensionsInventory,
  send: () => Promise<AtomCommandResult<ExtensionsInventory, E>>,
): Promise<AtomCommandResult<ExtensionsInventory, E>> | undefined {
  if (registry.get(lock).read !== basis) return undefined;
  const sent = send();
  registry.set(lock, { sending: true });
  return sent.then((result) => {
    registry.set(
      lock,
      result._tag === "Success" ? { sending: false, answer: result.value } : { sending: false },
    );
    // Drops every read in flight, so the next to land began here. A change that failed is
    // re-read too: it may have reached the computer.
    registry.refresh(read);
    return result;
  });
}

/** Call where each read of the list lands. A read that lands outside a change began after it. */
export function readLanded(
  registry: AtomRegistry.AtomRegistry,
  lock: Atom.Writable<ChangeLock>,
  inventory: ExtensionsInventory,
): void {
  if (!registry.get(lock).sending) registry.set(lock, { sending: false, read: inventory });
}

/** The list to show, and whether its controls must wait: `locked` unless it can be built on. */
export function shownInventory(read: ExtensionsInventory | null, lock: ChangeLock) {
  const inventory = lock.answer ?? read;
  return { inventory, locked: inventory === null || inventory !== lock.read };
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
