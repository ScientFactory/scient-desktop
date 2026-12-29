import * as Schema from "effect/Schema";

import {
  ForwardCompatibleOptional,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/**
 * Provider-owned connection methods that Scient can currently orchestrate.
 *
 * Credentials never cross this contract. A method only identifies an
 * official provider flow that the server is allowed to start.
 */
export const ProviderConnectionMethod = Schema.Literals([
  "codex_browser",
  "codex_device_code",
  "claude_subscription",
  "claude_console",
  "antigravity_google",
  "antigravity_credentials",
  // Retired with the Grok CLI. An older server still reports them.
  "grok_account",
  "grok_device_code",
  "droid_device_pairing",
  "cursor_browser",
  "scient_agent_account",
]);
export type ProviderConnectionMethod = typeof ProviderConnectionMethod.Type;

/**
 * One entry of a provider's own sign-in list, for a provider that connects to
 * several model accounts (Scient Agent). The provider reports the list; Scient
 * does not curate it.
 */
export const ProviderConnectionAccountId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9._-]+$/),
);
export type ProviderConnectionAccountId = typeof ProviderConnectionAccountId.Type;

/** Names one question of a connection operation; minted by the server. */
export const ProviderConnectionQuestionId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[A-Za-z0-9._-]+$/),
);
export type ProviderConnectionQuestionId = typeof ProviderConnectionQuestionId.Type;

export const ProviderConnectionAccount = Schema.Struct({
  id: ProviderConnectionAccountId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  /** `account` signs in through a browser or device flow; `key` asks for a pasted API key. */
  kind: Schema.Literals(["account", "key"]),
  /** Usable now, from a stored sign-in or from the provider's environment. */
  connected: Schema.Boolean,
  /** A sign-in is stored for it, so signing out has something to remove. */
  canDisconnect: Schema.Boolean,
  /**
   * Not signed in, but the provider offers its models anyway, as for a local server that usually
   * asks for no key. A server may still refuse; a turn that proves it does clears this.
   */
  signInOptional: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Another entry of the list whose account this one signs in to: the two keep
   * one stored sign-in (ChatGPT's browser and device flows), so they share
   * their status and their sign-out, and the account is shown once.
   */
  sameAccountAs: Schema.optionalKey(ProviderConnectionAccountId),
  /** The signed-in account's email, when the provider reports it. */
  email: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(254))),
  emails: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(254))).check(
      Schema.isMaxLength(32),
    ),
  ),
});
export type ProviderConnectionAccount = typeof ProviderConnectionAccount.Type;

export const ProviderConnectionOperationStatus = Schema.Literals([
  "starting",
  "waiting_for_browser",
  "waiting_for_device_code",
  "verifying",
  "connected",
  "failed",
  "cancelled",
]);
export type ProviderConnectionOperationStatus = typeof ProviderConnectionOperationStatus.Type;

/**
 * How Scient should treat a provider-supplied authorization URL.
 *
 * Primary URLs are opened by the host as part of the normal connection flow.
 * Manual fallback URLs are retained for explicit user recovery only because
 * the provider process owns the normal browser launch and callback.
 */
export const ProviderAuthorizationUrlKind = Schema.Literals(["primary", "manual_fallback"]);
export type ProviderAuthorizationUrlKind = typeof ProviderAuthorizationUrlKind.Type;

/**
 * Why a sign-in failed, set where the failure is known, never read from its message.
 * `timeout` is a deadline Scient set; `verification` an accepted account Scient could not
 * confirm; `post_signin_setup` a failure after the provider accepted the sign-in.
 */
export const ProviderConnectionFailureReason = Schema.Literals([
  "start_failed",
  "no_signin_page",
  "invalid_response",
  "timeout",
  "provider_failed",
  "provider_exited",
  "verification",
  "post_signin_setup",
  "flow_stopped",
  "unknown",
]);
export type ProviderConnectionFailureReason = typeof ProviderConnectionFailureReason.Type;

const connectionFailureReasons = new WeakMap<object, ProviderConnectionFailureReason>();

