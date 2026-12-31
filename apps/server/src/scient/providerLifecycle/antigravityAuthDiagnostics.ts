import { knownSignInProblem, type SignInStage } from "./antigravitySignIn.ts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AcpErrors from "effect-acp/errors";

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const isProcessExit = Schema.is(AcpErrors.AcpProcessExitedError);
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);

/**
 * Google accepted the sign-in, but the agent could not start a session with it. Lifecycle
 * presentation tells this apart from a sign-in that did not finish.
 */
export const ANTIGRAVITY_SESSION_SETUP_FAILED_MESSAGE =
  "Antigravity authenticated, but could not initialize a session or load models.";
const failureTypes = new Set([
  "ProviderSetupError",
  "AcpSpawnError",
  "AcpProcessExitedError",
  "AcpInputStreamEndedError",
  "AcpProtocolParseError",
  "AcpTransportError",
  "AcpRequestError",
]);
const systemCodes = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "ENOEXEC",
  "ENOMEM",
  "ENOSPC",
  "EIO",
  "EBUSY",
  "ETIMEDOUT",
]);

/** Select metadata, never redact arbitrary provider text after retaining it. */
export function antigravityAuthFailureDiagnostic(error: unknown, beforeAuthorizationUrl: boolean) {
  let current = error;
  let systemErrorCode: string | undefined;
  // Native platform errors may wrap errno; bound traversal, including cyclic causes.
  for (let depth = 0; depth < 4 && isRecord(current); depth++) {
    if (typeof current.code === "string" && systemCodes.has(current.code)) {
      systemErrorCode = current.code;
      break;
    }
    current = current.cause;
  }
  return {
    phase: beforeAuthorizationUrl ? "before-authorization" : "after-authorization",
    failureType:
      isRecord(error) && typeof error._tag === "string" && failureTypes.has(error._tag)
        ? error._tag
        : "unknown",
    ...(isProcessExit(error) && typeof error.code === "number" && Number.isSafeInteger(error.code)
      ? { exitCode: error.code }
      : {}),
    ...(systemErrorCode === undefined ? {} : { systemErrorCode }),
  };
}

const standardJsonRpcMessages = new Set([
  "Parse error",
  "Invalid Request",
  "Method not found",
  "Invalid params",
  "Internal error",
]);
const profileFolderNames = new Set([
  "skills",
  "plugins",
  "config",
  "conversations",
  "antigravity-cli",
  "antigravity-acp",
]);
// Node and Go spell the same failures differently, and Windows uses its own sentences.
const osErrorPatterns: ReadonlyArray<readonly [code: string, pattern: RegExp]> = [
  ["EEXIST", /\bEEXIST\b|\bfile exists\b|Cannot create a file when that file already exists\./iu],
  [
    "ENOENT",
    /\bENOENT\b|\bno such file or directory\b|The system cannot find the (?:path|file) specified\./iu,
  ],
  ["EACCES", /\bEACCES\b|\bpermission denied\b|Access is denied\./iu],
  ["EPERM", /\bEPERM\b|\boperation not permitted\b/iu],
  ["ENOTDIR", /\bENOTDIR\b|\bnot a directory\b/iu],
];
const workspaceFolderFailure =
  /failed to create workspace folder\s+"?([^"\s]+)"?\s*:\s*mkdir\b(.*)$/isu;

/** The folder's last segment, only when it is one of the agent profile's own folders. */
function profileFolder(location: string): string | undefined {
  let path = location;
  try {
    path = decodeURIComponent(location);
  } catch {
    // A malformed escape is still split like any other path.
  }
  const segment = path.split(/[\\/]+/u).findLast((part) => part.length > 0);
  return segment !== undefined && profileFolderNames.has(segment) ? segment : undefined;
}

/**
 * The agent's `data.details` reduced to a known failure shape. No text of the
 * agent's own is kept: an unrecognized message is recorded only as its kind and
 * length, because a filter of credentials and paths inside free text cannot be
 * complete.
 */
function classifyAcpRequestDetails(details: string) {
  const workspace = workspaceFolderFailure.exec(details);
  if (workspace) {
    const folder = profileFolder(workspace[1]!);
    const errorCode = osErrorPatterns.find(([, pattern]) => pattern.test(workspace[2]!))?.[0];
    return {
      detailsKind: "workspace_folder_create_failed",
      ...(folder === undefined ? {} : { detailsFolder: folder }),
      ...(errorCode === undefined ? {} : { detailsErrorCode: errorCode }),
    } as const;
  }
  return { detailsKind: "unrecognized", detailsLength: details.length } as const;
}

/**
 * Allowlisted facts of a failed ACP request, for the trace: the method this
 * client sent, the JSON-RPC code, the message only when it is a standard
 * JSON-RPC message, and the kind of failure `data.details` describes.
 */
export function antigravityAcpRequestDiagnostic(error: unknown): {
  readonly acpMethod?: string;
  readonly acpCode?: number;
  readonly acpMessage?: string;
  readonly detailsKind?: "workspace_folder_create_failed" | "unrecognized";
  readonly detailsFolder?: string;
  readonly detailsErrorCode?: string;
  readonly detailsLength?: number;
} {
  if (!isAcpRequestError(error)) return {};
  const details =
    isRecord(error.data) && typeof error.data.details === "string" ? error.data.details : undefined;
  return {
    ...(error.method === undefined ? {} : { acpMethod: error.method }),
    acpCode: error.code,
    ...(standardJsonRpcMessages.has(error.errorMessage) ? { acpMessage: error.errorMessage } : {}),
    ...(details === undefined ? {} : classifyAcpRequestDetails(details)),
  };
}

