import type { ScientLatexBuildFailureClass } from "@t3tools/contracts/scientLatex";
import type { ComputeExecutionResultRecord } from "@scientfactory/compute";
import type { FailureCategory, FailureOwner } from "@scientfactory/analytics";
import type { ComputeCaptureReason } from "../scient/compute/ComputeCaptureStatus.ts";

/**
 * Who a failure belongs to, decided where the typed failure is still in hand. Only these closed
 * values leave the computer: never code, messages, paths or error names.
 */
export interface FailureAttribution {
  readonly failureOwner: FailureOwner;
  readonly failureCategory: FailureCategory;
}

const PYTHON_ERRORS: Readonly<Record<string, FailureCategory>> = {
  ModuleNotFoundError: "missing-dependency",
  ImportError: "missing-dependency",
  MemoryError: "out-of-memory",
  RecursionError: "code-error",
  SyntaxError: "syntax",
  IndentationError: "syntax",
  TabError: "syntax",
  NameError: "code-error",
  UnboundLocalError: "code-error",
  TypeError: "code-error",
  ValueError: "code-error",
  KeyError: "code-error",
  IndexError: "code-error",
  AttributeError: "code-error",
  ZeroDivisionError: "code-error",
  ArithmeticError: "code-error",
  OverflowError: "code-error",
  FloatingPointError: "code-error",
  AssertionError: "assertion",
  NotImplementedError: "code-error",
  RuntimeError: "code-error",
  StopIteration: "code-error",
  LookupError: "code-error",
  UnicodeDecodeError: "data",
  UnicodeEncodeError: "data",
  UnicodeError: "data",
  EOFError: "data",
  FileNotFoundError: "filesystem",
  IsADirectoryError: "filesystem",
  NotADirectoryError: "filesystem",
  FileExistsError: "filesystem",
  PermissionError: "permission",
  OSError: "filesystem",
  IOError: "filesystem",
  TimeoutError: "network",
  ConnectionError: "network",
  ConnectionRefusedError: "network",
  ConnectionResetError: "network",
  ConnectionAbortedError: "network",
  BrokenPipeError: "network",
  KeyboardInterrupt: "interrupted",
  SystemExit: "exited",
  Exception: "code-error",
  // Common library failures whose names say what kind of problem they are.
  HTTPError: "network",
  URLError: "network",
  ParserError: "data",
  EmptyDataError: "data",
  LinAlgError: "code-error",
  ValidationError: "data",
};

const OWNER_OF_CATEGORY: Partial<Record<FailureCategory, FailureOwner>> = {
  "missing-dependency": "environment",
  "out-of-memory": "environment",
  permission: "environment",
  network: "external",
  interrupted: "code",
  exited: "code",
};

/** A runtime-reported error: the executed code failed, unless its name says otherwise. */
function runtimeErrorAttribution(
  errorName: string | undefined,
  managedRuntime = false,
): FailureAttribution {
  if (errorName === undefined) return { failureOwner: "code", failureCategory: "runtime-reported" };
  const name = errorName.split(".").at(-1) ?? errorName;
  const category = PYTHON_ERRORS[name] ?? "code-error";
  // Scient-managed Python promises its Toolkits, so a missing module there may be ours.
  const owner =
    category === "missing-dependency" && managedRuntime
      ? "unknown"
      : (OWNER_OF_CATEGORY[category] ?? "code");
  return { failureOwner: owner, failureCategory: category };
}

/** Why a compute runtime was lost, from Scient's own fixed loss reasons. */
export type ComputeLossReason =
  | "server-restart"
  | "transport-failed"
  | "admission-timeout"
  | "persistence-failed"
  | "kernel-exited"
  | "kernel-connection"
  | "protocol-error"
  | "missing-capability"
  | "exited";

export type ComputeRunFailureFacts =
  | { readonly kind: "runtime-reported"; readonly errorName: string | undefined }
  | { readonly kind: "not-admitted" }
  | { readonly kind: "lost"; readonly reason: ComputeLossReason }
  /** The session never became ready; its own failure, when known, is the run's too. */
  | { readonly kind: "runtime-start"; readonly start?: FailureAttribution | undefined };

/** A refused dispatch also ends in "failed", even though the runtime never accepted the code. */
export function failedExecutionFacts(
  result: Pick<ComputeExecutionResultRecord, "startedAt" | "diagnostics">,
): ComputeRunFailureFacts {
  return result.startedAt !== null || result.diagnostics.length > 0
    ? { kind: "runtime-reported", errorName: result.diagnostics[0]?.errorName }
    : { kind: "not-admitted" };
}

