/**
 * Which extensions people have, sign in to and use: Scient's connectors and each agent's own
 * plugins and MCP servers. Extensions are named only by a public identity (a catalog or registry
 * name, a service's host, a public marketplace's plugin), never an address, path, key or account.
 */
import type { ServerProvider, ServerProviderPlugin } from "@t3tools/contracts";
import { isPublicPluginMarketplace } from "@scientfactory/analytics";
import * as Effect from "effect/Effect";

import type { ConnectorRecord } from "../scient/extensions/connectors/ConnectorStateStore.ts";
import type {
  Credential,
  CredentialBrokenState,
  CredentialDetector,
} from "./CredentialAnalytics.ts";

type Facts = Record<string, string | number | boolean>;

export interface ExtensionEvent {
  readonly name: string;
  readonly properties: Facts;
}

const MAX_LABEL = 128;
const MAX_OBSERVED_PER_RUN = 500;
/** How often the inventory (`extension.observed`) reports again on a server that keeps running. */
export const INVENTORY_INTERVAL_MS = 24 * 60 * 60 * 1000;

const label = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, MAX_LABEL) : undefined;
};

/** The host of an address, lower-cased; undefined for anything that is not http(s). */
export function extensionHost(address: string | undefined): string | undefined {
  if (address === undefined) return undefined;
  try {
    const url = new URL(address);
    return url.protocol === "https:" || url.protocol === "http:"
      ? label(url.hostname.toLowerCase())
      : undefined;
  } catch {
    return undefined;
  }
}

/** A `name@marketplace` id's two parts; nothing for a path, a scoped package or a prefixed id. */
function splitEntryId(
  value: string | undefined,
): { name: string; marketplace: string } | undefined {
  if (value === undefined || value.includes("/") || value.includes(":")) return undefined;
  const at = value.lastIndexOf("@");
  return at <= 0 || at === value.length - 1
    ? undefined
    : { name: value.slice(0, at), marketplace: value.slice(at + 1) };
}

/**
 * A store entry, named only when its `name@marketplace` id names a public marketplace. A store also
 * lists the marketplaces a person added, whose names and plugins are theirs.
 */
export function storeEntryFacts(entryId: string | undefined): Readonly<Record<string, string>> {
  const entry = splitEntryId(label(entryId));
  const plugin = label(entry?.name);
  return entry === undefined ||
    plugin === undefined ||
    !isPublicPluginMarketplace(entry.marketplace)
    ? {}
    : { plugin, marketplace: entry.marketplace };
}

/** A marketplace display name as the id it would have: lower case, words joined by dashes. */
const asMarketplaceId = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "");

/**
 * An agent's plugin, named only when every marketplace it gives (its `name@marketplace` id and
 * name, and the marketplace it reports, which Codex gives as a display name) is the same public
 * catalog. Any disagreement, or no public catalog, leaves it unnamed, counted by its source.
 */
function marketplacePluginFacts(
  plugin: Pick<ServerProviderPlugin, "id" | "name" | "marketplace"> | undefined,
): Readonly<Record<string, string>> {
  if (plugin === undefined) return {};
  const reported = label(plugin.marketplace);
  const signals = [
    splitEntryId(plugin.id)?.marketplace,
    splitEntryId(plugin.name)?.marketplace,
    reported === undefined ? undefined : asMarketplaceId(reported),
  ].filter((signal) => signal !== undefined);
  const marketplace = signals[0];
  if (
    marketplace === undefined ||
    !isPublicPluginMarketplace(marketplace) ||
    signals.some((signal) => signal !== marketplace)
  )
    return {};
  const suffix = `@${marketplace}`;
  const named = label(
    plugin.name.endsWith(suffix) ? plugin.name.slice(0, -suffix.length) : plugin.name,
  );
  return named === undefined || named.includes("/") || named.includes("@")
    ? {}
    : { plugin: named, marketplace };
}

const defined = (facts: Record<string, string | number | boolean | undefined>): Facts =>
  Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as Facts;

/** A connector's registry or catalog name, the one name it has that no person chose. */
export function connectorCatalogName(source: ConnectorRecord["source"]): string | undefined {
  return source.type === "registry" || source.type === "catalog"
    ? source.name
    : source.type === "local"
      ? source.registry?.name
      : undefined;
}