/**
 * Records why a sign-in failed on the error that says so, where the failure is
 * known, for errors whose own type has no field for it. The first mark wins.
 */
export function markProviderConnectionFailure<E>(
  reason: ProviderConnectionFailureReason,
  error: E,
): E {
  if (typeof error === "object" && error !== null && !connectionFailureReasons.has(error)) {
    connectionFailureReasons.set(error, reason);
  }
  return error;
}

/** The reason marked on an error, or on the first marked error among `errors`. */
export function providerConnectionFailureReason(
  ...errors: ReadonlyArray<unknown>
): ProviderConnectionFailureReason | undefined {
  for (const error of errors) {
    if (typeof error !== "object" || error === null) continue;
    const reason = connectionFailureReasons.get(error);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

/**
 * Opaque, client-generated id of one start request. It lets the client that
 * started a sign-in recognize its operation in streamed snapshots, so it can
 * open the sign-in page even if the start command's reply never arrives.
 */
export const ProviderSignInRequestId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9-]{8,64}$/),
);
export type ProviderSignInRequestId = typeof ProviderSignInRequestId.Type;

export const ProviderConnectionOperation = Schema.Struct({
  operationId: TrimmedNonEmptyString,
  method: ProviderConnectionMethod,
  status: ProviderConnectionOperationStatus,
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
  message: TrimmedNonEmptyString,
  // Match the native provider-auth handoff; OAuth URLs must never be truncated.
  authorizationUrl: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(16_384))),
  authorizationUrlKind: Schema.optionalKey(ProviderAuthorizationUrlKind),
  /** Deadline of this answer only. Omitted on older hosts. */
  responseExpiresAt: Schema.optionalKey(IsoDateTime),
  authorizationConfirmed: Schema.optionalKey(Schema.Boolean),
  /** True only while the live provider process can accept a pasted one-time code. */
  acceptsAuthorizationCode: Schema.optionalKey(Schema.Boolean),
  /** The provider may require a complete OAuth redirect URL instead of a code. */
  authorizationResponseKind: Schema.optionalKey(Schema.Literals(["code", "callback_url"])),
  userCode: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(64), Schema.isPattern(/^[A-Za-z0-9-]+$/)),
  ),
  /** Which entry of the provider's sign-in list this operation is for. */
  account: Schema.optionalKey(ProviderConnectionAccountId),
  /** What the provider asks the user to do or paste, in its own words. */
  instructions: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  /**
   * A failed operation whose provider accepted the account sign-in: the failure came while
   * starting a session or verifying the account, so the sign-in itself did finish.
   */
  failedAfterSignIn: Schema.optionalKey(Schema.Boolean),
  /** The start request that created this operation, when its client sent one. */
  signInRequestId: Schema.optionalKey(ProviderSignInRequestId),
  /**
   * The question an answer is accepted for. A flow can ask several in turn;
   * a submission echoes this so an answer typed for an earlier one is refused.
   */
  questionId: Schema.optionalKey(ProviderConnectionQuestionId),
  /** Why a failed operation failed. */
  failureReason: ForwardCompatibleOptional(ProviderConnectionFailureReason),
});
export type ProviderConnectionOperation = typeof ProviderConnectionOperation.Type;

export const ProviderRuntimeSource = Schema.Literals([
  "custom",
  "system",
  "scient_managed",
  "registry",
  "missing",
  "unknown",
]);
export type ProviderRuntimeSource = typeof ProviderRuntimeSource.Type;

export const ProviderRuntimeSupportTier = Schema.Literals([
  "fully_assisted",
  "external_runtime_supported",
  "manual_or_advanced_only",
  "unsupported",
]);
export type ProviderRuntimeSupportTier = typeof ProviderRuntimeSupportTier.Type;

export const ProviderManagedRuntimeAction = Schema.Literals([
  "install",
  "update",
  "repair",
  "remove",
]);
export type ProviderManagedRuntimeAction = typeof ProviderManagedRuntimeAction.Type;

