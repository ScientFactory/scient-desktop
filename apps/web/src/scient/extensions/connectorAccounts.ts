import type {
  ConnectorAddInput,
  ConnectorSummary,
  DiscoverEntry,
} from "@t3tools/contracts/scient/extensions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";

import { installableRemotes } from "./extensionsView";

/**
 * Whether a person can add another account of this connection's service: a hosted connection
 * that signs in with an account. Local programs, plugin parts and servers with no account have
 * nothing to add another of.
 */
export function canAddAnotherAccount(connector: ConnectorSummary): boolean {
  if (connector.local !== undefined) return false;
  const source = connector.source.type;
  if (source !== "url" && source !== "registry" && source !== "catalog") return false;
  return connector.auth.type !== "none";
}

/**
 * Every live connection to the same hosted address, this one included, oldest first. The server
 * groups accounts of one service by address, so the address is what makes them siblings.
 */
export function sameServiceConnections(
  connector: ConnectorSummary,
  connectors: ReadonlyArray<ConnectorSummary>,
): ReadonlyArray<ConnectorSummary> {
  if (connector.local !== undefined) return [connector];
  const same = connectors.filter((item) => item.local === undefined && item.url === connector.url);
  const all = same.some((item) => item.connectorId === connector.connectorId)
    ? same
    : [...same, connector];
  return [...all].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.connectorId.localeCompare(b.connectorId),
  );
}

/** How one account of a service is told apart from the others: its label, else its name. */
export function accountName(connector: Pick<ConnectorSummary, "accountLabel" | "displayName">) {
  return connector.accountLabel ?? connector.displayName;
}

/** The options the add forms send; absent ones are left out so the server keeps its defaults. */
export function addOptions(options: {
  readonly projectId: ProjectId | null;
  readonly accountLabel?: string | undefined;
}): Pick<ConnectorAddInput, "projectId" | "accountLabel"> {
  const accountLabel = options.accountLabel?.trim().slice(0, 64);
  return {
    ...(options.projectId === null ? {} : { projectId: options.projectId }),
    ...(accountLabel ? { accountLabel } : {}),
  };
}

/**
 * The endpoint a second account of `connector` starts on: the address it already uses, when the
 * entry offers it or the person filled it in from a template. Addresses are not credentials.
 */
export function anotherAccountRemote(
  entry: DiscoverEntry | null,
  connector: ConnectorSummary,
): string {
  if (entry === null || entry.address) return connector.url;
  const remotes = installableRemotes(entry);
  return (
    remotes.find((remote) => remote.url === connector.url)?.url ?? remotes[0]?.url ?? connector.url
  );
}