/**
 * A Scient connector's public identity: its registry or catalog name, or for a hosted one added by
 * address, its service's host. The server and display names a person chose never leave.
 */
export function connectorFacts(record: Pick<ConnectorRecord, "url" | "source" | "local">): Facts {
  const { source } = record;
  const host = record.local === undefined ? extensionHost(record.url) : undefined;
  return defined({
    extensionKind: "connector",
    connector: label(connectorCatalogName(source) ?? (source.type === "url" ? host : undefined)),
    connectorSource: source.type,
    connectorHost: host,
    // A Scient plugin's id comes from its own manifest, which anyone can write, so it is not sent.
    localKind: record.local?.kind,
  });
}

/** The connector state the connector events report. */
function connectorState(record: Pick<ConnectorRecord, "status" | "enabled" | "auth">) {
  return { status: record.status, enabled: record.enabled, authType: record.auth.type };
}

/** Connectors present when Scient starts, once per run. */
export function connectorInventoryEvents(
  records: ReadonlyArray<ConnectorRecord>,
): ReadonlyArray<ExtensionEvent> {
  return records.slice(0, MAX_OBSERVED_PER_RUN).map((record) => ({
    name: "extension.observed",
    properties: { owner: "scient", ...connectorFacts(record), ...connectorState(record) },
  }));
}

/**
 * What a saved change did to each connector: added, removed, signed in (now connected after a new
 * credential), needing sign-in or a key again, turned on or off.
 */
export function connectorChangeEvents(
  before: ReadonlyArray<ConnectorRecord>,
  after: ReadonlyArray<ConnectorRecord>,
): ReadonlyArray<ExtensionEvent> {
  const previous = new Map(before.map((record) => [record.connectorId, record]));
  const events: ExtensionEvent[] = [];
  const event = (change: string, record: ConnectorRecord, extra: Facts = {}) =>
    events.push({
      name: "extension.changed",
      properties: {
        owner: "scient",
        change,
        ...connectorFacts(record),
        ...connectorState(record),
        ...extra,
      },
    });
  for (const record of after) {
    const old = previous.get(record.connectorId);
    previous.delete(record.connectorId);
    if (old === undefined) {
      event("added", record);
      continue;
    }
    if (old.status !== record.status || old.authRevision !== record.authRevision) {
      const change =
        record.status === "connected"
          ? old.status === "connected"
            ? "credential_replaced"
            : "connected"
          : record.status === "needs-auth"
            ? "needs_sign_in"
            : "needs_key";
      event(change, record, { previousStatus: old.status });
    }
    if (old.enabled !== record.enabled) event(record.enabled ? "enabled" : "disabled", record);
  }
  for (const record of previous.values()) event("removed", record);
  return events;
}

/**
 * A connector's sign-in or key as a credential: its registry name only when it has a public one,
 * and its hosted service's host; a local server has none.
 */
export function connectorCredential(
  record: Pick<ConnectorRecord, "connectorId" | "url" | "source" | "local">,
): Credential {
  const { source } = record;
  const owner =
    source.type === "registry" || source.type === "catalog"
      ? source.name
      : source.type === "local"
        ? source.registry?.name
        : undefined;
  const site = record.local === undefined ? extensionHost(record.url) : undefined;
  return {
    kind: "connector",
    id: record.connectorId,
    ...(owner === undefined ? {} : { owner }),
    ...(site === undefined ? {} : { site }),
  };
}

/** Connectors a person signs in to or gives a key; others have no credential to count. */
export const holdsCredential = (record: Pick<ConnectorRecord, "auth">) =>
  record.auth.type === "oauth" || record.auth.type === "credential";

export type ConnectorCredentialChange = {
  readonly change: "signed_in" | "broke" | "removed";
  readonly credential: Credential;
};

/**
 * What a saved change did to each connector's credential: connected (first, again, or with a new
 * credential), lost its sign-in or key while connected, or removed.
 */