export const ProviderRuntimeOperationStatus = Schema.Literals([
  "preparing",
  "downloading",
  "verifying",
  "installing",
  "testing",
  "activating",
  "removing",
  "succeeded",
  "failed",
  "cancelled",
]);
export type ProviderRuntimeOperationStatus = typeof ProviderRuntimeOperationStatus.Type;

/** Why a failed runtime operation failed, from its error types; never its message. */
export const ProviderRuntimeFailureClass = Schema.Literals([
  "network",
  "timeout",
  "http_4xx",
  "http_5xx",
  "checksum",
  "size_mismatch",
  "certificate",
  "disk_full",
  "permission",
  "extract",
  "cancelled",
  "busy",
  "other",
]);
export type ProviderRuntimeFailureClass = typeof ProviderRuntimeFailureClass.Type;

/** The install step a failed operation stopped in; `refresh` means the new runtime was active. */
export const ProviderRuntimeFailedCheck = Schema.Literals([
  "smoke",
  "reserve",
  "stop_sessions",
  "rpc_start",
  "protocol",
  "version",
  "get_state",
  "qualification",
  "activation",
  "rollback",
  "refresh",
]);
export type ProviderRuntimeFailedCheck = typeof ProviderRuntimeFailedCheck.Type;

export const ProviderRuntimeOperation = Schema.Struct({
  operationId: TrimmedNonEmptyString,
  action: ProviderManagedRuntimeAction,
  status: ProviderRuntimeOperationStatus,
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
  message: TrimmedNonEmptyString,
  downloadedBytes: Schema.optionalKey(NonNegativeInt),
  totalBytes: Schema.optionalKey(PositiveInt),
  /**
   * The new runtime is ready but not yet active: switching stops the provider's
   * sessions, so it waits for their running turns to finish. Optional so older
   * clients keep decoding the operation.
   */
  waitingForIdle: Schema.optionalKey(Schema.Boolean),
  /**
   * The download failed in a way that is usually temporary and is waiting to
   * try again; `message` says why and which try. Optional for older clients.
   */
  retrying: Schema.optionalKey(Schema.Boolean),
  /** Set on a failed operation. Optional for older clients. */
  failureClass: Schema.optionalKey(ProviderRuntimeFailureClass),
  /** Set on a failed operation when the step is known. Optional for older clients. */
  failedCheck: ForwardCompatibleOptional(ProviderRuntimeFailedCheck),
  /**
   * Scient started it on its own, not the user: clients show its progress where the
   * user looks for the provider, and no notice, failure or cancellation.
   */
  background: Schema.optionalKey(Schema.Boolean),
  /** Which background try this is, from 1, for analytics. */
  attempt: Schema.optionalKey(PositiveInt),
  /**
   * How the download went, for analytics: once complete, or as far as a failed try got. Fields
   * after `compressed` are optional so older clients keep decoding the operation.
   */
  download: Schema.optionalKey(
    Schema.Struct({
      resumedBytes: NonNegativeInt,
      source: Schema.Literals(["primary", "fallback"]),
      compressed: Schema.Boolean,
      sourceKind: ForwardCompatibleOptional(Schema.Literals(["scient_mirror", "github", "vendor"])),
      tries: Schema.optionalKey(PositiveInt),
      progressPercent: Schema.optionalKey(NonNegativeInt),
      /** Received bytes per second of request time; kept bytes and waits between tries excluded. */
      bytesPerSecond: Schema.optionalKey(NonNegativeInt),
      /** How the latest try's connection failed; `stalled` is 30 seconds without data. */
      networkKind: ForwardCompatibleOptional(
        Schema.Literals([
          "dns",
          "refused",
          "reset",
          "unreachable",
          "connect_timeout",
          "stalled",
          "cut_off",
          "other",
        ]),
      ),
      /** Why the zstd copy failed, when the raw binary was downloaded after it. */
      compressedFailure: ForwardCompatibleOptional(ProviderRuntimeFailureClass),
    }),
  ),
});
export type ProviderRuntimeOperation = typeof ProviderRuntimeOperation.Type;