/** Where a sign-in was when it failed, in the order a sign-in runs. */
export type AntigravitySignInStep =
  | "stop_sessions"
  | "code_login"
  | "runtime_start"
  | "initialize"
  | "start"
  | "verify";

/** Which runtime the sign-in ran (on PATH, Scient's, or a set path) and whether its version was read. */
export interface AntigravityRuntimeFacts {
  readonly runtimeSource: "path" | "managed" | "override";
  readonly runtimeVersionKnown: boolean;
  readonly runtimeVersion?: string | undefined;
}

const failureTypeNames: Readonly<Record<string, string>> = {
  ProviderSetupError: "setup_error",
  AcpSpawnError: "spawn",
  AcpProcessExitedError: "process_exited",
  AcpInputStreamEndedError: "input_stream_ended",
  AcpProtocolParseError: "protocol_parse",
  AcpTransportError: "transport",
  AcpRequestError: "request",
};
const acpMethods = new Set(["initialize", "authenticate", "session/new", "session/load"]);
const setupOperations = new Set(["resolve", "configure", "start", "install"]);

/**
 * A failed sign-in's step and allowlisted failure facts for analytics: the step, the error's type,
 * a process exit code, an operating-system error code, the ACP method and JSON-RPC code, and the
 * runtime it ran. No message, path, URL or provider text.
 */
export function antigravitySignInFailureFacts(input: {
  readonly error: unknown;
  readonly step: AntigravitySignInStep;
  readonly beforeAuthorizationUrl: boolean;
  readonly failureReason: string;
  readonly runtime?: AntigravityRuntimeFacts | undefined;
}): Readonly<Record<string, string | number | boolean>> {
  const diagnostic = antigravityAuthFailureDiagnostic(input.error, input.beforeAuthorizationUrl);
  const request = antigravityAcpRequestDiagnostic(input.error);
  const operation =
    isRecord(input.error) && input.error._tag === "ProviderSetupError"
      ? input.error.operation
      : undefined;
  return {
    provider: "antigravity",
    failedStep: input.step,
    failureReason: input.failureReason,
    failureType: failureTypeNames[diagnostic.failureType] ?? "unknown",
    beforeSignInPage: input.beforeAuthorizationUrl,
    ...(diagnostic.exitCode === undefined ? {} : { exitCode: diagnostic.exitCode }),
    ...(diagnostic.systemErrorCode === undefined
      ? {}
      : { systemErrorCode: diagnostic.systemErrorCode }),
    ...(typeof operation === "string" && setupOperations.has(operation)
      ? { setupOperation: operation }
      : {}),
    ...(request.acpMethod !== undefined && acpMethods.has(request.acpMethod)
      ? { acpMethod: request.acpMethod }
      : {}),
    ...(request.acpCode === undefined ? {} : { acpCode: request.acpCode }),
    ...(input.runtime === undefined
      ? { runtimeSource: "unknown" }
      : {
          runtimeSource: input.runtime.runtimeSource,
          runtimeVersionKnown: input.runtime.runtimeVersionKnown,
        }),
  };
}

/**
 * A failure before Antigravity showed its sign-in page is its runtime's: it exited, or could not
 * be started or answer `initialize`. Later failures stay the provider's.
 */
export function antigravityEarlyFailureReason(
  error: unknown,
  beforeAuthorizationUrl: boolean,
): "provider_exited" | "start_failed" | undefined {
  if (!beforeAuthorizationUrl || !isRecord(error)) return undefined;
  switch (error._tag) {
    case "AcpProcessExitedError":
    case "AcpInputStreamEndedError":
      return "provider_exited";
    case "AcpSpawnError":
    case "AcpProtocolParseError":
      return "start_failed";
    case "AcpTransportError":
      return error.method === "initialize" ? "start_failed" : undefined;
    case "AcpRequestError":
      return error.method === "initialize" ? "start_failed" : undefined;
    case "ProviderSetupError":
      return error.operation === "resolve" ? "start_failed" : undefined;
    default:
      return undefined;
  }
}

export const recordAntigravityAuthFailure = Effect.fn(
  "antigravityAuthDiagnostics.recordAntigravityAuthFailure",
)(
  function* (
    cause: Cause.Cause<unknown>,
    beforeAuthorizationUrl: boolean,
    analytics?: {
      readonly step: AntigravitySignInStep;
      readonly attemptRef?: string | undefined;
      readonly stage?: SignInStage;
      readonly failureReason: string;
      readonly runtime?: AntigravityRuntimeFacts | undefined;
      readonly record: (properties: Readonly<Record<string, unknown>>) => Effect.Effect<void>;
    },
  ) {
    const error = Option.getOrUndefined(Cause.findErrorOption(cause));
    yield* Effect.logWarning("Antigravity sign-in failed.").pipe(
      Effect.annotateLogs({
        ...antigravityAuthFailureDiagnostic(error, beforeAuthorizationUrl),
        ...antigravityAcpRequestDiagnostic(error),
        ...(analytics === undefined ? {} : { step: analytics.step }),
      }),
    );
    if (analytics !== undefined) {
      const problem =
        isRecord(error) && error._tag === "ProviderSetupError" && typeof error.detail === "string"
          ? knownSignInProblem(error.detail)
          : undefined;
      yield* analytics.record({
        ...(analytics.attemptRef
          ? { attemptRef: analytics.attemptRef, stage: analytics.stage }
          : {}),
        ...(problem ? { problem } : {}),
        ...antigravitySignInFailureFacts({
          error,
          step: analytics.step,
          beforeAuthorizationUrl,
          failureReason: analytics.failureReason,
          runtime: analytics.runtime,
        }),
      });
    }
  },
  (effect) => effect.pipe(Effect.ignoreCause({ log: false })),
);
