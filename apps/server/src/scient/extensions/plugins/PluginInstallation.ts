// What makes a package an installed plugin's update (`isSamePackage`), and a connector one of its
// servers' (`matchServers`). Neither is ever taken from a shared name or address alone.
import {
  AgentPluginIdentity,
  compareAgentPlugins,
  ConnectorAgents,
  ConnectorId,
} from "@t3tools/contracts/scient/extensions";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { GrantScope } from "@t3tools/contracts/scient/secrets";
import * as Schema from "effect/Schema";

import type { ConnectorChoice } from "../ExtensionsServices.ts";

export const Sha256Digest = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u));

export const OwnedConnector = Schema.Struct({
  connectorId: ConnectorId,
  /**
   * What it is for: a hosted server's declared URL, or `stdio:<name>:<sha256>` of a package's
   * stdio server definition.
   */
  url: TrimmedNonEmptyString,
  /** Exact names this hosted server has had in the package, including older native copies. */
  serverNames: Schema.optional(Schema.Array(Schema.String)),
  /**
   * From earlier versions, where turning a plugin off also cleared the person's own switch: this
   * one was on before. Read once, when the connector's record tells the two apart, then dropped.
   */
  held: Schema.optional(Schema.Literal(true)),
  /** What the person chose for it, noted once it is no longer connected. */
  choice: Schema.optional(
    Schema.Struct({
      enabled: Schema.Boolean,
      availability: GrantScope,
      agents: Schema.optional(ConnectorAgents),
    }),
  ),
  /** The person had removed it when its server left the package. */
  removed: Schema.optional(Schema.Literal(true)),
});
export type OwnedConnector = typeof OwnedConnector.Type;

/** A plugin that was removed, kept so that the same plugin added again has the person's choices. */
export const UninstalledPlugin = Schema.Struct({
  pluginId: Schema.String,
  /** Its installation, which its saved skill choices name. */
  owner: TrimmedNonEmptyString,
  digest: Sha256Digest,
  identity: Schema.optional(AgentPluginIdentity),
  source: Schema.optional(TrimmedNonEmptyString),
  /** Servers the person had turned off or limited. Their connectors and sign-ins are gone. */
  servers: Schema.Array(OwnedConnector),
});
export type UninstalledPlugin = typeof UninstalledPlugin.Type;

/** What tells one package of a name from another. */
export interface PackageEvidence {
  readonly identity: AgentPluginIdentity;
  readonly digest: string;
  /** Where it was installed from: a folder, or an agent and its plugin id. */
  readonly source?: string | undefined;
}

/**
 * Whether two packages of one name are the same plugin, in any version: the same maker, the same
 * content, or the same place when at most one of them names its maker.
 */
export const isSamePackage = (known: PackageEvidence, offered: PackageEvidence): boolean => {
  if (known.digest === offered.digest) return true;
  const makers = compareAgentPlugins(known.identity, offered.identity);
  return (
    makers === "same" ||
    (makers === "unknown" && known.source !== undefined && known.source === offered.source)
  );
};

/** An address as it compares; Scient's own keys as they are. */
export const serverKey = (stored: string) => {
  if (!/^https?:/iu.test(stored) || !URL.canParse(stored)) return stored;
  const url = new URL(stored);
  url.hash = "";
  return url.href;
};

/** A `stdio:<name>:<sha256>` key's server name. */
export const stdioName = (key: string) =>
  key.startsWith("stdio:") ? key.slice("stdio:".length, -":".length - 64) : undefined;

export const isDefaultChoice = (choice: ConnectorChoice) =>
  choice.enabled && choice.availability.type === "all-projects" && choice.agents === undefined;

interface DeclaredServer {
  readonly key: string;
  readonly displayName: string;
}

/**
 * Which of an installation's connectors serves each server the package declares now: one to one,
 * live connectors before removed ones. The address it really has counts first, since the person may
 * have changed it, then what it was made for, then the server's name.
 */
export const matchServers = <Server extends DeclaredServer>(input: {
  readonly servers: ReadonlyArray<Server>;
  readonly owned: ReadonlyArray<OwnedConnector>;
  /** Servers of this installation that have no connector now (`OwnedConnector.choice`). */
  readonly unconnected: ReadonlyArray<OwnedConnector>;
  /** Where each live connector really is. */
  readonly live: ReadonlyMap<ConnectorId, string>;
  readonly namesOf: (entry: OwnedConnector) => ReadonlyArray<string>;
}) => {
  const { servers, live, namesOf } = input;
  const matched = new Map<Server, OwnedConnector>();
  const used = new Set<ConnectorId>();
  const claim = (
    entries: ReadonlyArray<OwnedConnector>,
    serves: (entry: OwnedConnector, server: Server) => boolean,
  ) => {
    for (const server of servers) {
      if (matched.has(server)) continue;
      const entry = entries.find((item) => !used.has(item.connectorId) && serves(item, server));
      if (entry === undefined) continue;
      matched.set(server, entry);
      used.add(entry.connectorId);
    }
  };
  const byKey = (entry: OwnedConnector, server: Server) => serverKey(entry.url) === server.key;
  const byName = (entry: OwnedConnector, server: Server) =>
    namesOf(entry).includes(server.displayName);
  const at = (entry: OwnedConnector, server: Server) =>
    serverKey(live.get(entry.connectorId) ?? "") === server.key;
  const connected = input.owned.filter((entry) => live.has(entry.connectorId));
  claim(connected, (entry, server) => at(entry, server) && byKey(entry, server));
  claim(connected, at);
  claim(connected, byKey);
  claim(connected, byName);
  const removed = input.owned.filter((entry) => !live.has(entry.connectorId));
  for (const entries of [removed, input.unconnected]) {
    claim(entries, byKey);
    claim(entries, byName);
  }
  return {
    matched,
    /** Connectors whose server the package no longer has. */
    left: input.owned.filter(
      (entry, index) =>
        !used.has(entry.connectorId) &&
        input.owned.findIndex((other) => other.connectorId === entry.connectorId) === index,
    ),
    unconnected: input.unconnected.filter((entry) => !used.has(entry.connectorId)),
  };
};