/**
 * Scient-owned launch diagnostics for assisted recovery. Never includes
 * credentials; executable/home are display-only coordinates.
 */
export const ProviderRuntimeDiagnostics = Schema.Struct({
  executable: TrimmedNonEmptyString,
  version: Schema.NullOr(TrimmedNonEmptyString),
  homePath: Schema.NullOr(TrimmedNonEmptyString),
  backend: TrimmedNonEmptyString,
});
export type ProviderRuntimeDiagnostics = typeof ProviderRuntimeDiagnostics.Type;

/** App-owned registry installation facts; paths never confer execution authority. */
export const ProviderRegistryInstallation = Schema.Struct({
  agentId: TrimmedNonEmptyString,
  distribution: Schema.Literals(["binary", "npx", "uvx"]),
  version: TrimmedNonEmptyString,
  /** Older confined binary caches may predate installation receipts. */
  installer: Schema.optionalKey(TrimmedNonEmptyString),
  installRoot: TrimmedNonEmptyString,
  executablePath: TrimmedNonEmptyString,
  packageSpec: Schema.optionalKey(TrimmedNonEmptyString),
  packageVersion: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ProviderRegistryInstallation = typeof ProviderRegistryInstallation.Type;

/**
 * How current Scient's list of qualified managed releases is. The last good
 * list stays in use when a check fails.
 */
export const ProviderRuntimeCatalogFreshness = Schema.Struct({
  /** When the list was last fetched or confirmed unchanged; null before the first check. */
  checkedAt: Schema.NullOr(IsoDateTime),
  /** The latest check, when it failed. */
  failure: Schema.NullOr(
    Schema.Struct({
      at: IsoDateTime,
      message: TrimmedNonEmptyString,
    }),
  ),
  /** Automatic update checks are turned off in this server's settings. */
  checksDisabled: Schema.Boolean,
});
export type ProviderRuntimeCatalogFreshness = typeof ProviderRuntimeCatalogFreshness.Type;

/** Why a provider's status check failed, from its error types; never its message. */
export const ProviderStatusCheckFailure = Schema.Literals([
  "version_timeout",
  "version_failed",
  "start_failed",
  "busy",
  "command_timeout",
  "command_failed",
  "exit",
  "parse",
  "other",
]);
export type ProviderStatusCheckFailure = typeof ProviderStatusCheckFailure.Type;

export const ProviderRuntimeSummary = Schema.Struct({
  source: ProviderRuntimeSource,
  supportTier: ProviderRuntimeSupportTier,
  target: TrimmedNonEmptyString,
  actions: Schema.Array(ProviderManagedRuntimeAction),
  managedVersion: Schema.NullOr(TrimmedNonEmptyString),
  /** Latest qualified catalog version when `update` is currently available. */
  availableManagedVersion: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  /** The newest qualified release for this computer, whether or not it can be installed here. */
  qualifiedVersion: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  previousManagedVersion: Schema.NullOr(TrimmedNonEmptyString),
  /** For runtimes Scient can manage; optional so older servers keep decoding. */
  catalog: Schema.optionalKey(ProviderRuntimeCatalogFreshness),
  operation: Schema.NullOr(ProviderRuntimeOperation),
  /** A requested change waiting for recovery; it is not a running operation. */
  pendingRecovery: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        requestId: TrimmedNonEmptyString,
        action: Schema.Literals(["install", "update", "repair"]),
        nextRetryAt: IsoDateTime,
      }),
    ),
  ),
  message: TrimmedNonEmptyString,
  /**
   * Whether the selected runtime passed the provider's own capability check, for a provider that
   * runs one; false also when the selected managed executable is missing. A failed status check of
   * a healthy runtime is not a repair; absent keeps older rules.
   */
  healthy: Schema.optionalKey(Schema.Boolean),
  diagnostics: Schema.optionalKey(ProviderRuntimeDiagnostics),
  installation: Schema.optionalKey(ProviderRegistryInstallation),
});
export type ProviderRuntimeSummary = typeof ProviderRuntimeSummary.Type;