/** The fixed starts of the bridge's own fatal reasons (scient_compute_bridge.py `_fail_fatal`). */
export const COMPUTE_BRIDGE_LOSS_PREFIXES: ReadonlyArray<readonly [string, ComputeLossReason]> = [
  ["The kernel process exited", "kernel-exited"],
  ["Kernel communication failed", "kernel-connection"],
  ["Protocol error:", "protocol-error"],
  ["Missing capabilities:", "missing-capability"],
];

/** Scient's bridge refuses a run whose source changed under it; no native code ran. */
const SOURCE_CONFLICT_ERROR = "Scient:SourceConflict";

const LOSS_ATTRIBUTION: Readonly<Record<ComputeLossReason, FailureAttribution>> = {
  "server-restart": { failureOwner: "scient", failureCategory: "app-restart" },
  "transport-failed": { failureOwner: "scient", failureCategory: "runtime-connection" },
  "admission-timeout": { failureOwner: "scient", failureCategory: "admission-timeout" },
  "persistence-failed": { failureOwner: "scient", failureCategory: "persistence-failed" },
  "protocol-error": { failureOwner: "scient", failureCategory: "protocol-error" },
  "missing-capability": { failureOwner: "scient", failureCategory: "missing-capability" },
  // A crashing extension, exhausted memory or a kernel bug all end the kernel.
  "kernel-exited": { failureOwner: "unknown", failureCategory: "kernel-exited" },
  "kernel-connection": { failureOwner: "unknown", failureCategory: "kernel-connection" },
  exited: { failureOwner: "unknown", failureCategory: "runtime-exited" },
};

/** Whose loss a session's end was; undefined when it ended for another reason. */
export function computeLossAttribution(endReason: string): FailureAttribution | undefined {
  return Object.hasOwn(LOSS_ATTRIBUTION, endReason)
    ? LOSS_ATTRIBUTION[endReason as ComputeLossReason]
    : undefined;
}

export function computeRunAttribution(
  facts: ComputeRunFailureFacts,
  managedRuntime: boolean,
): FailureAttribution {
  switch (facts.kind) {
    case "runtime-reported":
      return facts.errorName === SOURCE_CONFLICT_ERROR
        ? { failureOwner: "input", failureCategory: "source-conflict" }
        : runtimeErrorAttribution(facts.errorName, managedRuntime);
    case "not-admitted":
      return { failureOwner: "scient", failureCategory: "dispatch" };
    case "runtime-start":
      if (facts.start !== undefined) return facts.start;
      return {
        failureOwner: managedRuntime ? "scient" : "environment",
        failureCategory: "runtime-start",
      };
    case "lost":
      return LOSS_ATTRIBUTION[facts.reason];
  }
}

/** Why Scient never started a program: its file changed, or its runtime is not installed. */
export type UnstartedProgram = "source-changed" | "runtime-missing";

/**
 * A one-shot program run. A nonzero exit is the program's own result; an exit of 0 that still
 * failed (batch Stata reports errors that way) or a run that never started stays unknown.
 */
export function programRunAttribution(
  status: "failed" | "lost",
  exitCode: number | null,
  notStarted?: UnstartedProgram,
): FailureAttribution {
  if (status === "lost") return { failureOwner: "unknown", failureCategory: "runtime-exited" };
  // The file changed before it ran, or its runtime is not installed.
  if (notStarted === "source-changed")
    return { failureOwner: "input", failureCategory: "source-changed" };
  if (notStarted === "runtime-missing")
    return { failureOwner: "environment", failureCategory: "runtime-missing" };
  if (exitCode === null) return { failureOwner: "unknown", failureCategory: "not-started" };
  return exitCode === 0
    ? { failureOwner: "unknown", failureCategory: "failed-after-exit" }
    : { failureOwner: "code", failureCategory: "nonzero-exit" };
}

const PDF_EXPORT_OWNERS = {
  "project-required": "input",
  "project-changed": "input",
  "invalid-source-path": "input",
  "invalid-output-path": "input",
  "unsupported-format": "input",
  "source-not-found": "input",
  "source-changed": "input",
  "too-large": "input",
  // Scient's own renderer and publication.
  "renderer-unavailable": "scient",
  "publication-failed": "scient",
  "partial-publication": "scient",
  "output-write-failed": "environment",
  "render-failed": "unknown",
} as const satisfies Partial<Record<FailureCategory, FailureOwner>>;

/** A PDF export's typed error code, when it is one of the closed export codes. */
export function pdfExportAttribution(code: unknown): FailureAttribution | undefined {
  return typeof code === "string" && Object.hasOwn(PDF_EXPORT_OWNERS, code)
    ? {
        failureOwner: PDF_EXPORT_OWNERS[code as keyof typeof PDF_EXPORT_OWNERS],
        failureCategory: code as keyof typeof PDF_EXPORT_OWNERS,
      }
    : undefined;
}

