import { PreviewTabId } from "@t3tools/contracts/preview";
import {
  PREVIEW_AUTOMATION_V1_OPERATIONS,
  // SCIENT-FORK:START
  PREVIEW_AUTOMATION_MAX_TIMEOUT_STEP_CHARS,
  PREVIEW_AUTOMATION_MAX_TIMEOUT_STEPS,
  // SCIENT-FORK:END
  PreviewAutomationClientDisconnectedError,
  PreviewAutomationControlInterruptedError,
  PreviewAutomationControlReason,
  PreviewAutomationExecutionError,
  SERVER_BROWSER_AUTOMATION_CLIENT_ID,
  PreviewAutomationInvalidSelectorError,
  PreviewAutomationMalformedResponseError,
  PreviewAutomationNoAvailableHostError,
  PreviewAutomationRemoteUnavailableError,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingTooLargeError,
  PreviewAutomationRecordingDeadlineExpiredError,
  PreviewAutomationRequestQueueClosedError,
  PreviewAutomationResultTooLargeError,
  PreviewAutomationTabNotFoundError,
  PreviewAutomationTargetNotEditableError,
  PreviewAutomationTimeoutError,
  PreviewAutomationTimeoutDetail,
  PreviewAutomationUnsupportedClientError,
  type PreviewAutomationError,
  type PreviewAutomationOperation,
  type PreviewAutomationHost,
  type PreviewAutomationHostFocus,
  type PreviewAutomationResponse,
  type PreviewAutomationStreamEvent,
} from "@t3tools/contracts/previewAutomation";
import * as Context from "effect/Context";
import type * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";

// SCIENT-FORK:START — Scient callers pass the transport-neutral invocation scope.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ServerConfig } from "../config.ts";
import { BrowserControlInterrupted } from "../preview/SessionControl.ts";
import { chromeRegistries, sharedChrome } from "../scient/browser/ChromeRelay.ts";
import { ChromeTabs, targetsChrome } from "../scient/browser/ChromeTabs.ts";
import * as AgentInvocationContext from "../scient/operations/AgentInvocationContext.ts";
// SCIENT-FORK:END
// SCIENT-FORK: a page-reported script exception keeps its class for analytics.
import { withRemoteFailureClass } from "../telemetry/ScientMcpAnalytics.ts";

const HOST_RESPONSE_GRACE_MS = 1_000;
// SCIENT-FORK:START — Scient's account check before an action spends this same budget.
export const PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS = 15_000;
// SCIENT-FORK:END

// Carry an explicit preview_open reveal through navigation only on the in-process host.
export const explicitReveal = Symbol("explicitReveal");

// Only the in-process browser can report its resolved tab separately from page data.
export const onEvaluationTarget = Symbol("onEvaluationTarget");

// SCIENT-FORK:START
/**
 * Aborts once nobody waits for the request's answer: the call was cancelled, or timed out. Only the
 * in-process browser can be told.
 */
export const callerSignal = Symbol("callerSignal");
// SCIENT-FORK:END

export interface PreviewAutomationInvokeInput {
  // SCIENT-FORK:START — Scient callers pass the transport-neutral invocation scope.
  readonly scope: AgentInvocationContext.AgentInvocationScope;
  /** Server-only. Accounts can end a Chrome loan even when no request is active. */
  readonly chromeLifetime?: AbortController;
  /** Only Accounts may drive a private sign-in. Never read from tool arguments. */
  readonly guardedSignIn?: true;
  /** Accounts can validate a targeted status reply before committing its tab assignment. */
  readonly deferTabSelection?: (select: Effect.Effect<void>) => void;
  /**
   * The agent's own page script (preview_evaluate): a download it starts is the agent's.
   * Scient's own evaluations leave it out, so they never claim the person's download.
   */
  readonly agentScript?: true;
  // SCIENT-FORK:END
  readonly operation: PreviewAutomationOperation;
  readonly input: unknown;
  readonly tabId?: PreviewTabId;
  readonly timeoutMs?: number;
  /** Background metadata reads must not change the agent's current tab. */
  readonly updateCurrentTab?: boolean;
  readonly onTargetTab?: (tabId: PreviewTabId | undefined) => void;
}

export interface PreviewAutomationConnectOptions {
  readonly preferred?: boolean;
}

export class PreviewAutomationBroker extends Context.Service<
  PreviewAutomationBroker,
  {
    readonly connect: (
      host: PreviewAutomationHost,
      options?: PreviewAutomationConnectOptions,
    ) => Effect.Effect<Stream.Stream<PreviewAutomationStreamEvent>>;
    readonly focusHost: (host: PreviewAutomationHostFocus) => Effect.Effect<void>;
    readonly respond: (
      response: PreviewAutomationResponse,
      // SCIENT-FORK: a private page that outlived its opener has no viewer to close it.
      discarded?: Effect.Effect<void>,
    ) => Effect.Effect<void, PreviewAutomationError>;
    readonly invoke: <A = unknown>(
      request: PreviewAutomationInvokeInput,
    ) => Effect.Effect<A, PreviewAutomationError>;
  }