/** What a starting sign-in says when its provider names nothing of its own. */
export const DEFAULT_PROVIDER_STARTING_MESSAGE = "Starting sign-in.";

export const ProviderConnectionSummary = Schema.Struct({
  methods: Schema.Array(ProviderConnectionMethod),
  canDisconnect: Schema.Boolean,
  operation: Schema.NullOr(ProviderConnectionOperation),
  /**
   * What the provider says while its sign-in starts, for a provider whose start
   * takes noticeably long. Clients show it from the click, before the starting
   * operation arrives.
   */
  startingMessage: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  runtime: Schema.optionalKey(ProviderRuntimeSummary),
  /**
   * The provider's own sign-in list. Present only for a provider that connects
   * to several accounts; each sign-in and sign-out then names one entry.
   */
  accounts: Schema.optionalKey(Schema.Array(ProviderConnectionAccount)),
  /**
   * Account fields stay optional and methods empty so older clients ignore them without decoding an
   * unknown scient_agent_account method. Publish account sign-in separately from operation.
   */
  accountOperation: Schema.optionalKey(Schema.NullOr(ProviderConnectionOperation)),
  /** Why the provider's latest status check failed, for a provider that names it. */
  checkFailure: ForwardCompatibleOptional(ProviderStatusCheckFailure),
});

/** The sign-in a provider is in or last ended, whichever field carries it. */
export const publishedProviderConnectionOperation = (
  connection: ProviderConnectionSummary | undefined,
): ProviderConnectionOperation | null =>
  connection?.accountOperation ?? connection?.operation ?? null;
export type ProviderConnectionSummary = typeof ProviderConnectionSummary.Type;

export const ProviderConnectionStartInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  method: ProviderConnectionMethod,
  mode: Schema.optional(Schema.Literals(["connect", "reauthenticate"])),
  /** Required when the provider lists accounts: the entry to sign in to. */
  account: Schema.optionalKey(ProviderConnectionAccountId),
  signInRequestId: Schema.optionalKey(ProviderSignInRequestId),
  /** Allow the local Antigravity CLI to use the system browser in an isolated dev app. */
  antigravityBrowser: Schema.optionalKey(Schema.Boolean),
  desktopReturn: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/return\/[a-f0-9]{32}$/),
    ),
  ),
});
export type ProviderConnectionStartInput = typeof ProviderConnectionStartInput.Type;

export const ProviderConnectionCancelInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  operationId: TrimmedNonEmptyString,
});
export type ProviderConnectionCancelInput = typeof ProviderConnectionCancelInput.Type;

/**
 * Asks to be the one client that opens an operation's sign-in page. The server
 * grants it once per operation, only to a holder of the request id stamped on
 * it while it waits on a primary page.
 */
export const ProviderSignInPageClaimInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  operationId: TrimmedNonEmptyString,
  signInRequestId: ProviderSignInRequestId,
  /** Ephemeral renderer id, retained only while this operation is active. */
  openingId: Schema.optionalKey(ProviderSignInRequestId),
});
export type ProviderSignInPageClaimInput = typeof ProviderSignInPageClaimInput.Type;

/** A grant carries the page to open: the operation's primary URL when it was granted. */
export const ProviderSignInPageClaimResult = Schema.Union([
  Schema.Struct({
    granted: Schema.Literal(true),
    authorizationUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
  }),
  Schema.Struct({ granted: Schema.Literal(false) }),
]);
export type ProviderSignInPageClaimResult = typeof ProviderSignInPageClaimResult.Type;

const authorizationCodeHasNoControlCharacters = Schema.makeFilter((value: string) => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return "Authorization code must not contain control characters.";
    }
  }
  return true;
});