const LATEX_OWNERS: Readonly<Record<ScientLatexBuildFailureClass, FailureOwner>> = {
  compile_error: "code",
  missing_package: "environment",
  missing_engine: "environment",
  no_output: "code",
  timeout: "unknown",
  sources_changed: "code",
  publish: "scient",
  workspace: "scient",
  internal: "scient",
};

export function latexBuildAttribution(
  failureClass: ScientLatexBuildFailureClass | undefined,
): FailureAttribution {
  return failureClass === undefined
    ? { failureOwner: "unknown", failureCategory: "unknown" }
    : { failureOwner: LATEX_OWNERS[failureClass], failureCategory: failureClass };
}

const CAPTURE_OWNERS: Readonly<Record<ComputeCaptureReason, FailureOwner>> = {
  "scan-timeout": "scient",
  "scan-entry-limit": "scient",
  "scan-depth-limit": "scient",
  "scan-unreadable": "environment",
  "watch-unavailable": "scient",
  "watch-overflow": "environment",
  "watch-unverifiable": "environment",
  "observation-unavailable": "scient",
  "output-limit": "scient",
  "image-limit": "scient",
  "unsafe-image": "code",
  "invalid-image": "code",
  "image-changed": "code",
  "missing-resource": "scient",
  "resource-mismatch": "scient",
  "persistence-failed": "scient",
  "artifact-collection-failed": "scient",
};

/** A rejected figure or table: Scient's limits and storage, or a file the code made. */
export function captureRejectionAttribution(
  reason: ComputeCaptureReason | undefined,
): FailureAttribution {
  return reason === undefined
    ? { failureOwner: "unknown", failureCategory: "unknown" }
    : { failureOwner: CAPTURE_OWNERS[reason], failureCategory: reason };
}

const TOOL_CANCELLED = /(^|_)(interrupt|interrupted|cancel|cancelled|canceled|aborted)($|_)/u;
const TOOL_INPUT =
  /(^|_)(invalid|validation|bad_request|not_found|unknown_session|session_not_found|selector|missing_argument|unsupported|conflict|stale|name_taken)($|_)/u;
const TOOL_ENVIRONMENT =
  /(^|_)(permission|denied|forbidden|not_installed|missing_runtime|unauthorized|auth)($|_)/u;
const TOOL_EXTERNAL =
  /(^|_)(network|http|fetch|dns|offline|remote|upstream|unreachable|page)($|_)/u;
const TOOL_SCIENT =
  /(^|_)(exception|internal|defect|persistence|no_host|unavailable|storage)($|_)/u;

/**
 * A Scient tool call's error code. A caller passing a bad selector or session is the caller's
 * input, not a Scient failure; a timeout stays unknown because the page or Scient can cause it.
 */
export function toolFailureAttribution(errorCode: string | undefined): {
  readonly failureOwner: FailureOwner;
} {
  const code = errorCode ?? "unknown";
  const owner: FailureOwner = TOOL_CANCELLED.test(code)
    ? "cancelled"
    : TOOL_INPUT.test(code)
      ? "input"
      : TOOL_ENVIRONMENT.test(code)
        ? "environment"
        : TOOL_EXTERNAL.test(code)
          ? "external"
          : TOOL_SCIENT.test(code)
            ? "scient"
            : "unknown";
  return { failureOwner: owner };
}

/** Why adding a package to a session failed, as the install path classified it. */
export type PackageInstallFailure =
  | "invalid-package-name"
  | "session-not-running"
  | "unsupported-runtime"
  | "runtime-changed"
  | "installer-unavailable"
  | "package-resolution"
  | "package-conflict"
  | "destination-refused"
  | "package-download"
  | "filesystem"
  | "network";

const PACKAGE_INSTALL_OWNERS: Readonly<Record<PackageInstallFailure, FailureOwner>> = {
  "invalid-package-name": "input",
  "session-not-running": "input",
  // Scient adds packages only to Python sessions it launched with a library folder.
  "unsupported-runtime": "scient",
  "runtime-changed": "environment",
  // Scient ships its own installer.
  "installer-unavailable": "scient",
  // A name no index has, or no build for this Python: the request or the platform.
  "package-resolution": "unknown",
  // What the person already installed pins a version the package cannot use.
  "package-conflict": "environment",
  // The project's own files or folders rule out where the package was asked to go.
  "destination-refused": "input",
  "package-download": "unknown",
  filesystem: "environment",
  network: "external",
};

/** Scient-managed Python that changed or cannot list its packages is Scient's, not the person's. */
export function packageInstallAttribution(
  failure: PackageInstallFailure | undefined,
  managedRuntime = false,
): FailureAttribution {
  if (failure === undefined) return { failureOwner: "unknown", failureCategory: "unknown" };
  return {
    failureOwner:
      failure === "runtime-changed" && managedRuntime ? "scient" : PACKAGE_INSTALL_OWNERS[failure],
    failureCategory: failure,
  };
}

