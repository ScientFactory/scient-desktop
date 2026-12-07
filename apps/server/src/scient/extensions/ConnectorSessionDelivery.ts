/**
 * Deliver only eligible connectors to drivers supporting remote HTTP MCP, excluding provider-native
 * name collisions. Missing runtime means no delivery; missing receipt store means no recording.
 */
import type {
  ExtensionDeliveryEntry,
  ExtensionDeliverySkipReason,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ResolvedMcpServer,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import type {
  McpConnectorRegistrationReporter,
  McpProviderSessionConnector,
} from "@t3tools/provider-core/server/mcpSession";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import {
  connectionIdentityForSettingsServer,
  isAcpDriver,
  settingsMcpServersSupportedByDriver,
} from "./ConnectorIdentity.ts";
import {
  connectorTransportSupport,
  type ConnectorTransportSupport,
} from "./ConnectorProviderSupport.ts";
import {
  ConnectorRuntime,
  type ConnectorDeliveryResolution,
  type ConnectorForwardRequest,
  type EligibleConnector,
  ExtensionDeliveryReceipts,
} from "./ExtensionsServices.ts";

export interface SkippedConnector extends EligibleConnector {
  readonly reason: ExtensionDeliverySkipReason;
}

export interface ConnectorDeliveryPlan {
  /** Connectors the session receives, in the runtime's stable order. */
  readonly delivered: ReadonlyArray<EligibleConnector>;
  readonly skipped: ReadonlyArray<SkippedConnector>;
  /**
   * Delivered connector names whose offline identity matches an HTTP settings server;
   * ACP runtimes withhold them as `same-service` only after the agent negotiates HTTP MCP.
   */
  readonly httpSettingsSameServiceConnectors?: ReadonlyArray<string>;
}

const NO_CONNECTORS: ConnectorDeliveryPlan = { delivered: [], skipped: [] };

/**
 * Applies session-specific collision and equivalent-connection filters.
 * Undefined `nativeServerNames` means no name collision is known; unproven identities keep both.
 */
export const planConnectorDelivery = (input: {
  readonly resolution: ConnectorDeliveryResolution;
  readonly support: ConnectorTransportSupport;
  readonly nativeServerNames: ReadonlySet<string> | undefined;
  readonly occupiedIdentities?: ReadonlySet<string> | undefined;
}): ConnectorDeliveryPlan => {
  if (input.support.status === "unsupported") {
    return {
      delivered: [],
      skipped: [
        ...input.resolution.skipped,
        ...input.resolution.eligible.map((connector) => ({
          ...connector,
          reason: "transport-unsupported" as const,
        })),
      ],
    };
  }
  const delivered: Array<EligibleConnector> = [];
  const collided: Array<SkippedConnector> = [];
  const seenNames = new Set<string>(input.nativeServerNames ?? []);
  const seenIdentities = new Set<string>(input.occupiedIdentities ?? []);
  for (const connector of input.resolution.eligible) {
    if (seenNames.has(connector.serverName)) {
      collided.push({ ...connector, reason: "name-collision" });
    } else if (
      connector.serviceIdentity !== undefined &&
      seenIdentities.has(connector.serviceIdentity)
    ) {
      collided.push({ ...connector, reason: "same-service" });
    } else {
      delivered.push(connector);
      seenNames.add(connector.serverName);
      if (connector.serviceIdentity !== undefined) {
        seenIdentities.add(connector.serviceIdentity);
      }
    }
  }
  return { delivered, skipped: [...input.resolution.skipped, ...collided] };
};

/**
 * A credential can be reused only when it was issued for exactly this
 * connector set under the same names: agents address connectors by name.
 */
export const sameDeliveredConnectors = (
  issued: ReadonlyArray<McpProviderSessionConnector>,
  scopeConnectorIds: ReadonlySet<string> | undefined,
  planned: ReadonlyArray<EligibleConnector>,
): boolean =>
  issued.length === planned.length &&
  (scopeConnectorIds?.size ?? 0) === planned.length &&
  planned.every(
    (connector, index) =>
      issued[index]?.connectorId === connector.connectorId &&
      issued[index]?.serverName === connector.serverName &&
      issued[index]?.displayName === connector.displayName &&
      issued[index]?.authRevision === connector.authRevision &&
      scopeConnectorIds?.has(connector.connectorId) === true,
  );

const receiptEntry = (connector: EligibleConnector): ExtensionDeliveryEntry => ({
  kind: "connector",
  connectorId: connector.connectorId,
  serverName: connector.serverName,
  displayName: connector.displayName,
});

type Withheld = Parameters<McpConnectorRegistrationReporter>[0]["withheld"];

interface TrackerState {
  /** Serializes reports and receipt re-recording for one credential. */
  readonly lock: Semaphore.Semaphore;
  started: number;
  reported: number;
  /** The latest accepted registration outcome; empty until one reports. */
  lastWithheld: Withheld;
}

export const make = Effect.gen(function* () {
  const runtime = yield* Effect.serviceOption(ConnectorRuntime);
  const receipts = yield* Effect.serviceOption(ExtensionDeliveryReceipts);
  /**
   * Keyed by the tracker effect a credential carries on its MCP config, so
   * the state lives exactly as long as that credential's config.
   */
  const trackers = new WeakMap<Effect.Effect<McpConnectorRegistrationReporter>, TrackerState>();

  /**
   * The project and provider snapshot are read only when connectors can be
   * delivered at all. A session without an MCP injection channel (for example
   * an external OpenCode server) receives nothing, whatever its driver.
   */
  const plan = Effect.fn("ConnectorSessionDelivery.plan")(function* (input: {
    readonly driver: ProviderDriverKind;
    readonly mcpInjection: boolean;
    readonly projectId: Effect.Effect<ProjectId | undefined>;
    readonly provider: Effect.Effect<ServerProvider | undefined>;
    readonly settingsServers?: ReadonlyArray<ResolvedMcpServer>;
    /** Effective working directory for stdio settings-server identity matching. */
    readonly cwd?: string | null | undefined;
    /** Whether an ACP driver advertises HTTP MCP support (defaults to stdio-only). */
    readonly acpSupportsHttp?: boolean | undefined;
    /** Additional eligible connectors (such as plugin-key HTTP deliveries) planned together. */
    readonly extraConnectors?: ReadonlyArray<EligibleConnector> | undefined;
    /** Native server names intentionally replaced by plugin-key policy. */
    readonly suppressedNativeNames?: ReadonlySet<string> | undefined;
    /** The session's agent: connectors given to other agents only are skipped. */
    readonly providerInstanceId?: ProviderInstanceId | undefined;
  }) {
    if (Option.isNone(runtime)) return NO_CONNECTORS;
    const baseResolution = yield* runtime.value.resolveDelivery({
      projectId: yield* input.projectId,
      providerInstanceId: input.providerInstanceId,
    });
    const extraConnectors = input.extraConnectors ?? [];
    const resolution: ConnectorDeliveryResolution =
      extraConnectors.length === 0
        ? baseResolution
        : {
            eligible: [...baseResolution.eligible, ...extraConnectors],
            skipped: baseResolution.skipped,
          };
    const support: ConnectorTransportSupport = input.mcpInjection
      ? connectorTransportSupport(input.driver)
      : { status: "unsupported", reason: "This session has no Scient MCP channel." };
    const nativeServers =
      support.status === "unsupported" || resolution.eligible.length === 0
        ? undefined
        : (yield* input.provider)?.mcpServers;
    const supportedSettingsServers = settingsMcpServersSupportedByDriver(
      input.driver,
      input.settingsServers ?? [],
      ...(input.acpSupportsHttp === undefined ? [] : [{ acpSupportsHttp: input.acpSupportsHttp }]),
    );
    const activeNativeServers = (nativeServers ?? []).filter((server) => {
      if (input.suppressedNativeNames?.has(server.name) === true) return false;
      if (input.driver === "scient") return server.status === "connected";
      return server.status !== "disabled" && server.status !== "failed";
    });
    const occupiedIdentities = new Set<string>();
    for (const server of supportedSettingsServers) {
      const identity = connectionIdentityForSettingsServer(server, input.cwd);
      if (identity !== undefined) occupiedIdentities.add(identity);
    }
    // OpenCode 2.x registers user settings servers and connectors under separate prefixes,
    // and OpenCode 1.x checks literal name overlap against its own flat config map.
    const settingsReserveLiteralNames = input.driver !== "opencode";
    const planned = planConnectorDelivery({
      resolution,
      support,
      nativeServerNames: new Set([
        ...activeNativeServers.map(({ name }) => name),
        ...(settingsReserveLiteralNames ? supportedSettingsServers.map(({ name }) => name) : []),
      ]),
      occupiedIdentities,
    });
    if (!isAcpDriver(input.driver) || input.acpSupportsHttp === true) {
      return planned;
    }
    const deferredHttpIdentities = new Set<string>();
    for (const server of input.settingsServers ?? []) {
      if (server.transport.type !== "http") continue;
      const identity = connectionIdentityForSettingsServer(server, input.cwd);
      if (identity !== undefined) deferredHttpIdentities.add(identity);
    }
    if (deferredHttpIdentities.size === 0) return planned;
    const httpSettingsSameServiceConnectors = planned.delivered
      .filter(
        (connector) =>
          connector.serviceIdentity !== undefined &&
          deferredHttpIdentities.has(connector.serviceIdentity),
      )
      .map((connector) => connector.serverName);
    return httpSettingsSameServiceConnectors.length === 0
      ? planned
      : { ...planned, httpSettingsSameServiceConnectors };
  });

  /**
   * `registration` is the credential's tracker when an existing credential is
   * reused: its latest registration outcome is applied in the same step, so a
   * receipt recorded after the thread's receipt was replaced or evicted never
   * shows a withheld connector as delivered.
   */
  const record = Effect.fn("ConnectorSessionDelivery.record")(function* (input: {
    readonly threadId: ThreadId;
    readonly providerInstanceId: ProviderInstanceId;
    readonly providerSessionId: string;
    readonly issuedAtMillis: number;
    readonly plan: ConnectorDeliveryPlan;
    readonly registration?: Effect.Effect<McpConnectorRegistrationReporter> | undefined;
  }) {
    if (Option.isNone(receipts)) return;
    const store = receipts.value;
    const receipt = {
      threadId: input.threadId,
      providerInstanceId: input.providerInstanceId,
      providerSessionId: input.providerSessionId,
      issuedAt: DateTime.formatIso(DateTime.makeUnsafe(input.issuedAtMillis)),
      delivered: input.plan.delivered.map(receiptEntry),
      skipped: input.plan.skipped.map((connector) => ({
        entry: receiptEntry(connector),
        reason: connector.reason,
      })),
    };
    const tracker = input.registration === undefined ? undefined : trackers.get(input.registration);
    yield* tracker === undefined
      ? store.record(receipt)
      : tracker.lock.withPermits(1)(
          Effect.suspend(() => store.record(receipt, { withheld: tracker.lastWithheld })),
        );
  });

  /**
   * Keep registration sequence/latest outcome with the credential across receipt
   * eviction/replacement. A later-started registration that has reported must win over an older
   * completion.
   */
  const registrationTrackerFor = (credential: {
    readonly threadId: ThreadId;
    readonly providerSessionId: string;
  }): Effect.Effect<McpConnectorRegistrationReporter> => {
    if (Option.isNone(receipts)) return Effect.succeed(() => Effect.void);
    const store = receipts.value;
    const state: TrackerState = {
      lock: Semaphore.makeUnsafe(1),
      started: 0,
      reported: 0,
      lastWithheld: [],
    };
    const mergeBrokerUnavailable = (reported: Withheld): Effect.Effect<Withheld> => {
      const readUnavailable = Option.isSome(runtime)
        ? runtime.value.unavailableConnectorsForSession
        : undefined;
      if (readUnavailable === undefined) return Effect.succeed(reported);
      return readUnavailable(credential.providerSessionId).pipe(
        Effect.map((unavailableNames) => {
          if (unavailableNames.length === 0) return reported;
          const seen = new Set(reported.map((entry) => entry.serverName));
          const extra = unavailableNames
            .filter((serverName) => !seen.has(serverName))
            .map((serverName) => ({ serverName, reason: "registration-failed" as const }));
          return extra.length === 0 ? reported : [...reported, ...extra];
        }),
      );
    };
    const begin = Effect.sync((): McpConnectorRegistrationReporter => {
      const sequence = ++state.started;
      return (outcome) =>
        // Check and write as one step, so an older report cannot land after a newer one.
        state.lock.withPermits(1)(
          Effect.gen(function* () {
            if (sequence < state.reported) return;
            const merged = yield* mergeBrokerUnavailable(outcome.withheld);
            state.reported = sequence;
            state.lastWithheld = merged;
            yield* store.reportRegistration({ ...credential, withheld: merged });
          }),
        );
    });
    trackers.set(begin, state);
    return begin;
  };

  /**
   * Reads broker discovery readiness for one connector in a provider session. `location` is read
   * at each check, placed as the connector proxy places the thread's requests (a scheduled run
   * included), so readiness speaks for the place the next request comes from.
   */
  const discoveryStateFor = (credential: {
    readonly providerSessionId: string;
    readonly providerInstanceId?: string;
    readonly location?: Effect.Effect<ConnectorForwardRequest["location"] | undefined>;
  }): ((connectorId: string) => Effect.Effect<"ok" | "warm" | "retry" | "cooldown">) => {
    const readState = Option.isSome(runtime) ? runtime.value.sessionDiscoveryState : undefined;
    if (readState === undefined) return () => Effect.succeed("ok");
    const locate = credential.location ?? Effect.undefined;
    return (connectorId) =>
      locate.pipe(
        Effect.flatMap((location) =>
          readState(
            credential.providerSessionId,
            connectorId,
            location === undefined
              ? undefined
              : {
                  location,
                  ...(credential.providerInstanceId === undefined
                    ? {}
                    : { providerInstanceId: credential.providerInstanceId }),
                },
          ),
        ),
      );
  };

  /** Reads what one provider session's newest MCP session for a connector got from discovery. */
  const registrationOutcomeFor = (credential: {
    readonly providerSessionId: string;
  }): ((connectorId: string) => Effect.Effect<"real" | "fallback" | "none">) => {
    const readOutcome = Option.isSome(runtime)
      ? runtime.value.sessionRegistrationOutcome
      : undefined;
    if (readOutcome === undefined) return () => Effect.succeed("none");
    return (connectorId) => readOutcome(credential.providerSessionId, connectorId);
  };

  return { plan, record, registrationTrackerFor, discoveryStateFor, registrationOutcomeFor };
});