export const ProviderConnectionSubmitAuthorizationCodeInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  operationId: TrimmedNonEmptyString,
  authorizationCode: TrimmedNonEmptyString.check(
    Schema.isMaxLength(16_384),
    authorizationCodeHasNoControlCharacters,
  ),
  /**
   * The operation's `questionId` this answers. A client that predates it
   * omits it, which only the first question of an operation accepts.
   */
  questionId: Schema.optionalKey(ProviderConnectionQuestionId),
});
export type ProviderConnectionSubmitAuthorizationCodeInput =
  typeof ProviderConnectionSubmitAuthorizationCodeInput.Type;

export const ProviderConnectionDisconnectInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  /** Required when the provider lists accounts: the entry to sign out of. */
  account: Schema.optionalKey(ProviderConnectionAccountId),
});
export type ProviderConnectionDisconnectInput = typeof ProviderConnectionDisconnectInput.Type;

export const ProviderRuntimePlanInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  action: ProviderManagedRuntimeAction,
});
export type ProviderRuntimePlanInput = typeof ProviderRuntimePlanInput.Type;

export const ProviderRuntimePlan = Schema.Struct({
  instanceId: ProviderInstanceId,
  action: ProviderManagedRuntimeAction,
  target: TrimmedNonEmptyString,
  version: Schema.NullOr(TrimmedNonEmptyString),
  downloadBytes: Schema.NullOr(PositiveInt),
  sourceLabel: TrimmedNonEmptyString,
  catalogRevision: TrimmedNonEmptyString,
  message: TrimmedNonEmptyString,
  /**
   * Present when the action switches from a healthy system runtime to the
   * managed release: the system runtime's own release, null when Scient could
   * not read it. Optional so older clients and servers keep decoding the plan.
   */
  systemVersion: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  /**
   * Diagnostic comparison of `version` with `systemVersion`. The explicit
   * managed-runtime action selects Scient's qualified release regardless of
   * the system version.
   */
  olderThanSystem: Schema.optionalKey(Schema.Boolean),
  /**
   * Whether the runtime this plan installs loads the provider's own plugins, for a provider whose
   * releases differ in that. Optional so older clients and servers keep decoding the plan.
   */
  nativePlugins: Schema.optionalKey(Schema.Boolean),
});
export type ProviderRuntimePlan = typeof ProviderRuntimePlan.Type;

export const ProviderRuntimeStartInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  action: ProviderManagedRuntimeAction,
  catalogRevision: TrimmedNonEmptyString,
  /** Legacy field retained for rolling compatibility; current servers do not require it. */
  acceptOlderThanSystem: Schema.optionalKey(Schema.Boolean),
});
export type ProviderRuntimeStartInput = typeof ProviderRuntimeStartInput.Type;

export const ProviderRuntimeCancelInput = Schema.Union([
  Schema.Struct({ instanceId: ProviderInstanceId, operationId: TrimmedNonEmptyString }),
  Schema.Struct({ instanceId: ProviderInstanceId, requestId: TrimmedNonEmptyString }),
]);
export type ProviderRuntimeCancelInput = typeof ProviderRuntimeCancelInput.Type;

/** The user picked this provider in the composer, for "ready at first pick" analytics. */
export const ProviderRuntimePickInput = Schema.Struct({
  instanceId: ProviderInstanceId,
});
export type ProviderRuntimePickInput = typeof ProviderRuntimePickInput.Type;

export class ProviderConnectionError extends Schema.TaggedError<ProviderConnectionError>()(
  "ProviderConnectionError",
  {
    provider: ProviderDriverKind,
    instanceId: ProviderInstanceId,
    reason: Schema.Literals([
      "unsupported_provider",
      "provider_not_installed",
      "invalid_method",
      "already_running",
      "operation_not_found",
      "authorization_code_not_supported",
      "provider_disabled",
      "connection_failed",
      "disconnect_failed",
      "runtime_unsupported",
      "invalid_runtime_action",
      "runtime_busy",
      "runtime_plan_stale",
      "runtime_operation_not_found",
      "runtime_operation_failed",
    ]),
    message: TrimmedNonEmptyString,
  },
) {}