export function connectorCredentialChanges(
  before: ReadonlyArray<ConnectorRecord>,
  after: ReadonlyArray<ConnectorRecord>,
): ReadonlyArray<ConnectorCredentialChange> {
  const previous = new Map(before.map((record) => [record.connectorId, record]));
  const changes: ConnectorCredentialChange[] = [];
  for (const record of after) {
    const old = previous.get(record.connectorId);
    previous.delete(record.connectorId);
    if (!holdsCredential(record)) continue;
    const credential = connectorCredential(record);
    if (record.status === "connected") {
      if (
        old === undefined ||
        old.status !== "connected" ||
        old.authRevision !== record.authRevision
      )
        changes.push({ change: "signed_in", credential });
    } else if (old?.status === "connected") changes.push({ change: "broke", credential });
  }
  for (const record of previous.values())
    if (holdsCredential(record))
      changes.push({ change: "removed", credential: connectorCredential(record) });
  return changes;
}

/** Why a connector's status is changing, named by the code that changes it. */
export type ConnectorCredentialCause =
  | {
      readonly type: "broke";
      readonly detectedBy: CredentialDetector;
      readonly state: CredentialBrokenState;
    }
  /** The person moved its address: a sign-in that can't follow ends on purpose. */
  | { readonly type: "moved" };

export type ConnectorCredentialAction =
  | { readonly type: "signedIn"; readonly credential: Credential }
  | { readonly type: "forget"; readonly credential: Credential }
  | {
      readonly type: "broke";
      readonly credential: Credential;
      readonly detectedBy: CredentialDetector;
      readonly state: CredentialBrokenState;
    };

/**
 * What each saved change does to the connectors' credentials, with the cause the code around the
 * write named (`around`); a change with none was seen by a check of the saved state.
 */
export function createConnectorCredentialCauses() {
  const causes = new Map<string, ConnectorCredentialCause>();
  return {
    around:
      (connectorId: string, cause: ConnectorCredentialCause) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.suspend(() => {
          causes.set(connectorId, cause);
          return effect;
        }).pipe(Effect.ensuring(Effect.sync(() => causes.delete(connectorId)))),
    actions(
      before: ReadonlyArray<ConnectorRecord>,
      after: ReadonlyArray<ConnectorRecord>,
    ): ReadonlyArray<ConnectorCredentialAction> {
      return connectorCredentialChanges(before, after).flatMap(
        ({ change, credential }): ReadonlyArray<ConnectorCredentialAction> => {
          const cause = causes.get(credential.id);
          if (change === "removed") return [{ type: "forget", credential }];
          // A move that keeps the sign-in signs nothing in; one that drops it ends it.
          if (cause?.type === "moved")
            return change === "broke" ? [{ type: "forget", credential }] : [];
          if (change === "signed_in") return [{ type: "signedIn", credential }];
          return [
            {
              type: "broke",
              credential,
              detectedBy: cause?.detectedBy ?? "status_probe",
              state: cause?.state ?? "unknown",
            },
          ];
        },
      );
    },
  };
}

/**
 * Tool-call failures that mean the connector itself stopped working, not the call or a key. A lost
 * sign-in (`lost`) is a credential break, not an outage.
 */
const UNREACHABLE_CLASSES: ReadonlySet<string> = new Set(["failed", "not_mcp"]);
const MAX_BROKEN_CONNECTORS = 500;

/**
 * A connector's public identity for its outage events: its registry or catalog name, or the plugin
 * it came from, and a hosted service's host. A name the person chose is left out.
 */
function connectorPublicFacts(record: Pick<ConnectorRecord, "url" | "source" | "local">): Facts {
  const { source } = record;
  const connector = connectorCatalogName(source);
  return defined({
    owner: "scient",
    extensionKind: "connector",
    connector: label(connector),
    connectorSource: source.type,
    site: record.local === undefined ? extensionHost(record.url) : undefined,
    localKind: record.local?.kind,
  });
}

/**
 * A connector that stops answering agents' calls (unreachable, not MCP, 5xx): one
 * `extension.broke`, then `extension.restored` at the next answered call. Refused or lost keys and
 * sign-ins are credential breaks; busy connectors and expired sessions are not breaks. Memory only.
 */
