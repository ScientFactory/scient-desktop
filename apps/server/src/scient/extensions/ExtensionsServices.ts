/**
 * Service boundaries of Scient Extensions. Each service has one owning module
 * that provides its `layer`; consumers depend only on these tags.
 * See docs/internals/scient-extensions.md.
 */
import type {
  ConnectorAddInput,
  ConnectorAddResult,
  ConnectorExport,
  ConnectorExportInput,
  ConnectorId,
  ConnectorRemoveInput,
  RemovedConnectorSummary,
  ConnectorStartSignInInput,
  ConnectorStartSignInResult,
  ConnectorSummary,
  ConnectorTestInput,
  ConnectorUndoInput,
  LocalBundleInspectInput,
  LocalImportablesResult,
  LocalInspection,
  ConnectorTestResult,
  ConnectorUpdateInput,
  DiscoverCatalog,
  DiscoverCatalogInput,
  DiscoverEntry,
  DiscoverEntryInput,
  DiscoverPage,
  DiscoverSearchInput,
  ExtensionDeliveryReceipt,
  ExtensionDeliverySkipReason,
  ExtensionsChangedEvent,
  ExtensionsDiagnostic,
  ExtensionsError,
  ProviderPluginActionInput,
  ProviderPluginActionResult,
  ScientPluginRemoveInput,
  ScientPluginSetEnabledInput,
  ScientPluginSummary,
} from "@t3tools/contracts/scient/extensions";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import type {
  CheckInput,
  CheckResult,
  LocalConnectorAuthoring,
} from "./connectors/LocalConnectorAuthoring.ts";
import type {
  DevConnectorLease,
  DevConnectorLeaseRequest,
} from "./connectors/DevConnectorLease.ts";

/** Where an agent's chat runs, for a connector that runs in the project folder. */
export interface ConnectorLocation {
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly worktreePath: string | null;
}

/** A connector eligible for a session before adapter transport checks. */
export interface EligibleConnector {
  readonly pluginId?: string;
  readonly connectorId: ConnectorId;
  readonly serverName: string;
  readonly displayName: string;
  /** An intentional extra connection's label (`ConnectorAddInput.accountLabel`). */
  readonly accountLabel?: string;
  /** Credential generation: reconnect bumps it so providers refresh stale empty tool catalogs. */
  readonly authRevision?: number;
  /** Its service speaks MCP 2026-07-28. */
  readonly modern?: boolean;
  /** Proves which endpoint and account it reaches (see `ConnectorIdentity.ts`); absent when unproven. */
  readonly serviceIdentity?: string;
}

export interface ConnectorDeliveryResolution {
  readonly eligible: ReadonlyArray<EligibleConnector>;
  readonly skipped: ReadonlyArray<
    EligibleConnector & { readonly reason: ExtensionDeliverySkipReason }
  >;
}

/** Headers the proxy forwards in either direction. Everything else is dropped. */
export const CONNECTOR_FORWARDED_REQUEST_HEADERS = [
  "content-type",
  "accept",
  "mcp-session-id",
  "mcp-protocol-version",
  "mcp-method",
  "mcp-name",
  "last-event-id",
] as const;
/** Headers a tool's own schema asks for (MCP 2026-07-28); forwarded too. */
export const MCP_PARAM_HEADER = "mcp-param-";

export interface ConnectorForwardRequest {
  readonly connectorId: ConnectorId;
  readonly method: "GET" | "POST" | "DELETE";
  /** Lower-cased, already filtered to the forwarded headers above. */
  readonly headers: Readonly<Record<string, string>>;
  /** Buffered request body (POST only), bounded by the route. */
  readonly body: Uint8Array | undefined;
  /** Server-derived caller identity; never request-supplied. */
  readonly scope: McpInvocationScope;
  /** The calling thread's place; local connectors run in its worktree or project folder. */
  readonly location?: {
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
    /** The scheduled task the calling run serves: its pin binds the connector's sign-in. */
    readonly scheduledTaskId?: string | undefined;
  };
}

export interface ConnectorForwardResponse {
  readonly status: number;
  /** Lower-cased response headers safe to return to the agent. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array>;
}

export interface ConnectorSignInCallbackQuery {
  readonly state: string | undefined;
  readonly code: string | undefined;
  readonly error: string | undefined;
  readonly errorDescription: string | undefined;
  /** RFC 9207 `iss`: the authorization server that says it answered. */
  readonly issuer: string | undefined;
}