>()("t3/mcp/PreviewAutomationBroker") {}

interface ClientConnection {
  readonly clientId: string;
  readonly connectionId: string;
  readonly environmentId: PreviewAutomationHost["environmentId"];
  readonly supportedOperations: ReadonlySet<PreviewAutomationOperation>;
  readonly focused: boolean;
  readonly preferred: boolean;
  readonly liveTabs: NonNullable<PreviewAutomationHostFocus["liveTabs"]>;
  readonly focusOrder: number;
  readonly queue: Queue.Queue<PreviewAutomationStreamEvent, Cause.Done>;
}

interface PendingRequest {
  readonly queue: ClientConnection["queue"];
  readonly deferred: Deferred.Deferred<unknown, PreviewAutomationError>;
  readonly context: PreviewAutomationRequestErrorContext;
}

/** A lease belongs to this exact connectionId/queue; replacing the host invalidates it. */
interface HostAssignment {
  readonly clientId: ClientConnection["clientId"];
  readonly connectionId: ClientConnection["connectionId"];
  readonly queue: ClientConnection["queue"];
  readonly tabId?: PreviewTabId | undefined;
  /** An answer that only reports a tab is outdated when its request is older than this. */
  readonly tabSequence?: number;
  /** Newest request where the agent opened or named the tab itself. */
  readonly pickSequence?: number;
  /** Closed or missing tabs; requests older than the number cannot bring them back. */
  readonly goneTabs?: ReadonlyMap<PreviewTabId, number>;
}

interface PreviewAutomationRequestErrorContext {
  readonly operation: PreviewAutomationOperation;
  // SCIENT-FORK:START — Scient callers pass the transport-neutral invocation scope.
  readonly environmentId: AgentInvocationContext.AgentInvocationScope["environmentId"];
  readonly threadId: AgentInvocationContext.AgentInvocationScope["threadId"];
  readonly providerSessionId: string;
  readonly providerInstanceId: AgentInvocationContext.AgentInvocationScope["providerInstanceId"];
  // SCIENT-FORK:END
  readonly clientId: string;
  readonly connectionId: ClientConnection["connectionId"];
  readonly requestId: string;
  readonly tabId?: PreviewTabId;
  readonly timeoutMs: number;
  readonly selectorKind?: "locator" | "selector";
  readonly selectorLength?: number;
}

interface BrokerState {
  readonly clients: ReadonlyMap<string, ClientConnection>;
  readonly assignments: ReadonlyMap<string, HostAssignment>;
  readonly pending: ReadonlyMap<string, PendingRequest>;
  readonly requestSequence: number;
  readonly focusSequence: number;
}

const removeConnectionFromState = (
  current: BrokerState,
  clientId: string,
  queue: ClientConnection["queue"],
): { readonly state: BrokerState; readonly disconnected: ReadonlyArray<PendingRequest> } => {
  const clients = new Map(current.clients);
  const assignments = new Map(current.assignments);
  const pending = new Map(current.pending);
  const disconnected: PendingRequest[] = [];
  if (current.clients.get(clientId)?.queue === queue) clients.delete(clientId);
  for (const [assignmentKey, assignment] of assignments) {
    if (assignment.queue === queue) assignments.delete(assignmentKey);
  }
  for (const [requestId, entry] of pending) {
    if (entry.queue !== queue) continue;
    pending.delete(requestId);
    disconnected.push(entry);
  }
  return {
    state: { ...current, clients, assignments, pending },
    disconnected,
  };
};

const selectorDiagnosticsFromInput = (
  input: unknown,
): Pick<PreviewAutomationRequestErrorContext, "selectorKind" | "selectorLength"> => {
  if (typeof input !== "object" || input === null) return {};
  if ("locator" in input && typeof input.locator === "string") {
    return { selectorKind: "locator", selectorLength: input.locator.length };
  }
  if ("selector" in input && typeof input.selector === "string") {
    return { selectorKind: "selector", selectorLength: input.selector.length };
  }
  return {};
};

/** Codex/OpenCode share sessions across threads; include thread id to isolate tabs and ownership. */
// SCIENT-FORK:START — Scient callers pass the transport-neutral invocation scope. A thread's
// agent owns its tabs across reissued credentials.
const hostAssignmentKey = (scope: AgentInvocationContext.AgentInvocationScope): string =>
  `${scope.environmentId}\u0000${scope.browserOwner ?? scope.providerSessionId}\u0000${scope.threadId}`;
// SCIENT-FORK:END

