// What makes a package an installed plugin's update (`isSamePackage`), and a connector one of its
// servers' (`matchServers`). Neither is ever taken from a shared name or address alone.
import {
  AgentPluginMaker,
  compareAgentPluginMakers,
  ConnectorId,
  statesNoAgentPluginMaker,
} from "@t3tools/contracts/scient/extensions";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

export const Sha256Digest = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u));

/**
 * A server of an installation and the id its connector has for good. What the person chose is in
 * the connector store under that id, and nowhere else.
 */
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
  /**
   * Its connector is still to be made or brought back. `despite` is when the person removed it, if
   * they asked for it again since: any other removal is a later one, and wins.
   */
  pending: Schema.optional(Schema.Struct({ despite: Schema.optional(Schema.String) })),
  /** Scient could not make its connector. The next install or update tries again. */
  refused: Schema.optional(Schema.Literal(true)),
  /**
   * An earlier version noted one connector for two servers. This one may be this server's: it is
   * kept, and never used, until the person removes it or the plugin.
   */
  doubtful: Schema.optional(Schema.Literal(true)),
});
export type OwnedConnector = typeof OwnedConnector.Type;

/** A plugin that was removed, kept so that the same plugin added again has the person's choices. */
export const UninstalledPlugin = Schema.Struct({
  pluginId: Schema.String,
  /** Its installation, which its saved skill choices name. */
  owner: TrimmedNonEmptyString,
  adoptsUnmarkedChoices: Schema.optional(Schema.Literal(true)),
  digest: Sha256Digest,
  /** As on an installed one: absent for a `scient.plugin.json` bundle. */
  format: Schema.optional(Schema.Literal("agent-plugins")),
  maker: AgentPluginMaker,
  source: Schema.optional(TrimmedNonEmptyString),
  servers: Schema.Array(OwnedConnector),
});
export type UninstalledPlugin = typeof UninstalledPlugin.Type;

/** What tells one package of a name from another. */
export interface PackageEvidence {
  /** For an installation: its established maker, whatever its latest version says. */
  readonly maker: AgentPluginMaker;
  readonly digest: string;
  /** Where it was installed from: a folder, or an agent and its plugin id. */
  readonly source?: string | undefined;
}

/**
 * Whether two packages of one name are the same plugin, in any version: the same maker, the same
 * content, or the same place when neither names a maker. A place never speaks against a maker.
 */
export const isSamePackage = (known: PackageEvidence, offered: PackageEvidence): boolean =>
  known.digest === offered.digest ||
  compareAgentPluginMakers(known.maker, offered.maker) === "same" ||
  (statesNoAgentPluginMaker(known.maker) &&
    statesNoAgentPluginMaker(offered.maker) &&
    known.source !== undefined &&
    known.source === offered.source);

/** An installation's maker once it has `offered` too: what is known stays, what was not is added. */
export const establishedMaker = (
  known: AgentPluginMaker,
  offered: AgentPluginMaker,
): AgentPluginMaker => {
  const both = (field: keyof AgentPluginMaker) => {
    const value = known[field];
    return value === undefined || "cut" in value ? (offered[field] ?? value) : value;
  };
  const [author, repository] = [both("author"), both("repository")];
  return {
    ...(author === undefined ? {} : { author }),
    ...(repository === undefined ? {} : { repository }),
  };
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

interface DeclaredServer {
  readonly key: string;
  readonly displayName: string;
}

/**
 * Which of an installation's connectors serves each server the package declares now: one to one,
 * live connectors before others. The address it really has counts first, since the person may
 * have changed it, then what it was made for, then the server's name.
 */
export const matchServers = <Server extends DeclaredServer>(input: {
  readonly servers: ReadonlyArray<Server>;
  readonly owned: ReadonlyArray<OwnedConnector>;
  /** Of servers an earlier version had. */
  readonly former: ReadonlyArray<OwnedConnector>;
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
  for (const entries of [
    input.owned.filter((entry) => !live.has(entry.connectorId)),
    input.former,
  ]) {
    claim(entries, byKey);
    claim(entries, byName);
  }
  return {
    matched,
    /** Those whose server the package does not have. */
    left: [...input.owned, ...input.former].filter((entry) => !used.has(entry.connectorId)),
  };
};