export interface ConnectorSignInCallbackOutcome {
  readonly outcome: "connected" | "failed";
  readonly displayName: string | undefined;
  readonly message: string;
}

/** Only the server can request a move. Hold the connector write lock through the settings switch. */
export interface SettingsMove {
  readonly enabled: boolean;
  readonly turnOff: Effect.Effect<void, ExtensionsError>;
}

/** A connector made for a plugin, in the one form it is in. */
export interface PluginOwnedConnector {
  readonly connectorId: ConnectorId;
  readonly pluginId: string;
  readonly displayName: string;
  /**
   * `removed`: by the person, with Undo. `kept`: only what they chose for it, while its plugin
   * can't have it.
   */
  readonly state: "live" | "removed" | "kept";
  /** When the person removed it; also of a `kept` one whose Undo is over. */
  readonly removedAt?: string | undefined;
  /** Where it is. */
  readonly url: string;
  /** Its record tells the person's switch from the plugin's (see `settleFromPlugin`). */
  readonly settled: boolean;
}

export interface ConnectorRuntimeShape {
  /** Dev identity home only: an access token of a connector it signed in, for a dev app. */
  readonly leaseForDevApp?: (request: DevConnectorLeaseRequest) => Effect.Effect<DevConnectorLease>;
  readonly registerPluginKeyHttp?: (input: {
    readonly connectorId: ConnectorId;
    readonly serverName: string;
    readonly displayName: string;
    readonly url: string;
    readonly projectId: ProjectId | undefined;
    readonly authorize: (scope: McpInvocationScope | undefined) => Effect.Effect<
      {
        readonly headers: Readonly<Record<string, string>>;
        readonly secrets: ReadonlyArray<string>;
      },
      ExtensionsError
    >;
  }) => Effect.Effect<EligibleConnector, ExtensionsError>;
  /** Plugin-key registrations whose bound key the service refused; they have no stored status. */
  readonly pluginKeyRefusals?: () => Effect.Effect<
    ReadonlyArray<{
      readonly connectorId: ConnectorId;
      readonly serverName: string;
      readonly displayName: string;
      readonly message: string;
    }>
  >;
  readonly list: () => Effect.Effect<{
    readonly revision: number;
    readonly connectors: ReadonlyArray<ConnectorSummary>;
    /** Removed within their Undo window; absent from stand-ins. */
    readonly removed?: ReadonlyArray<RemovedConnectorSummary>;
    readonly diagnostics: ReadonlyArray<ExtensionsDiagnostic>;
  }>;
  /**
   * Connectors as stored, without what `list` adds (local manifests, Accounts key names, Source
   * Control follow-up). It never waits on Accounts or another service, so Accounts itself and
   * readers needing only identity, source and status use it.
   */
  readonly listStored: () => Effect.Effect<{
    readonly revision: number;
    readonly connectors: ReadonlyArray<ConnectorSummary>;
    readonly diagnostics: ReadonlyArray<ExtensionsDiagnostic>;
    /** Connectors made for plugins, removed and kept ones included. */
    readonly fromPlugins?: ReadonlyArray<PluginOwnedConnector>;
  }>;
  /** Emits after every committed change to connectors (availability included). */
  readonly changes: Stream.Stream<ExtensionsChangedEvent>;
  /**
   * `changedBy`: who added a local connector, shown on its page; the page's own add is "you".
   * `serverName`: the exact name agents know it by; refused when it is taken.
   */
  readonly add: (
    input: ConnectorAddInput & {
      readonly changedBy?: "you" | "agent";
      readonly serverName?: string;
    },
    move?: SettingsMove,
  ) => Effect.Effect<ConnectorAddResult, ExtensionsError>;
  /**
   * Makes the connector `connectorId` for a plugin's server: a hosted address, never signed in by
   * installing, or a program Scient runs. It starts with what the person had chosen for this id.
   * Nothing happens if it is there, or if they removed it, unless that was the removal at `despite`.
   * `headers` are the fixed ones the package sends to its address.
   */
  readonly addFromPlugin: (
    input: {
      /** Allotted by the plugin's layer, which alone says whose a connector is. */
      readonly connectorId: ConnectorId;
      readonly pluginId: string;
      readonly displayName: string;
      readonly description: string | undefined;
      /** Its plugin is off. */
      readonly suspended?: boolean;
      readonly despite?: string | undefined;
    } & (
      | {
          readonly url: string;
          readonly headers?: Readonly<Record<string, string>>;
          readonly program?: undefined;
        }
      | { readonly url?: undefined; readonly program: PluginProgram }
    ),
  ) => Effect.Effect<void, ExtensionsError>;
  /**
   * The plugin has no such server any more, or was removed: the connector goes, with its sign-in,
   * key and program. What the person chose for it, as it is in that very write, is kept under its
   * id. `offWithPlugin` and `url` are as in `settleFromPlugin`.
   */
  readonly releaseFromPlugin: (input: {
    readonly connectorId: ConnectorId;
    readonly offWithPlugin: boolean;
    readonly url?: string | undefined;
  }) => Effect.Effect<void, ExtensionsError>;
  /** As `releaseFromPlugin`, keeping nothing: another plugin replaced this one. */
  readonly forgetFromPlugin: (connectorId: ConnectorId) => Effect.Effect<void, ExtensionsError>;
  /**
   * Notes whether its plugin can use a connector it owns, in any form, apart from the person's own
   * on/off. For a record from before the two were apart, `offWithPlugin` says that turning the
   * plugin off had turned it off, and `url` is what the package declares.
   */
  readonly settleFromPlugin: (input: {
    readonly connectorId: ConnectorId;
    readonly suspended: boolean;
    readonly offWithPlugin: boolean;
    readonly url?: string | undefined;
  }) => Effect.Effect<void, ExtensionsError>;
  /**
   * A plugin's connector is brought to what the installed version declares for its server: folder,
   * launch, headers or address. What the person chose stays; at another address its sign-in does
   * not. A program already running keeps the version it started from.
   */
  readonly followPlugin: (
    input: { readonly connectorId: ConnectorId } & (
      | {
          readonly url?: string;
          readonly headers: Readonly<Record<string, string>>;
          readonly program?: undefined;
        }
      | { readonly headers?: undefined; readonly program: PluginProgram }
    ),
  ) => Effect.Effect<void, ExtensionsError>;
  /**
   * Undo of the person's removal at `removedAt` for the plugin that owns the connector, even while
   * the plugin is off. `gone` when that has nothing left to bring back; a failure means not now.
   */
  readonly restoreFromPlugin: (
    connectorId: ConnectorId,
    removedAt: string,
  ) => Effect.Effect<"restored" | "gone", ExtensionsError>;
  /** Deletes the sign-ins and keys connectors gave up; fails while one is left, and it is kept. */
  readonly deleteUnusedCredentials: () => Effect.Effect<void, ExtensionsError>;
  readonly startSignIn: (
    input: ConnectorStartSignInInput,
  ) => Effect.Effect<ConnectorStartSignInResult, ExtensionsError>;
  readonly completeSignIn: (
    query: ConnectorSignInCallbackQuery,
  ) => Effect.Effect<ConnectorSignInCallbackOutcome>;
  /**
   * Waits for one sign-in flow, named by its OAuth `state`, to end through its callback:
   * connected, or failed. One that already ended answers at once. Optional for stand-ins.
   */
  readonly signInEnded?: (state: string) => Effect.Effect<"connected" | "failed">;
  /** `availability` project ids must exist; they are deduplicated before saving. */
  readonly update: (input: ConnectorUpdateInput) => Effect.Effect<void, ExtensionsError>;
  /** Kept for Undo for 30 days, its credential and sign-in included (see `sweepRemoved`). */
  readonly remove: (
    input: ConnectorRemoveInput & { readonly removedBy?: "you" | "agent" },
  ) => Effect.Effect<void, ExtensionsError>;
  /** Deletes the credentials of connectors removed over 30 days ago; runs at startup and daily. */
  readonly sweepRemoved?: () => Effect.Effect<void>;
  /**
   * `location`: an agent's test uses only the sign-ins and keys its project may use.
   * `calls`: an agent's tool calls, made once the tools are listed.
   */
  readonly test: (
    input: ConnectorTestInput & {
      readonly location?: ConnectorLocation | undefined;
      readonly calls?: CheckInput["calls"];
    },
  ) => Effect.Effect<
    ConnectorTestResult & { readonly calls?: CheckResult["calls"] },
    ExtensionsError
  >;
  /**
   * Scient's own read of a connected mailbox for sign-in codes, which the person allowed for it in
   * Accounts: one tool call, whatever agents may use, made only when the connector lists the tool.
   * The answer's text, `missing-tool` when it doesn't list it, or nothing when it failed. The text
   * goes to the code reader only, never to an agent or a log.
   */
  readonly callForCodes?: (input: {
    readonly connectorId: ConnectorId;
    readonly tool: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<{ readonly text: string } | "missing-tool" | undefined>;
  /** Reads a bundle file or folder on this computer for the add form. */
  readonly inspectLocal: (
    input: LocalBundleInspectInput,
  ) => Effect.Effect<LocalInspection, ExtensionsError>;
  /** Local servers other apps on this computer run, by name; values stay on the server. */
  readonly importables: () => Effect.Effect<LocalImportablesResult, ExtensionsError>;
  /** Connectors a new session in this project may receive, plus user-facing skips. */
  readonly resolveDelivery: (input: {
    readonly projectId: ProjectId | undefined;
    /** The session's agent, for connectors given to chosen agents only. */
    readonly providerInstanceId?: ProviderInstanceId | undefined;
  }) => Effect.Effect<ConnectorDeliveryResolution>;
  /**
   * Live grant re-check for each proxied request: on, eligible, for this project and agent.
   * Whether it is signed in is `forward`'s to answer (a refused sign-in keeps failing discovery).
   */
  /** The answer to a request for a connector the caller may not use now. */
  readonly unavailable: (
    request: Pick<ConnectorForwardRequest, "connectorId" | "method" | "body">,
    message: string,
  ) => Effect.Effect<ConnectorForwardResponse, ExtensionsError>;
  readonly isGranted: (input: {
    readonly connectorId: ConnectorId;
    readonly projectId: ProjectId | undefined;
    readonly providerInstanceId?: ProviderInstanceId | undefined;
  }) => Effect.Effect<boolean>;
  /** Forward one MCP HTTP exchange with the vendor credential applied. Never fails: errors become JSON-RPC responses. */
  /** The HTTP request scope follows the response body through completion or cancellation. */
  readonly forward: (
    request: ConnectorForwardRequest,
  ) => Effect.Effect<ConnectorForwardResponse, never, Scope.Scope>;
  /** Agents: a connector (or the template) copied into the chat's folder to change. */
  readonly copyForAgent: (input: {
    readonly workingFolder: string;
    readonly connector?: string | undefined;
    readonly name?: string | undefined;
    /** The calling agent: a connector given to other agents only is not there for it. */
    readonly providerInstanceId?: ProviderInstanceId | undefined;
    /** The chat making the copy: it reuses only its own earlier draft. */
    readonly owner?: string | undefined;
  }) => Effect.Effect<
    Omit<Effect.Success<ReturnType<LocalConnectorAuthoring["copy"]>>, "variant">,
    ExtensionsError
  >;
  /** Agents: start a folder as a connector, list its tools and call some, then stop it. */
  readonly checkFolder: (
    input: CheckInput,
    location: ConnectorLocation | undefined,
  ) => Effect.Effect<CheckResult, ExtensionsError>;
  /** Agents: save a checked folder as the user's own connector, with Undo. */
  readonly saveFolder: (
    input: { readonly folder: string; readonly connector?: string | undefined },
    location: ConnectorLocation | undefined,
  ) => Effect.Effect<
    { readonly connector: ConnectorSummary; readonly tools: ReadonlyArray<string> },
    ExtensionsError
  >;
  /** Undoes the last change to a local connector's folder, a removal included. */
  readonly undo: (
    input: ConnectorUndoInput,
    /** Names of the settings servers that are on: one moved from there does not come back beside it. */
    settingsServers?: ReadonlySet<string>,
  ) => Effect.Effect<void, ExtensionsError>;
  readonly exportLocal: (
    input: ConnectorExportInput,
  ) => Effect.Effect<ConnectorExport, ExtensionsError>;
}

export class ConnectorRuntime extends Context.Service<ConnectorRuntime, ConnectorRuntimeShape>()(
  "t3/scient/extensions/ExtensionsServices/ConnectorRuntime",
) {}

export interface ExtensionDeliveryReceiptsShape {
  /**
   * Records the receipt prepared for a credential. `withheld`, when given, is
   * the credential's latest settled registration outcome and is applied in the
   * same step; otherwise the previous report is kept only if the thread's
   * receipt already belonged to this credential.
   */
  readonly record: (
    receipt: ExtensionDeliveryReceipt,
    options?: {
      readonly withheld?: ReadonlyArray<{
        readonly serverName: string;
        readonly reason: ExtensionDeliverySkipReason;
      }>;
    },
  ) => Effect.Effect<void>;
  /**
   * Replace registration omissions for the same credential; ignore reports once another credential
   * owns the thread. The credential's ConnectorSessionDelivery tracker orders overlapping
   * registrations independently of receipt retention.
   */
  readonly reportRegistration: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: string;
    readonly withheld: ReadonlyArray<{
      readonly serverName: string;
      readonly reason: ExtensionDeliverySkipReason;
    }>;
  }) => Effect.Effect<void>;
  readonly get: (threadId: ThreadId) => Effect.Effect<Option.Option<ExtensionDeliveryReceipt>>;
  /** Emits the thread whose visible receipt just changed. */
  readonly changes: Stream.Stream<ThreadId>;
}