const isPreviewTabId = Schema.is(PreviewTabId);
const decodeControlReason = Schema.decodeUnknownOption(PreviewAutomationControlReason);
// SCIENT-FORK: shared Chrome refuses a step with this while a person uses the tab.
const isBrowserControlInterrupted = Schema.is(BrowserControlInterrupted);

const readResultTabId = (result: unknown): PreviewTabId | null | undefined => {
  if (typeof result !== "object" || result === null || !("tabId" in result)) return undefined;
  const tabId = result.tabId;
  return tabId === null || isPreviewTabId(tabId) ? tabId : undefined;
};

const supportsOperation = (
  connection: ClientConnection,
  operation: PreviewAutomationOperation,
): boolean => connection.supportedOperations.has(operation);

type RemoteDetailKind = "null" | "array" | "object" | "string" | "number" | "boolean";

function remoteDetailKind(detail: unknown): RemoteDetailKind {
  if (detail === null) return "null";
  if (Array.isArray(detail)) return "array";
  switch (typeof detail) {
    case "string":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return "object";
  }
}

const readRemoteTimeoutMs = (detail: unknown): number | undefined => {
  if (typeof detail !== "object" || detail === null || !("timeoutMs" in detail)) return undefined;
  const timeoutMs = detail.timeoutMs;
  return typeof timeoutMs === "number" && Number.isInteger(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : undefined;
};

const readRemoteReason = (detail: unknown): string | undefined =>
  typeof detail === "object" &&
  detail !== null &&
  "reason" in detail &&
  typeof detail.reason === "string"
    ? detail.reason
    : undefined;

const MAX_REASON_CHARS = 500;

const truncateReason = (reason: string): string => {
  const last = reason.charCodeAt(MAX_REASON_CHARS - 1);
  const next = reason.charCodeAt(MAX_REASON_CHARS);
  const splitsPair = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return reason.slice(0, splitsPair ? MAX_REASON_CHARS - 1 : MAX_REASON_CHARS);
};
const decodeTimeoutDetail = Schema.decodeUnknownOption(PreviewAutomationTimeoutDetail);
// SCIENT-FORK:START — The server browser's last Playwright steps, bounded again on receipt.
const readRemoteSteps = (detail: unknown): { readonly steps?: ReadonlyArray<string> } => {
  const steps =
    typeof detail === "object" && detail !== null && "steps" in detail ? detail.steps : undefined;
  if (!Array.isArray(steps)) return {};
  const kept = steps
    .filter((step): step is string => typeof step === "string")
    .slice(-PREVIEW_AUTOMATION_MAX_TIMEOUT_STEPS)
    .map((step) => step.slice(0, PREVIEW_AUTOMATION_MAX_TIMEOUT_STEP_CHARS).toWellFormed());
  return kept.length === 0 ? {} : { steps: kept };
};
// SCIENT-FORK:END

const classifyResponseError = (
  context: PreviewAutomationRequestErrorContext,
  error: NonNullable<PreviewAutomationResponse["error"]>,
): PreviewAutomationError => {
  const remoteDiagnostics = {
    remoteTag: error._tag,
    remoteMessageLength: error.message.length,
    ...(error.detail === undefined ? {} : { remoteDetailKind: remoteDetailKind(error.detail) }),
    cause: error,
  };
  switch (error._tag) {
    case "PreviewAutomationRecordingDesktopUpdateRequiredError":
      return new PreviewAutomationRecordingDesktopUpdateRequiredError({
        threadId: context.threadId,
        cause: error,
      });
    case "PreviewAutomationRecordingTooLargeError":
      return new PreviewAutomationRecordingTooLargeError({
        threadId: context.threadId,
        cause: error,
      });
    case "PreviewAutomationRecordingDeadlineExpiredError":
      return new PreviewAutomationRecordingDeadlineExpiredError({
        threadId: context.threadId,
        cause: error,
      });
    case "PreviewAutomationRecordingTransferError":
      return new PreviewAutomationRecordingTransferError({
        threadId: context.threadId,
        cause: error,
      });
    case "PreviewAutomationNoAvailableHostError":
      return new PreviewAutomationNoAvailableHostError({
        ...context,
        ...remoteDiagnostics,
      });
    case "PreviewAutomationUnsupportedClientError":
      return new PreviewAutomationUnsupportedClientError({
        ...context,
        ...remoteDiagnostics,
      });
    case "PreviewAutomationTabNotFoundError":
      return new PreviewAutomationTabNotFoundError({
        ...context,
        ...remoteDiagnostics,
      });
    case "PreviewAutomationTimeoutError": {
      const remoteTimeoutMs = readRemoteTimeoutMs(error.detail);
      const detail = decodeTimeoutDetail(error.detail);
      const remoteReason = readRemoteReason(error.detail);
      return new PreviewAutomationTimeoutError({
        ...context,
        ...remoteDiagnostics,
        ...(context.clientId === SERVER_BROWSER_AUTOMATION_CLIENT_ID && remoteReason !== undefined
          ? { reason: truncateReason(remoteReason) }
          : {}),
        ...(remoteTimeoutMs === undefined
          ? {}
          : { timeoutMs: Math.min(context.timeoutMs, remoteTimeoutMs) }),
        ...(Option.isSome(detail) ? { pendingStages: detail.value.pendingStages } : {}),
        // SCIENT-FORK:START
        ...(context.clientId === SERVER_BROWSER_AUTOMATION_CLIENT_ID
          ? readRemoteSteps(error.detail)
          : {}),
        // SCIENT-FORK:END
      });
    }
    case "PreviewAutomationControlInterruptedError": {
      const reason = decodeControlReason(error.detail);
      return new PreviewAutomationControlInterruptedError({
        ...context,
        ...remoteDiagnostics,
        ...(Option.isSome(reason) ? { reason: reason.value } : {}),
        // SCIENT-FORK: what the agent should do next, which the reason alone doesn't say.
        ...(context.clientId === SERVER_BROWSER_AUTOMATION_CLIENT_ID && error.message !== ""
          ? { guidance: truncateReason(error.message) }
          : {}),
      });
    }
    case "PreviewAutomationInvalidSelectorError": {
      const staleRef =
        typeof error.detail === "object" &&
        error.detail !== null &&
        "staleRef" in error.detail &&
        error.detail.staleRef === true;
      return new PreviewAutomationInvalidSelectorError({
        ...context,
        ...remoteDiagnostics,
        ...(staleRef ? { staleRef } : {}),
      });
    }
    case "PreviewAutomationTargetNotEditableError": {
      const detail =
        typeof error.detail === "object" && error.detail !== null ? error.detail : undefined;
      const remoteSelectorKind =
        detail &&
        "selectorKind" in detail &&
        (detail.selectorKind === "focused-element" ||
          detail.selectorKind === "locator" ||
          detail.selectorKind === "selector")
          ? detail.selectorKind
          : undefined;
      const remoteSelectorLength =
        detail &&
        "selectorLength" in detail &&
        typeof detail.selectorLength === "number" &&
        Number.isInteger(detail.selectorLength) &&
        detail.selectorLength >= 0
          ? detail.selectorLength
          : undefined;
      return new PreviewAutomationTargetNotEditableError({
        ...context,
        ...remoteDiagnostics,
        ...(remoteSelectorKind === undefined && context.selectorKind === undefined
          ? {}
          : { selectorKind: remoteSelectorKind ?? context.selectorKind }),
        ...(remoteSelectorLength === undefined && context.selectorLength === undefined
          ? {}
          : { selectorLength: remoteSelectorLength ?? context.selectorLength }),
      });
    }
    case "PreviewAutomationResultTooLargeError": {
      const detail =
        typeof error.detail === "object" && error.detail !== null ? error.detail : undefined;
      const maximumBytes =
        detail &&
        "maximumBytes" in detail &&
        typeof detail.maximumBytes === "number" &&
        Number.isInteger(detail.maximumBytes) &&
        detail.maximumBytes > 0
          ? detail.maximumBytes
          : undefined;
      return new PreviewAutomationResultTooLargeError({
        ...context,
        ...remoteDiagnostics,
        ...(maximumBytes === undefined ? {} : { maximumBytes }),
      });
    }
    case "PreviewAutomationUnavailableError":
      return new PreviewAutomationRemoteUnavailableError({
        ...context,
        ...remoteDiagnostics,
      });
    default: {
      const failure = new PreviewAutomationExecutionError({
        ...context,
        ...remoteDiagnostics,
        ...(context.clientId === SERVER_BROWSER_AUTOMATION_CLIENT_ID
          ? { reason: truncateReason(error.message) }
          : {}),
      });
      // SCIENT-FORK: a page-reported script exception is the caller's code, for analytics.
      return withRemoteFailureClass(failure, error);
    }
  }
};

export const make = Effect.gen(function* PreviewAutomationBrokerMake() {
  // SCIENT-FORK:START — Only a Chrome-targeted preview call should contact the relay.
  const config = yield* Effect.serviceOption(ServerConfig);
  const home = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;
  const chrome = new ChromeTabs(
    async (signal) =>
      sharedChrome(
        signal,
        await chromeRegistries(home, environment, Option.getOrUndefined(config)?.stateDir),
      ),
    yield* HostProcess.Platform,
  );
  // SCIENT-FORK:END
  const random = yield* SecureRandom.SecureRandom;
  const state = yield* SynchronizedRef.make<BrokerState>({
    clients: new Map(),
    assignments: new Map(),
    pending: new Map(),
    requestSequence: 0,
    focusSequence: 0,
  });

  const closeConnection = Effect.fn("PreviewAutomationBroker.closeConnection")(function* (
    queue: ClientConnection["queue"],
    disconnected: ReadonlyArray<PendingRequest>,
    completeStream = false,
  ) {
    if (completeStream) {
      // Close the evicted generation's RPC stream so a responsive desktop can re-register.
      yield* Queue.clear(queue);
      yield* Queue.end(queue);
    } else {
      // Replaced registrations must not reconnect and displace their successor.
      yield* Queue.shutdown(queue);
    }
    yield* Effect.forEach(
      disconnected,
      ({ deferred, context }) =>
        Deferred.fail(deferred, new PreviewAutomationClientDisconnectedError(context)),
      { discard: true },
    );
  });

  const disconnect = Effect.fn("PreviewAutomationBroker.disconnect")(function* (
    clientId: string,
    queue: ClientConnection["queue"],
    completeStream = false,
  ) {
    yield* SynchronizedRef.modifyEffect(state, (current) => {
      if (current.clients.get(clientId)?.queue !== queue) {
        return Effect.succeed([undefined, current] as const);
      }
      const removed = removeConnectionFromState(current, clientId, queue);
      return closeConnection(queue, removed.disconnected, completeStream).pipe(
        Effect.as([undefined, removed.state] as const),
      );
    });
  });

  const acquireConnection = Effect.fn("PreviewAutomationBroker.acquireConnection")(function* (
    host: PreviewAutomationHost,
    options: PreviewAutomationConnectOptions | undefined,
  ) {
    const clientId = host.clientId;
    const queue = yield* Queue.unbounded<PreviewAutomationStreamEvent, Cause.Done>();
    const connectionId = yield* random.uuidV4();
    yield* Queue.offer(queue, { type: "connected", connectionId });
    const connection: ClientConnection = {
      clientId,
      connectionId,
      environmentId: host.environmentId,
      supportedOperations: new Set(host.supportedOperations ?? PREVIEW_AUTOMATION_V1_OPERATIONS),
      focused: false,
      preferred: options?.preferred ?? false,
      liveTabs: [],
      focusOrder: 0,
      queue,
    };
    const registration = yield* SynchronizedRef.modify(state, (current) => {
      const previousConnection = current.clients.get(clientId);
      const removed = previousConnection
        ? removeConnectionFromState(current, clientId, previousConnection.queue)
        : { state: current, disconnected: [] };
      const clients = new Map(removed.state.clients);
      const focusSequence = removed.state.focusSequence + 1;
      const registeredConnection = { ...connection, focusOrder: focusSequence };
      clients.set(clientId, registeredConnection);
      return [
        {
          previousConnection,
          disconnected: removed.disconnected,
          registeredConnection,
        },
        { ...removed.state, clients, focusSequence },
      ] as const;
    });
    if (registration.previousConnection) {
      yield* closeConnection(registration.previousConnection.queue, registration.disconnected);
    }
    return registration.registeredConnection;
  });

  const connect: PreviewAutomationBroker["Service"]["connect"] = Effect.fn(
    "PreviewAutomationBroker.connect",
  )((host, options) =>
    Effect.succeed(
      Stream.unwrap(
        Effect.acquireRelease(acquireConnection(host, options), (connection) =>
          disconnect(connection.clientId, connection.queue),
        ).pipe(Effect.map((connection) => Stream.fromQueue(connection.queue))),
      ),
    ),
  );

  const focusHost: PreviewAutomationBroker["Service"]["focusHost"] = Effect.fn(
    "PreviewAutomationBroker.focusHost",
  )(function* (host) {
    yield* SynchronizedRef.update(state, (current) => {
      const currentHost = current.clients.get(host.clientId);
      if (
        !currentHost ||
        currentHost.environmentId !== host.environmentId ||
        currentHost.connectionId !== host.connectionId
      ) {
        return current;
      }
      const clients = new Map(current.clients);
      const focusSequence = host.focused ? current.focusSequence + 1 : current.focusSequence;
      clients.set(host.clientId, {
        ...currentHost,
        focused: host.focused,
        liveTabs: host.liveTabs ?? currentHost.liveTabs,
        focusOrder: host.focused ? focusSequence : currentHost.focusOrder,
      });
      return { ...current, clients, focusSequence };
    });
  });

  const respond: PreviewAutomationBroker["Service"]["respond"] = Effect.fn(
    "PreviewAutomationBroker.respond",
  )(function* (response, discarded) {
    const pending = yield* SynchronizedRef.modify(state, (current) => {
      const entry = current.pending.get(response.requestId);
      if (
        !entry ||
        entry.context.clientId !== response.clientId ||
        entry.context.connectionId !== response.connectionId
      ) {
        return [undefined, current] as const;
      }
      const next = new Map(current.pending);
      next.delete(response.requestId);
      return [entry, { ...current, pending: next }] as const;
    });
    if (!pending) return yield* discarded ?? Effect.void;
    if (response.ok) {
      yield* Deferred.succeed(pending.deferred, response.result);
    } else {
      yield* Deferred.fail(
        pending.deferred,
        response.error
          ? classifyResponseError(pending.context, response.error)
          : new PreviewAutomationMalformedResponseError(pending.context),
      );
    }
  });

  const invoke = Effect.fn("PreviewAutomationBroker.invoke")(function* <A = unknown>(
    input: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0],
  ): Effect.fn.Return<A, PreviewAutomationError> {
    // SCIENT-FORK:START — Explicit Chrome selections stay outside normal host assignments.
    if (targetsChrome(input)) {
      const { operation, scope } = input;
      const requestId = yield* random.uuidV4();
      return yield* Effect.tryPromise({
        try: (signal) => chrome.invoke(input, signal) as Promise<A>,
        catch: (error) => {
          const failure = {
            operation,
            environmentId: scope.environmentId,
            threadId: scope.threadId,
            providerSessionId: scope.providerSessionId,
            providerInstanceId: scope.providerInstanceId,
            ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
            clientId: "chrome",
            connectionId: "chrome",
            requestId,
            remoteTag: "ChromeRelayError",
            remoteMessageLength: error instanceof Error ? error.message.length : 0,
            cause: error,
            timeoutMs: input.timeoutMs ?? PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS,
          };
          // A person using the tab is told apart from a failure, as in the server browser.
          return isBrowserControlInterrupted(error)
            ? new PreviewAutomationControlInterruptedError({
                ...failure,
                reason: error.reason,
                guidance: truncateReason(error.message),
              })
            : new PreviewAutomationExecutionError({
                ...failure,
                reason: truncateReason(
                  error instanceof Error ? error.message : "Chrome disconnected.",
                ),
              });
        },
      });
    }
    // SCIENT-FORK:END
    const deferred = yield* Deferred.make<unknown, PreviewAutomationError>();
    const route = yield* SynchronizedRef.modify(state, (current) => {
      const assignments = new Map(
        Array.from(current.assignments).filter(([, assignment]) => {
          const connection = current.clients.get(assignment.clientId);
          return (
            connection?.connectionId === assignment.connectionId &&
            connection.queue === assignment.queue
          );
        }),
      );
      const assignmentKey = hostAssignmentKey(input.scope);
      // SCIENT-FORK:START — Only the server browser knows how to verify a persistent store.
      const bound =
        typeof input.input === "object" &&
        input.input !== null &&
        "scientPersistentKey" in input.input;
      const eligible = (host: ClientConnection) =>
        !bound || (host.preferred && host.clientId === SERVER_BROWSER_AUTOMATION_CLIENT_ID);
      // SCIENT-FORK:END
      const assigned = assignments.get(assignmentKey);
      const assignedConnection = assigned ? current.clients.get(assigned.clientId) : undefined;
      const hasLiveAssignment = assignedConnection?.environmentId === input.scope.environmentId;
      // Pin interactions to one desktop runtime so cookie/DOM state cannot jump between hosts.
      const ownsTargetTab = (host: ClientConnection, visibleOnly = false) =>
        host.liveTabs.some(
          (tab) =>
            // SCIENT-FORK: the transport-neutral scope names its thread directly.
            tab.threadId === input.scope.threadId &&
            (!visibleOnly || tab.visible === true) &&
            (input.tabId === undefined || tab.tabId === input.tabId),
        );
      const connection =
        // SCIENT-FORK: Never downgrade a host-bound request to a desktop connection.
        hasLiveAssignment &&
        eligible(assignedConnection) &&
        supportsOperation(assignedConnection, input.operation)
          ? assignedConnection
          : hasLiveAssignment
            ? undefined
            : Array.from(current.clients.values())
                .filter(
                  (host) =>
                    host.environmentId === input.scope.environmentId &&
                    // SCIENT-FORK: The eligible runtime owns this environment's browser store.
                    eligible(host) &&
                    supportsOperation(host, input.operation),
                )
                .sort(
                  (left, right) =>
                    Number(input.tabId !== undefined && ownsTargetTab(right)) -
                      Number(input.tabId !== undefined && ownsTargetTab(left)) ||
                    Number(right.preferred) - Number(left.preferred) ||
                    Number(ownsTargetTab(right, true)) - Number(ownsTargetTab(left, true)) ||
                    Number(ownsTargetTab(right)) - Number(ownsTargetTab(left)) ||
                    Number(right.focused) - Number(left.focused) ||
                    right.focusOrder - left.focusOrder,
                )[0];
      if (!connection) {
        if (!hasLiveAssignment) assignments.delete(assignmentKey);
        return [undefined, { ...current, assignments }] as const;
      }
      // SCIENT-FORK:START — sent upstream with the status reconnect fix: status may finish recovering the browser.
      // Opening or recovering a tab may install Chromium for ten minutes.
      const timeoutMs =
        input.timeoutMs ??
        ((input.operation === "open" || input.operation === "status") && connection.preferred
          ? 660_000
          : PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS);
      // SCIENT-FORK:END
      const canReuseAssignedTab =
        assigned !== undefined &&
        assigned.connectionId === connection.connectionId &&
        assigned.queue === connection.queue;
      if (!canReuseAssignedTab) {
        assignments.set(assignmentKey, {
          clientId: connection.clientId,
          connectionId: connection.connectionId,
          queue: connection.queue,
        });
      }

      const requestSequence = current.requestSequence;
      const requestId = `preview-${requestSequence}`;
      const tabId = input.tabId ?? (canReuseAssignedTab ? assigned.tabId : undefined);
      const selectorDiagnostics = selectorDiagnosticsFromInput(input.input);
      const context: PreviewAutomationRequestErrorContext = {
        operation: input.operation,
        // SCIENT-FORK:START — Scient callers pass the transport-neutral invocation scope.
        environmentId: input.scope.environmentId,
        threadId: input.scope.threadId,
        providerSessionId: input.scope.providerSessionId,
        providerInstanceId: input.scope.providerInstanceId,
        // SCIENT-FORK:END
        clientId: connection.clientId,
        connectionId: connection.connectionId,
        requestId,
        ...(tabId === undefined ? {} : { tabId }),
        timeoutMs,
        ...selectorDiagnostics,
      };
      const pending = new Map(current.pending);
      pending.set(requestId, { queue: connection.queue, deferred, context });
      return [
        { connection, requestId, requestContext: context, requestSequence },
        { ...current, assignments, pending, requestSequence: current.requestSequence + 1 },
      ] as const;
    });
    if (!route) {
      return yield* new PreviewAutomationNoAvailableHostError({
        operation: input.operation,
        // SCIENT-FORK:START — Scient callers pass the transport-neutral invocation scope.
        environmentId: input.scope.environmentId,
        threadId: input.scope.threadId,
        providerSessionId: input.scope.providerSessionId,
        providerInstanceId: input.scope.providerInstanceId,
        // SCIENT-FORK:END
      });
    }
    const { connection, requestId, requestContext, requestSequence } = route;
    const { timeoutMs } = requestContext;
    let targetTabId = requestContext.tabId;
    const resolveEvaluationTarget =
      input.operation === "evaluate" &&
      targetTabId === undefined &&
      connection.clientId === SERVER_BROWSER_AUTOMATION_CLIENT_ID;
    if (!resolveEvaluationTarget) input.onTargetTab?.(targetTabId);
    const removePending = SynchronizedRef.update(state, (next) => {
      if (!next.pending.has(requestId)) return next;
      const pending = new Map(next.pending);
      pending.delete(requestId);
      return { ...next, pending };
    });
    const awaitResponse = Effect.fn("PreviewAutomationBroker.awaitResponse")(function* () {
      // SCIENT-FORK
      const caller = yield* Effect.abortSignal;
      const offered = yield* SynchronizedRef.modifyEffect(state, (current) => {
        // Serialize generation checks and offers with queue closure; routes can outlive eviction.
        if (
          current.clients.get(connection.clientId)?.queue !== connection.queue ||
          !current.pending.has(requestId)
        ) {
          return Effect.succeed([false, current] as const);
        }
        return Queue.offer(connection.queue, {
          type: "request",
          connectionId: connection.connectionId,
          request: {
            requestId,
            // SCIENT-FORK: the transport-neutral scope names its thread directly.
            threadId: input.scope.threadId,
            tabId: requestContext.tabId,
            ...(resolveEvaluationTarget
              ? {
                  [onEvaluationTarget]: (tabId: PreviewTabId) => {
                    targetTabId = tabId;
                  },
                }
              : {}),
            // SCIENT-FORK:START
            ...(connection.clientId === SERVER_BROWSER_AUTOMATION_CLIENT_ID
              ? { [callerSignal]: caller }
              : {}),
            // SCIENT-FORK:END
            tabIdExplicit: input.tabId !== undefined,
            agentSessionId: hostAssignmentKey(input.scope),
            // SCIENT-FORK:START — Never derive this from a page or model-supplied input.
            ...(input.guardedSignIn &&
            connection.preferred &&
            connection.clientId === SERVER_BROWSER_AUTOMATION_CLIENT_ID
              ? { scientSignIn: true as const }
              : {}),
            ...(input.agentScript ? { scientAgentScript: true as const } : {}),
            // SCIENT-FORK:END
            operation: input.operation,
            input: input.input,
            timeoutMs,
          },
        }).pipe(Effect.map((offered) => [offered, current] as const));
      });
      if (!offered) {
        const completion = yield* Deferred.poll(deferred);
        if (Option.isSome(completion)) {
          return (yield* completion.value) as A;
        }
        return yield* new PreviewAutomationRequestQueueClosedError(requestContext);
      }
      // The browser timer starts on delivery; allow its timeout response before evicting the host.
      // SCIENT-FORK:START — The grace is its own timer. macOS counts sleep, so after one a single
      // timer is overdue together with the browser's, and would end the call before the browser
      // could answer.
      const response = Deferred.await(deferred);
      let result = yield* response.pipe(Effect.timeoutOption(timeoutMs));
      if (Option.isNone(result) && input.updateCurrentTab !== false)
        result = yield* response.pipe(Effect.timeoutOption(HOST_RESPONSE_GRACE_MS));
      // SCIENT-FORK:END
      return yield* Option.match(result, {
        // The enclosing operation owns the span for this inline handler.
        onNone: Effect.fnUntraced(function* () {
          // Never replay possibly applied actions; slow metadata reads must not evict the host.
          // The in-process server browser is shared by every thread and cannot hang its stream.
          if (
            input.updateCurrentTab !== false &&
            connection.clientId !== SERVER_BROWSER_AUTOMATION_CLIENT_ID
          ) {
            yield* disconnect(connection.clientId, connection.queue, true);
          }
          return yield* new PreviewAutomationTimeoutError(requestContext);
        }),
        onSome: (value) => Effect.succeed(value as A),
      });
    });
    const assignmentKey = hostAssignmentKey(input.scope);
    const updateAssignment = (
      update: (assignment: HostAssignment, nextSequence: number) => HostAssignment,
    ) =>
      SynchronizedRef.update(state, (current) => {
        const assignment = current.assignments.get(assignmentKey);
        if (
          !assignment ||
          assignment.connectionId !== connection.connectionId ||
          assignment.queue !== connection.queue
        ) {
          return current;
        }
        const assignments = new Map(current.assignments);
        assignments.set(assignmentKey, update(assignment, current.requestSequence));
        return { ...current, assignments };
      });
    // The newest pick wins in any answer order; it also outdates every report asked before it landed.
    const rememberCurrentTab = (tabId: PreviewTabId | null) =>
      updateAssignment((assignment, nextSequence) => {
        const isPick =
          tabId !== null &&
          (input.operation === "open" ||
            (input.tabId !== undefined && input.operation !== "status"));
        const newest = isPick ? assignment.pickSequence : assignment.tabSequence;
        const goneAt = tabId === null ? undefined : assignment.goneTabs?.get(tabId);
        if (Math.max(newest ?? 0, goneAt ?? 0) > requestSequence) return assignment;
        return {
          ...assignment,
          tabId: tabId ?? undefined,
          ...(isPick
            ? { tabSequence: nextSequence, pickSequence: requestSequence }
            : { tabSequence: requestSequence }),
        };
      });
    const forgetTab = (tabId: PreviewTabId) =>
      updateAssignment((assignment, nextSequence) => ({
        ...assignment,
        goneTabs: new Map(assignment.goneTabs).set(tabId, nextSequence),
        ...(assignment.tabId === tabId ? { tabId: undefined } : {}),
      }));
    const result = yield* awaitResponse().pipe(
      // SCIENT-FORK: ends the caller's signal with the wait.
      Effect.scoped,
      Effect.ensuring(removePending),
      Effect.catchTags({
        PreviewAutomationTabNotFoundError: Effect.fnUntraced(function* (error) {
          if (error.tabId === undefined) return yield* error;
          if (input.updateCurrentTab !== false) yield* forgetTab(error.tabId);
          if (input.tabId !== undefined) return yield* error;
          // The tab came from the assignment, so do not name it.
          const { tabId: _tabId, ...fields } = error;
          return yield* new PreviewAutomationTabNotFoundError({ ...fields, cause: error.cause });
        }),
      }),
    );
    if (resolveEvaluationTarget) input.onTargetTab?.(targetTabId);
    if (input.updateCurrentTab === false) return result;
    // Evaluation returns arbitrary page data, including objects with their own tabId.
    const responseTabId = input.operation === "evaluate" ? targetTabId : readResultTabId(result);
    const resultTabId = responseTabId === undefined ? input.tabId : responseTabId;
    if (
      requestContext.tabId !== undefined &&
      (input.operation === "close" || responseTabId === null)
    ) {
      // The tab is gone: it never becomes current again, and if it was current, none is.
      yield* forgetTab(requestContext.tabId);
    } else if (input.operation !== "close" && resultTabId !== undefined) {
      // SCIENT-FORK:START — Keep the previous assignment until Accounts confirms the page.
      if (input.operation === "status" && input.deferTabSelection) {
        input.deferTabSelection(rememberCurrentTab(resultTabId));
        return result;
      }
      // SCIENT-FORK:END
      yield* rememberCurrentTab(resultTabId);
    }
    return result;
  });

  return PreviewAutomationBroker.of({ connect, focusHost, respond, invoke });
}).pipe(Effect.withSpan("PreviewAutomationBroker.make"));

export const layer = Layer.effect(PreviewAutomationBroker, make);