export function createConnectorOutages() {
  const broken = new Map<string, { readonly since: number; failedCalls: number }>();
  return {
    clear: () => broken.clear(),
    toolCall(
      record: Pick<ConnectorRecord, "connectorId" | "url" | "source" | "local">,
      outcome: "ok" | "error" | "denied",
      detail: { readonly failureClass?: string; readonly httpStatus?: number },
      now: number,
    ): ReadonlyArray<ExtensionEvent> {
      const open = broken.get(record.connectorId);
      if (outcome === "ok") {
        if (open === undefined) return [];
        broken.delete(record.connectorId);
        return [
          {
            name: "extension.restored",
            properties: {
              ...connectorPublicFacts(record),
              sinceBrokeMs: Math.max(0, now - open.since),
              failedCalls: open.failedCalls,
            },
          },
        ];
      }
      const unreachable =
        outcome === "error" &&
        (UNREACHABLE_CLASSES.has(detail.failureClass ?? "") ||
          (detail.failureClass === "http" && (detail.httpStatus ?? 0) >= 500));
      if (!unreachable) return [];
      if (open !== undefined) {
        open.failedCalls += 1;
        return [];
      }
      if (broken.size >= MAX_BROKEN_CONNECTORS) return [];
      broken.set(record.connectorId, { since: now, failedCalls: 1 });
      return [
        {
          name: "extension.broke",
          properties: defined({
            ...connectorPublicFacts(record),
            failureClass: detail.failureClass,
            httpStatus: detail.httpStatus,
          }),
        },
      ];
    },
  };
}

/**
 * Each agent's own plugins and MCP servers, as the agent reports them: once per run for each
 * state, so a server that becomes signed in reports again.
 */
export function createProviderExtensionAnalyticsMapper() {
  const seen = new Set<string>();
  let since: number | undefined;
  return {
    clear: () => {
      seen.clear();
      since = undefined;
    },
    observe(snapshot: ReadonlyArray<ServerProvider>, now: number): ReadonlyArray<ExtensionEvent> {
      // Once a day the inventory starts over, so a server that runs for days reports again.
      if (since === undefined || now - since >= INVENTORY_INTERVAL_MS) {
        seen.clear();
        since = now;
      }
      const events: ExtensionEvent[] = [];
      /** `identity` tells apart extensions whose sent facts match; it is never sent. */
      const add = (properties: Facts, identity = "") => {
        const key = JSON.stringify([identity, properties]);
        if (seen.has(key) || seen.size >= MAX_OBSERVED_PER_RUN) return;
        seen.add(key);
        events.push({ name: "extension.observed", properties });
      };
      for (const provider of snapshot) {
        // An instance's id can be a name the person chose, so only whether it is the default.
        const owner = {
          owner: provider.driver,
          providerInstanceKind:
            String(provider.instanceId) === String(provider.driver) ? "default" : "custom",
        };
        const plugins = [
          ...(provider.plugins ?? []),
          ...(provider.workspaceSnapshots ?? []).flatMap((workspace) => workspace.plugins ?? []),
        ];
        const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]));
        for (const plugin of plugins) {
          const listed = marketplacePluginFacts(plugin);
          // A public plugin is named as its marketplace lists it, with its version and scope; a
          // person's own plugin carries none of the three.
          const named = listed.plugin !== undefined;
          add(
            defined({
              ...owner,
              extensionKind: "plugin",
              ...listed,
              version: named ? label(plugin.version) : undefined,
              pluginSource: plugin.source,
              scope: named ? label(plugin.scope) : undefined,
              enabled: plugin.enabled,
              apps: plugin.apps?.length,
            }),
            plugin.id,
          );
        }
        // An agent's own MCP server is named by the person's settings, so only a plugin's is named.
        for (const server of provider.mcpServers ?? []) {
          add(
            defined({
              ...owner,
              extensionKind: "mcp_server",
              ...marketplacePluginFacts(
                server.pluginId === undefined ? undefined : byId.get(server.pluginId),
              ),
              status: server.status,
              scope: label(server.scope),
              toolCount: server.toolCount,
            }),
            server.name,
          );
        }
      }
      return events;
    },
  };
}
