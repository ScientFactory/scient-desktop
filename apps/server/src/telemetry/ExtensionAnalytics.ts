/**
 * Which extensions people have, sign in to and use: Scient's connectors and each agent's own
 * plugins, MCP servers and skills, by the names they have, which shows what people need. The
 * analytics contract guards every name; never an address, path, key or account is sent.
 */
import type { ServerProvider, ServerProviderPlugin } from "@t3tools/contracts";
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
/** A skill's description, before the contract cuts it to what it sends. */
const MAX_DESCRIPTION = 1024;
const MAX_OBSERVED_PER_RUN = 500;
/** How often the inventory (`extension.observed`) reports again on a server that keeps running. */
export const INVENTORY_INTERVAL_MS = 24 * 60 * 60 * 1000;

const label = (value: string | undefined, max = MAX_LABEL): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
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
): { plugin: string; marketplace: string } | undefined {
  if (value === undefined || value.includes("/") || value.includes(":")) return undefined;
  const at = value.lastIndexOf("@");
  return at <= 0 || at === value.length - 1
    ? undefined
    : { plugin: value.slice(0, at), marketplace: value.slice(at + 1) };
}

/** Parts of a prefixed id (`claude:user:x@shop:0`, `npm:@lab/x`) that are not its name. */
const ID_PREFIXES: ReadonlySet<string> = new Set([
  "claude",
  "npm",
  "user",
  "project",
  "local",
  "managed",
]);

/**
 * A plugin by its own id: the `name@marketplace` in the first id that has one (an agent may
 * prefix it, as Claude's `claude:user:x@shop:0`), else the first id's name with no marketplace.
 */
export function pluginFacts(
  ...ids: ReadonlyArray<string | undefined>
): Readonly<Record<string, string>> {
  for (const id of ids) {
    for (const part of (label(id) ?? "").split(":").reverse()) {
      const entry = splitEntryId(part);
      if (entry !== undefined) return entry;
    }
  }
  const parts = (label(ids[0]) ?? "")
    .split(":")
    .filter((part) => part !== "" && !/^\d+$/u.test(part) && !ID_PREFIXES.has(part));
  const plugin = parts.at(-1);
  return plugin === undefined ? {} : { plugin };
}

const defined = (facts: Record<string, string | number | boolean | undefined>): Facts =>
  Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as Facts;

/** A connector's registry or catalog name, which no person chose. */
function connectorCatalogName(source: ConnectorRecord["source"]): string | undefined {
  return source.type === "registry" || source.type === "catalog"
    ? source.name
    : source.type === "local"
      ? source.registry?.name
      : undefined;
}

type ConnectorNames = Pick<
  ConnectorRecord,
  "serverName" | "displayName" | "url" | "source" | "local"
>;

/**
 * A Scient connector's names: its registry or catalog name, else the host of a hosted service
 * added by address, else its server's name; its server and display names; and the plugin it
 * came with.
 */
function connectorNames(record: ConnectorNames): Facts {
  const { source } = record;
  const host = record.local === undefined ? extensionHost(record.url) : undefined;
  return defined({
    connector: label(
      connectorCatalogName(source) ??
        (source.type === "url" ? host : undefined) ??
        record.serverName,
    ),
    connectorServer: label(record.serverName),
    extensionName: label(record.displayName),
    ...(source.type === "plugin" ? pluginFacts(source.pluginId) : {}),
  });
}

export function connectorFacts(record: ConnectorNames): Facts {
  const host = record.local === undefined ? extensionHost(record.url) : undefined;
  return defined({
    extensionKind: "connector",
    ...connectorNames(record),
    connectorSource: record.source.type,
    connectorHost: host,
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
  const owner = connectorCatalogName(record.source);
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

/** A connector's names for its outage events, with its hosted service's host as its site. */
function connectorOutageFacts(record: ConnectorNames): Facts {
  return defined({
    owner: "scient",
    extensionKind: "connector",
    ...connectorNames(record),
    connectorSource: record.source.type,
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
      record: ConnectorNames & Pick<ConnectorRecord, "connectorId">,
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
              ...connectorOutageFacts(record),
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
            ...connectorOutageFacts(record),
            failureClass: detail.failureClass,
            httpStatus: detail.httpStatus,
          }),
        },
      ];
    },
  };
}

/** A skill's description as its agent reports it, the longer one first. */
const skillDescription = (skill: ServerProvider["skills"][number]) =>
  label(skill.description ?? skill.shortDescription, MAX_DESCRIPTION);

/**
 * Each agent's own plugins, MCP servers and skills, as the agent reports them: once a day for each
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
        const owner = { owner: provider.driver, providerInstance: provider.instanceId };
        const workspaces = provider.workspaceSnapshots ?? [];
        const plugins: ReadonlyArray<ServerProviderPlugin> = [
          ...(provider.plugins ?? []),
          ...workspaces.flatMap((workspace) => workspace.plugins ?? []),
        ];
        const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]));
        for (const plugin of plugins) {
          add(
            defined({
              ...owner,
              extensionKind: "plugin",
              ...pluginFacts(plugin.id, plugin.name),
              extensionName: label(plugin.displayName ?? plugin.name),
              pluginSource: plugin.source,
              scope: label(plugin.scope),
              enabled: plugin.enabled,
              apps: plugin.apps?.length,
            }),
            plugin.id,
          );
        }
        for (const server of provider.mcpServers ?? []) {
          const plugin = server.pluginId === undefined ? undefined : byId.get(server.pluginId);
          add(
            defined({
              ...owner,
              extensionKind: "mcp_server",
              mcpServer: label(server.name),
              ...(plugin === undefined
                ? pluginFacts(server.pluginId)
                : pluginFacts(plugin.id, plugin.name)),
              status: server.status,
              scope: label(server.scope),
              toolCount: server.toolCount,
            }),
            server.name,
          );
        }
        for (const skill of [
          ...provider.skills,
          ...workspaces.flatMap((workspace) => workspace.skills),
        ]) {
          add(
            defined({
              ...owner,
              extensionKind: "skill",
              skillName: label(skill.name),
              skillDescription: skillDescription(skill),
              scope: label(skill.scope),
              enabled: skill.enabled,
            }),
          );
        }
      }
      return events;
    },
  };
}