export class ExtensionDeliveryReceipts extends Context.Service<
  ExtensionDeliveryReceipts,
  ExtensionDeliveryReceiptsShape
>()("t3/scient/extensions/ExtensionsServices/ExtensionDeliveryReceipts") {}

export interface ExtensionsDiscoverShape {
  /** `knownCategories` limits names and filters to those; without it every category counts. */
  readonly search: (input: DiscoverSearchInput) => Effect.Effect<DiscoverPage, ExtensionsError>;
  /** Curated home page: non-empty categories in fixed order, each with preview entries. */
  readonly catalog: (
    input?: DiscoverCatalogInput,
  ) => Effect.Effect<DiscoverCatalog, ExtensionsError>;
  /**
   * One entry by name from the complete curated catalog, else the MCP Registry
   * by exact name; `not-found` otherwise.
   */
  readonly entry: (input: DiscoverEntryInput) => Effect.Effect<DiscoverEntry, ExtensionsError>;
  /**
   * Bundled curated icons (`data:` URIs) for connector URLs that match a
   * curated server, keyed by the given URL.
   */
  readonly connectorIcons: (
    urls: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, string>>;
}

export class ExtensionsDiscover extends Context.Service<
  ExtensionsDiscover,
  ExtensionsDiscoverShape
>()("t3/scient/extensions/ExtensionsServices/ExtensionsDiscover") {}

/** A plugin's stdio MCP server, placeholders expanded and its own paths made absolute. */
export interface PluginProgram {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The server's `env`, then `PLUGIN_ROOT` and `PLUGIN_DATA`. */
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

export interface ScientPluginRegistryShape {
  readonly contents?:
    | ((
        pluginId: string,
      ) => Effect.Effect<
        import("@t3tools/contracts/scient/extensions").ExtensionPluginContents,
        ExtensionsError
      >)
    | undefined;
  readonly skillDocument?:
    | ((
        pluginId: string,
        skillId: string,
      ) => Effect.Effect<
        import("@t3tools/contracts/scient/extensions").ExtensionSkillDocument,
        ExtensionsError
      >)
    | undefined;
  readonly list: () => Effect.Effect<{
    readonly plugins: ReadonlyArray<ScientPluginSummary>;
    readonly diagnostics: ReadonlyArray<ExtensionsDiagnostic>;
  }>;
  /**
   * Installs the plugin package in a folder on the server host, given by its absolute path. Refused
   * with `sameNamePlugin` when a different plugin has its name. Return its revision in `replace`
   * to remove that plugin and its data and sign-ins after this one is installed.
   */
  readonly install: (input: {
    readonly path: string;
    /** Where it came from (`PackageEvidence.source`), when that is not the folder. */
    readonly source?: string | undefined;
    readonly replace?: string | undefined;
  }) => Effect.Effect<void, ExtensionsError>;
  readonly remove: (input: ScientPluginRemoveInput) => Effect.Effect<void, ExtensionsError>;
  readonly setEnabled: (input: ScientPluginSetEnabledInput) => Effect.Effect<void, ExtensionsError>;
  /** Emits after install, removal, or enablement changes. */
  readonly changes: Stream.Stream<void>;
}

export class ScientPluginRegistry extends Context.Service<
  ScientPluginRegistry,
  ScientPluginRegistryShape
>()("t3/scient/extensions/ExtensionsServices/ScientPluginRegistry") {}

export interface ProviderPluginManagementShape {
  readonly act: (
    input: ProviderPluginActionInput,
  ) => Effect.Effect<ProviderPluginActionResult, ExtensionsError>;
}

export class ProviderPluginManagement extends Context.Service<
  ProviderPluginManagement,
  ProviderPluginManagementShape
>()("t3/scient/extensions/ExtensionsServices/ProviderPluginManagement") {}