/** Why a fresh notebook run or sweep did not finish, apart from a cell's own error. */
export type NotebookRunFailure =
  | "not-a-notebook"
  | "notebook-busy"
  | "setup-failed"
  | "parameters-too-large"
  | "empty-notebook"
  | "cells-incomplete"
  | "output-copy-failed"
  | "notebook-not-saved"
  | "no-results"
  | "project-changed"
  | "publication-failed";

const NOTEBOOK_RUN_OWNERS: Readonly<Record<NotebookRunFailure, FailureOwner>> = {
  "not-a-notebook": "input",
  "notebook-busy": "input",
  // The run's parameters or inputs could not be read from the request.
  "setup-failed": "input",
  "parameters-too-large": "input",
  "empty-notebook": "input",
  // The session ended before every cell settled; its own end says why.
  "cells-incomplete": "unknown",
  "output-copy-failed": "scient",
  // The run finished, but its results could not be written back to the person's notebook file.
  "notebook-not-saved": "unknown",
  // A sweep keeps each setting's published results, and the notebook wrote none.
  "no-results": "code",
  "project-changed": "input",
  "publication-failed": "scient",
};

export function notebookRunAttribution(
  failure: NotebookRunFailure | undefined,
): FailureAttribution {
  return failure === undefined
    ? { failureOwner: "unknown", failureCategory: "unknown" }
    : { failureOwner: NOTEBOOK_RUN_OWNERS[failure], failureCategory: failure };
}

/** A thread's workspace preparation failure, read from its typed causes; never their messages. */
export interface WorkspacePreparationFacts extends FailureAttribution {
  readonly failureStep?: string;
  readonly platformMethod?: string;
  readonly platformReason?: string;
}

const PLATFORM_METHODS: ReadonlySet<string> = new Set([
  "symlink",
  "link",
  "copy",
  "copyFile",
  "makeDirectory",
  "rename",
  "remove",
  "readDirectory",
  "readFile",
  "writeFile",
  "stat",
  "realPath",
  "chmod",
  "access",
]);

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
const tagOf = (value: unknown) => {
  const tag = fieldOf(value, "_tag");
  return typeof tag === "string" ? tag : undefined;
};

const failedSetupScripts = new WeakSet<object>();

/** Marks a launch error whose cause is that the project's own setup script ran and failed. */
export function markSetupScriptFailed<E extends object>(error: E): E {
  failedSetupScripts.add(error);
  return error;
}

export function workspacePreparationAttribution(error: unknown): WorkspacePreparationFacts {
  const operation = tagOf(error) === "ThreadLaunchError" ? fieldOf(error, "operation") : undefined;
  const failureStep = typeof operation === "string" ? operation : undefined;
  const step = failureStep === undefined ? {} : { failureStep };
  // The project's own script failing is its code; not getting it to run could be anyone's.
  if (failureStep === "run-setup-script")
    return {
      failureOwner: failedSetupScripts.has(error as object) ? "code" : "unknown",
      failureCategory: "setup-script",
      ...step,
    };
  let cause: unknown = failureStep === undefined ? error : fieldOf(error, "cause");
  for (let depth = 0; depth < 6 && cause !== undefined && cause !== null; depth += 1) {
    const tag = tagOf(cause);
    // Windows refused a symbolic link, and the junction or hard link Scient tried instead failed.
    if (tag === "ProjectFolderLinkError")
      return {
        failureOwner: "environment",
        failureCategory: "permission",
        ...step,
        platformMethod: "symlink",
        platformReason: "PermissionDenied",
      };
    if (tag === "PlatformError") {
      const reason = fieldOf(cause, "reason");
      const reasonTag = tagOf(reason);
      const method = fieldOf(reason, "method");
      const platformMethod =
        typeof method === "string" ? (PLATFORM_METHODS.has(method) ? method : "other") : undefined;
      const platform = {
        ...step,
        ...(platformMethod === undefined ? {} : { platformMethod }),
        ...(reasonTag === undefined || reasonTag === "BadArgument"
          ? {}
          : { platformReason: reasonTag }),
      };
      if (reasonTag === "PermissionDenied")
        return { failureOwner: "environment", failureCategory: "permission", ...platform };
      return { failureOwner: "unknown", failureCategory: "filesystem", ...platform };
    }
    if (tag === "GitCommandError")
      return { failureOwner: "unknown", failureCategory: "git-failed", ...step };
    if (tag === "ThreadLaunchBaseRefError")
      return { failureOwner: "input", failureCategory: "base-ref", ...step };
    cause = fieldOf(cause, "cause");
  }
  return { failureOwner: "unknown", failureCategory: "unknown", ...step };
}
