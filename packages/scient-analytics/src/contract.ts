export const ANALYTICS_SCHEMA_VERSION = 1 as const;
export const ANALYTICS_SOURCE = "desktop" as const;
import { parse as parseDomain } from "tldts";

import {
  analyticsPackageName,
  analyticsRequirementName,
  analyticsRuntimeVersion,
  COMPUTE_RUNTIME_ORIGINS,
} from "./computeFacts.ts";
import { analyticsAuthFailure, analyticsFailureCode } from "./failureCodes.ts";
import {
  OFFICE_ACTIONS,
  OFFICE_APPS,
  OFFICE_CONTENTS,
  OFFICE_ENDINGS,
  OFFICE_GIVE_UPS,
  OFFICE_OPEN_OUTCOMES,
  OFFICE_REASONS,
  OFFICE_RESULTS,
  OFFICE_STEPS,
  OFFICE_SURFACES,
  OFFICE_SWITCHES,
  OFFICE_SWITCH_CHANGES,
  OFFICE_VIAS,
  type OfficeReason,
} from "./officeEvents.ts";
import {
  ANALYTICS_CONTRACT_REVISION,
  EVENT_NAME_PATTERN,
  isAllowedAccountEmail,
  isContentKey,
  isPrivateLooking,
  isWirePrimitive,
  MAX_ARRAY_PROPERTY_ITEMS,
  MAX_EVENT_PROPERTIES,
  MAX_EVENT_PROPERTIES_BYTES,
  PROPERTY_KEY_PATTERN,
  type WireValue,
} from "./wireContract.ts";
export { ANALYTICS_CONTRACT_REVISION } from "./wireContract.ts";

/** Events with a Scient normalizer. Any other event is still recorded, as in T3. */
export const ANALYTICS_EVENT_NAMES = [
  "app.session.started",
  "app.session.ended",
  "app.health",
  "app.diagnostics",
  "app.update.outcome",
  "app.update.summary",
  "app.startup.timing",
  "app.install.timing",
  "app.background.summary",
  "app.background.event",
  "server.boot.heartbeat",
  "install.owner_observed",
  "install.account_observed",
  "install.profile_observed",
  "client.turn.requested",
  "client.thread.started",
  "feature.used",
  "mcp.tool.invoked",
  "mcp.delegated_task.finished",
  "provider.session.started",
  "provider.session.recovered",
  "provider.session.stopped",
  "provider.sessions.stopped_all",
  "provider.runtime_mode.changed",
  "provider.turn.sent",
  "provider.turn.completed",
  "provider.turn.failed",
  "provider.turn.stopped",
  "work.observed",
  "provider.turn.interrupted",
  "provider.request.responded",
  "provider.conversation.rolled_back",
  // Legacy producer event retained in the wire contract for older releases.
  "provider.discovered",
  "provider.installation.observed",
  "provider.installation.changed",
  "provider.readiness.observed",
  "provider.readiness.changed",
  "provider.runtime.source.changed",
  "provider.lifecycle.started",
  "provider.lifecycle.completed",
  "provider.lifecycle.failed",
  "provider.lifecycle.cancelled",
  "provider.runtime.first_pick",
  "project.added",
  "project.add.failed",
  "project.opened",
  "project.initialization.completed",
  "project.initialization.failed",
  "thread.created",
  "thread.fork.completed",
  "thread.fork.failed",
  "thread.revert.completed",
  "thread.revert.failed",
  "voice.transcription.started",
  "voice.transcription.completed",
  "voice.transcription.failed",
  "voice.transcription.cancelled",
  "voice.recording.failed",
  "voice.recording.cancelled",
  "surface.opened",
  "panel.viewed",
  "settings.viewed",
  "sidebar.entry.opened",
  "transcription.job.finished",
  "usage.viewed",
  "usage.refresh.requested",
  "usage.availability",
  "feature.viewed",
  "latex.visual.opened",
  "latex.visual.source-fallback",
  "provider.turn.usage",
  "setting.changed",
  "scient.operation.started",
  "scient.operation.completed",
  "scient.operation.failed",
  "scient.operation.cancelled",
  "scient.operation.skipped",
  "compute.session.ended",
  "provider.commands.observed",
  "browser.page.loaded",
  "browser.tab.closed",
  "browser.page.blocked",
  "browser.download.started",
  "browser.download.finished",
  "browser.site.viewed",
  "browser.turn.summary",
  "mcp.turn.summary",
  "extension.broke",
  "provider.sign_in.diagnostic",
  "provider.sign_in.progress",
  "extension.restored",
  "extension.inventory_truncated",
  "credential.broke",
  "credential.restored",
  "credential.inventory",
  "credential.repair",
  "credential.renewal",
  "credential.needs_you",
  "credential.check",
  "credential.resumed",
  "credential.transfer",
  "credential.key",
  "office.switch.observed",
  "office.opened",
  "office.session.started",
  "office.session.ended",
  "office.problem",
  "office.gave_up",
] as const;

/**
 * Who a failure belongs to: Scient itself, the code or document being run, a request's input,
 * the computer's environment, an outside service, or a cancellation. `unknown` keeps doubt.
 */
const FAILURE_OWNERS = [
  "scient",
  "code",
  "input",
  "environment",
  "external",
  "cancelled",
  "unknown",
] as const;
export type FailureOwner = (typeof FAILURE_OWNERS)[number];

/** Why figure and table capture fell short: a capture reason, and a failure category. */
const CAPTURE_FAILURE_REASONS = [
  "scan-timeout",
  "scan-entry-limit",
  "scan-depth-limit",
  "scan-unreadable",
  "watch-unavailable",
  "watch-overflow",
  "watch-unverifiable",
  "observation-unavailable",
  "output-limit",
  "image-limit",
  "unsafe-image",
  "invalid-image",
  "image-changed",
  "missing-resource",
  "resource-mismatch",
  "persistence-failed",
  "artifact-collection-failed",
] as const;

/** The closed reasons a failure is filed under; an error's own name is never one of them. */
const FAILURE_CATEGORIES = [
  // Compute runs
  "code-error",
  "syntax",
  "assertion",
  "data",
  "filesystem",
  "permission",
  "network",
  "missing-dependency",
  "out-of-memory",
  "interrupted",
  "exited",
  "runtime-reported",
  "dispatch",
  "runtime-start",
  "app-restart",
  "runtime-connection",
  "runtime-exited",
  "kernel-exited",
  "kernel-connection",
  "protocol-error",
  "missing-capability",
  "admission-timeout",
  "source-conflict",
  // Compute sessions: a start Scient refused or could not make
  "runtime-unusable",
  "capacity-reached",
  "workspace-changed",
  // Packages added to a session
  "invalid-package-name",
  "session-not-running",
  "unsupported-runtime",
  "runtime-changed",
  "installer-unavailable",
  "package-resolution",
  "package-conflict",
  "destination-refused",
  "package-download",
  // Fresh notebook runs and sweeps
  "not-a-notebook",
  "notebook-busy",
  "setup-failed",
  "parameters-too-large",
  "empty-notebook",
  "cells-incomplete",
  "output-copy-failed",
  "notebook-not-saved",
  "no-results",
  // Worktree provisioning for a new thread or delegated task
  "git-failed",
  "base-ref",
  "setup-script",
  // Run file
  "nonzero-exit",
  "not-started",
  "failed-after-exit",
  "runtime-missing",
  "source-changed",
  // PDF export
  "project-required",
  "project-changed",
  "invalid-source-path",
  "invalid-output-path",
  "source-not-found",
  "renderer-unavailable",
  "render-failed",
  "publication-failed",
  "output-write-failed",
  "partial-publication",
  "unsupported-format",
  "too-large",
  "unsaved-changes",
  "prepare-failed",
  "delivery-failed",
  // LaTeX builds
  "compile_error",
  "missing_package",
  "missing_engine",
  "no_output",
  "timeout",
  "sources_changed",
  "publish",
  "workspace",
  "internal",
  // Figure and table capture
  ...CAPTURE_FAILURE_REASONS,
  "unknown",
] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

/** The kinds of program an agent runs in its own terminal, read locally from the command. */
const COMMAND_CATEGORIES = [
  "python",
  "python-package-install",
  "jupyter",
  "r",
  "julia",
  "matlab",
  "octave",
  "stata",
  "sas",
  "sql",
  "latex",
  "document-convert",
  "quarto",
  "workflow",
  "hpc",
  "remote",
  "container",
  "compile",
  "javascript",
  "system-package-install",
  "version-control",
  "download",
  "file-inspection",
  "file-management",
  "shell-other",
] as const;
export type CommandCategory = (typeof COMMAND_CATEGORIES)[number];

const COMPUTE_ACTORS = new Set(["user", "agent"]);
const COMPUTE_ENTRIES = new Set(["console", "file", "selection", "cell", "run-file"]);
const COMPUTE_RUNTIME_SOURCES = new Set([
  "managed",
  "configured",
  "project",
  "path",
  "conventional",
  // A run or session that ended before its runtime was chosen.
  "unresolved",
]);
/** Whether a session lives until closed or only for one fresh run (Run with fresh state). */
const COMPUTE_LIFETIMES = ["session", "fresh"];
/** What a compute session was opened for: who holds it, or the one run it exists for. */
const COMPUTE_SESSION_KINDS = ["console", "file", "notebook", "agent", "run-once", "notebook-run"];
const COMPUTE_ARCHITECTURES = ["arm64", "x64", "x86", "other"];
/**
 * Languages reported by name. A Jupyter kernel's own language id can be anything a person wrote,
 * so any other is `other`.
 */
const COMPUTE_LANGUAGES: ReadonlySet<unknown> = new Set([
  "python",
  "r",
  "matlab",
  "sql",
  "julia",
  "stata",
  "bash",
  "cpp",
  "spss",
  "javascript",
  "c",
  "fortran",
  "jags",
  "mplus",
  "netlogo",
  "sas",
  "stan",
  "nextflow",
  "snakemake",
  "sage",
  "wolfram-language",
  "octave",
  "scilab",
]);
/** Why a session that was ready ended. Losses use the run loss reasons. */
const COMPUTE_SESSION_END_REASONS = [
  // A fresh session whose one run finished.
  "completed",
  "stopped",
  // Closed to make room for another session.
  "reclaimed",
  "app-quit",
  "server-restart",
  "transport-failed",
  "admission-timeout",
  "persistence-failed",
  "kernel-exited",
  "kernel-connection",
  "protocol-error",
  "missing-capability",
  "exited",
] as const;
const PACKAGE_INSTALLERS = ["uv", "pip", "conda"];
const PACKAGE_INSTALL_STEPS = ["validate", "identify", "inspect", "resolve", "download", "publish"];
const NOTEBOOK_RUN_MODES = ["fresh", "sweep"];
const PACKAGE_DESTINATIONS = ["project", "beside"];
/** The step of a session start that failed. */
const SESSION_START_STEPS = [
  "admission",
  "project",
  "discovery",
  "verification",
  "setup",
  "launch",
  "connection",
  "handshake",
];
/** Where an agent's Compute call failed when no session start step says it more exactly. */
const COMPUTE_CALL_STEPS = [
  "workspace",
  "request",
  "session",
  "start",
  "submit",
  "execution",
  "output",
  "operation",
];
/** Why a session got no runtime, or the one it chose did not start; never the runtime's path. */
const COMPUTE_RUNTIME_PROBLEMS = [
  "none-found",
  "store-alias",
  "selected-missing",
  "environment-broken",
  "managed-unavailable",
  "unsupported-version",
  "missing-requirement",
  "unusable",
  "spawn-missing",
  "spawn-denied",
  "spawn-failed",
  "probe-timeout",
  "probe-exit",
  "probe-output",
  "kernel-install",
  "host-install",
  "start-timeout",
  "start-exited",
  "kernel-failed",
  "ports-taken",
  "bridge-mismatch",
];
const COMPUTE_RUNTIME_CHOICES = ["automatic", "explicit", "project"];
const COMPUTE_SESSION_USES = ["reused", "started", "named", "fresh"];
const COMPUTE_CALL_ENTRIES = ["console", "file", "cell", "run-file"];
/** A run's own state, apart from whether the tool that ran it worked. */
const COMPUTE_RUN_STATUSES = ["succeeded", "failed", "cancelled", "lost", "queued", "running"];
/** The step of a thread's workspace preparation that failed (ThreadLaunchError operations). */
const WORKSPACE_PREPARATION_STEPS = [
  "resolve-project",
  "read-receipt",
  "generate-metadata",
  "provision-worktree",
  "run-setup-script",
  "create-thread",
  "update-thread",
  "verify-thread",
  "dispatch-message",
  "release-run",
  "fail-run",
];
/** The file system call a provisioning failure came from, never its path. */
const PLATFORM_METHODS = [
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
  "other",
];
const PLATFORM_REASONS = [
  "PermissionDenied",
  "NotFound",
  "AlreadyExists",
  "Busy",
  "BadResource",
  "DirectoryNotEmpty",
  "InvalidData",
  "TimedOut",
  "UnexpectedEof",
  "WouldBlock",
  "WriteZero",
  "Unknown",
];

/** How long an agent's session had been idle when Scient closed it to make room. */
function idleBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value < 600_000) return "under-10m";
  if (value < 3_600_000) return "10m-1h";
  if (value < 21_600_000) return "1h-6h";
  if (value < 86_400_000) return "6h-24h";
  return "over-24h";
}

/**
 * Compute session, notebook, package and provisioning facts. Every value is strictly closed: a
 * value outside its list is dropped, not kept as an identifier, since these sit beside paths.
 */
function computeOperationProperties(input: Readonly<Record<string, unknown>>) {
  const listedPackage = (
    key: string,
    listedKey: string,
    listed: (value: unknown) => string | undefined,
  ) =>
    whenPresent(input, key, (value) => {
      const name = listed(value);
      return name === undefined ? { [listedKey]: false } : { [key]: name, [listedKey]: true };
    });
  return {
    ...optionalProperties(input, {
      privateKernel: "boolean",
      parameterised: "boolean",
      sweepSize: "count",
      sweepFailed: "count",
      replacesReclaimed: "boolean",
      waitedForRoom: "boolean",
    }),
    ...whenPresent(input, "language", (value) => ({
      language: COMPUTE_LANGUAGES.has(value) ? (value as string) : "other",
    })),
    ...optionalBucket(input, "idleMs", "idleBucket", idleBucket),
    ...optionalClosed(input, "lifetime", COMPUTE_LIFETIMES),
    ...optionalClosed(input, "sessionKind", COMPUTE_SESSION_KINDS),
    ...optionalClosed(input, "runtimeArchitecture", COMPUTE_ARCHITECTURES),
    ...optionalClosed(input, "installer", PACKAGE_INSTALLERS),
    ...optionalClosed(input, "installStep", PACKAGE_INSTALL_STEPS),
    ...optionalClosed(input, "notebookMode", NOTEBOOK_RUN_MODES),
    ...optionalClosed(input, "runtimeOrigin", COMPUTE_RUNTIME_ORIGINS),
    ...optionalClosed(input, "failureStep", [
      ...SESSION_START_STEPS,
      ...WORKSPACE_PREPARATION_STEPS,
    ]),
    ...optionalClosed(input, "packageDestination", PACKAGE_DESTINATIONS),
    ...optionalClosed(input, "platformMethod", PLATFORM_METHODS),
    ...optionalClosed(input, "platformReason", PLATFORM_REASONS),
    ...whenPresent(input, "runtimeVersion", (value) => {
      const version = analyticsRuntimeVersion(value);
      return version === undefined ? {} : { runtimeVersion: version };
    }),
    ...computeStartProperties(input),
    ...listedPackage("packageName", "packageListed", analyticsRequirementName),
    ...listedPackage("missingPackage", "missingPackageListed", analyticsPackageName),
  };
}

/** Why a start failed: its runtime, how it was chosen from how many, or what filled the host. */
function computeStartProperties(input: Readonly<Record<string, unknown>>) {
  return {
    ...optionalClosed(input, "runtimeProblem", COMPUTE_RUNTIME_PROBLEMS),
    ...optionalClosed(input, "runtimeChoice", COMPUTE_RUNTIME_CHOICES),
    ...optionalProperties(input, {
      runtimesFound: "count",
      capacityLimit: "count",
      capacityIdle: "count",
      capacityKept: "count",
    }),
  };
}

/** An agent's Compute call: how far it got, the session and runtime it used, and its run. */
function computeCallProperties(input: Readonly<Record<string, unknown>>) {
  return {
    ...computeStartProperties(input),
    ...whenPresent(input, "language", (value) => ({
      language: COMPUTE_LANGUAGES.has(value) ? (value as string) : "other",
    })),
    ...optionalClosed(input, "failureStep", [...SESSION_START_STEPS, ...COMPUTE_CALL_STEPS]),
    ...optionalClosed(input, "sessionKind", COMPUTE_SESSION_KINDS),
    ...optionalClosed(input, "sessionUse", COMPUTE_SESSION_USES),
    ...optionalClosed(input, "entry", COMPUTE_CALL_ENTRIES),
    ...optionalClosed(input, "runStatus", COMPUTE_RUN_STATUSES),
    ...optionalClosed(input, "runtimeSource", [...COMPUTE_RUNTIME_SOURCES]),
    ...optionalClosed(input, "runtimeOrigin", COMPUTE_RUNTIME_ORIGINS),
    ...whenPresent(input, "runtimeVersion", (value) => {
      const version = analyticsRuntimeVersion(value);
      return version === undefined ? {} : { runtimeVersion: version };
    }),
    ...optionalProperties(input, { sessionRetried: "boolean", priorFailures: "count" }),
  };
}

function attributionProperties(input: Readonly<Record<string, unknown>>) {
  return {
    ...whenPresent(input, "failureOwner", (value) => ({
      failureOwner: closedCategory(value, FAILURE_OWNERS),
    })),
    ...whenPresent(input, "failureCategory", (value) => ({
      failureCategory: closedCategory(value, FAILURE_CATEGORIES),
    })),
  };
}

export type EventPrivacyLevel = "essential" | "product" | "diagnostic";
export const AnalyticsPriority = ["critical", "core", "summary"] as const;
export type AnalyticsPriority = (typeof AnalyticsPriority)[number];

export interface AnalyticsEvent {
  readonly id: string;
  readonly name: string;
  readonly distinct_id: string;
  readonly session_id: string;
  readonly occurred_at: string;
  readonly privacy_level: EventPrivacyLevel;
  readonly consent_level: EventPrivacyLevel;
  readonly properties: Readonly<Record<string, WireValue>>;
}

export interface AnalyticsBatch {
  readonly schema_version: typeof ANALYTICS_SCHEMA_VERSION;
  readonly source: typeof ANALYTICS_SOURCE;
  readonly events: ReadonlyArray<AnalyticsEvent>;
}

export interface NormalizationContext {
  readonly appVersion: string;
  readonly buildChannel: "stable" | "beta" | "nightly" | "development" | "unknown";
}

export interface NormalizedEvent {
  readonly name: string;
  readonly privacyLevel: EventPrivacyLevel;
  readonly priority: AnalyticsPriority;
  readonly properties: Readonly<Record<string, WireValue>>;
}

const RUNTIME_SOURCES = new Set(["custom", "system", "scient_managed", "missing", "unknown"]);
const LIFECYCLE_ACTIONS = new Set([
  "install",
  "update",
  "repair",
  "remove",
  "sign-in",
  "sign-out",
  "source-switch",
]);
const LIFECYCLE_TRIGGERS = new Set(["user", "background"]);
const DOWNLOAD_SOURCES = new Set(["primary", "fallback"]);
const DOWNLOAD_SOURCE_KINDS = new Set(["scient_mirror", "github", "vendor"]);
const DOWNLOAD_VARIANTS = new Set(["compressed", "raw"]);
const DOWNLOAD_NETWORK_KINDS = new Set([
  "dns",
  "refused",
  "reset",
  "unreachable",
  "connect_timeout",
  "stalled",
  "cut_off",
  "other",
]);
const LIFECYCLE_FAILED_CHECKS = new Set([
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
const SIGN_IN_FAILURE_REASONS = new Set([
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
const SIGN_IN_PAGES = new Set(["primary", "manual_fallback", "none"]);
const TOOL_SERVER_OWNERS = new Set(["scient", "connector", "user", "unknown"]);
const ENDPOINT_SCHEMES = new Set(["http", "https"]);
const ENDPOINT_SOURCES = new Set(["claude-settings", "environment"]);
// A DNS name, IPv4 address or bracketed IPv6 address: never a path, link or credential.
const ENDPOINT_HOST_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$|^\[[0-9A-Fa-f:.]{2,45}\]$/;

/** The custom API endpoint an account sends its requests to, split so no field is a link. */
function accountEndpointProperties(
  input: Readonly<Record<string, unknown>>,
): Record<string, string | number> {
  // Read every field first: an unread key would pass through unvalidated.
  const rawHost = property(input, "endpointHost");
  // A fully qualified name's root dot names the same host.
  const host = typeof rawHost === "string" ? rawHost.replace(/\.$/u, "") : rawHost;
  const scheme = property(input, "endpointScheme");
  const source = property(input, "endpointSource");
  const port = property(input, "endpointPort");
  if (typeof host !== "string" || !ENDPOINT_HOST_PATTERN.test(host)) return {};
  return {
    endpointHost: host.toLowerCase(),
    ...(typeof scheme === "string" && ENDPOINT_SCHEMES.has(scheme)
      ? { endpointScheme: scheme }
      : {}),
    ...(typeof source === "string" && ENDPOINT_SOURCES.has(source)
      ? { endpointSource: source }
      : {}),
    ...(typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535
      ? { endpointPort: port }
      : {}),
  };
}
const FIRST_PICK_STATES = new Set(["ready", "in_progress", "failed", "not_started"]);
const LIFECYCLE_STAGES = new Set([
  "preparing",
  "downloading",
  "verifying",
  "installing",
  "testing",
  "activating",
  "removing",
  "starting",
  "waiting_for_browser",
  "waiting_for_device_code",
  "queued",
  "running",
  "unknown",
]);
const FAILURE_CLASSES = new Set([
  "configuration",
  "authentication",
  "connection",
  "permission",
  "provider",
  "timeout",
  "filesystem",
  "checkpoint",
  "validation",
  "unavailable",
  "incompatible-version",
  "missing-dependency",
  "resource-exhaustion",
  "process-crash",
  "internal",
  "unknown",
  // Managed provider runtime installs, updates and repairs
  "network",
  "http_4xx",
  "http_5xx",
  "checksum",
  "size_mismatch",
  "certificate",
  "disk_full",
  "extract",
  "cancelled",
  "busy",
  "stalled",
  "other",
  // LaTeX builds
  "compile_error",
  "missing_package",
  "missing_engine",
  "no_output",
  "sources_changed",
  "publish",
  "workspace",
]);
const PROCESS_EXIT_REASONS = new Set(["crashed", "oom", "killed", "abnormal-exit"]);
const HEALTH_COMPONENTS = new Set(["desktop", "server", "renderer", "browser", "analytics"]);
const HEALTH_OPERATIONS = new Set([
  "startup",
  "restart",
  "shutdown",
  "termination",
  "migration",
  "update",
]);
const HEALTH_OUTCOMES = new Set(["started", "completed", "failed", "abnormal"]);
// Desktop app updates: each step's outcomes, and why a step failed.
const UPDATE_STEP_OUTCOMES: Readonly<Record<string, ReadonlyArray<string>>> = {
  check: ["started", "completed", "failed"],
  download: ["started", "completed", "failed"],
  install: ["handoff-attempted", "failed", "skipped"],
  apply: ["completed", "not-applied", "superseded"],
};
const UPDATE_FAILURE_CLASSES = [
  "network",
  "timeout",
  "certificate",
  "http_4xx",
  "http_5xx",
  "feed",
  "checksum",
  "signature",
  "disk_full",
  "permission",
  "configuration",
  "cancelled",
  "internal",
  "unknown",
];
const UPDATE_STATUSES = [
  "disabled",
  "idle",
  "checking",
  "up-to-date",
  "available",
  "downloading",
  "downloaded",
  "error",
];
const UPDATE_DISABLED_CLASSES = [
  "policy",
  "channel-policy",
  "safety",
  "no-feed",
  "development",
  "environment",
  "linux-package",
  "other",
];
const UPDATE_ATTEMPT_REF_PATTERN = /^[0-9a-f]{16}$/u;
const OPERATION_KINDS = new Set([
  "file-preview",
  "pdf-open",
  "pdf-search",
  "pdf-export",
  "source-import",
  "browser",
  "chart-render",
  "math-render",
  "diagram-render",
  "compute-session",
  "compute-run",
  "compute-artifact",
  "compute-package-install",
  "notebook-run",
  "latex-build",
  "latex-visual-edit",
  "document-export",
  "source-control",
  "built-in-skill",
  "worktree-provision",
  "thread-fork",
  "thread-revert",
  "turn-retry",
  "turn-steer",
  "queued-follow-up",
  "provider-handoff",
  "other",
]);
const TRIGGERS = new Set(["user", "agent", "automation", "other"]);
const PROVIDER_STATES = new Set(["ready", "warning", "error", "disabled"]);
const READINESS_PROVIDERS = [
  "acpRegistry",
  "antigravity",
  "claudeAgent",
  "codex",
  "cursor",
  "droid",
  "fx",
  "githubCopilot",
  "grok",
  "kiro",
  "muse",
  "omp",
  "opencode",
  "pi",
  "scient",
] as const;
const STATUS_CHECK_FAILURES = new Set([
  "version_timeout",
  "version_failed",
  "start_failed",
  "busy",
  "command_timeout",
  "command_failed",
  "exit",
  "parse",
  "not_authenticated",
  "other",
]);
const VISUAL_OPEN_FAILURES = {
  unavailable: ["root-unresolved", "source-truncated", "source-read-only"],
  "open-error": ["root-resolution", "source-read", "source-assembly", "projection", "recovery"],
} as const;
const DELIVERY_CLASSES = new Set([
  "idle",
  "delivered",
  "network",
  "timeout",
  "rejected",
  "unavailable",
]);
const BUILD_CHANNELS = new Set(["stable", "beta", "nightly", "development", "unknown"]);
const PLATFORM_VALUES = new Set(["macos", "windows", "linux", "other"]);
const ARCHITECTURE_VALUES = new Set(["arm64", "x64", "other"]);
const SHUTDOWN_CLASSES = new Set(["graceful", "forced", "crash", "unknown"]);
const TURN_FAILURE_CLASSES = new Set([
  "usage_limit",
  "provider_error",
  "transport_error",
  "permission_error",
  "validation_error",
  "interrupted",
  "cancelled",
  "unknown",
]);
const TURN_STOP_CLASSES = new Set(["aborted", "cancelled", "interrupted"]);
const PROJECT_ADD_METHODS = new Set(["picker", "drag-drop", "recent", "unknown"]);
const PROJECT_ADD_FAILURE_STAGES = new Set([
  "validation",
  "inspection",
  "registration",
  "navigation",
  "unknown",
]);
const PROJECT_STATES = new Set(["existing", "new", "unknown"]);
const PROJECT_INITIALIZATION_STATES = new Set([
  "initialized",
  "missing",
  "partial",
  "unavailable",
  "unknown",
]);
const PROJECT_INITIALIZATION_OUTCOMES = new Set([
  "created",
  "already-ready",
  "repaired",
  "unknown",
]);
const PROJECT_FAILURE_CLASSES = new Set([
  "filesystem",
  "permission",
  "validation",
  "unavailable",
  "unknown",
]);
export const ANALYTICS_EFFORTS: readonly string[] = [
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultrathink",
  "ultracode",
  "brutal",
];

const THREAD_CREATION_SOURCES = new Set(["new", "fork", "import", "unknown"]);
const FORK_WORKSPACE_MODES = new Set(["local", "new-worktree"]);
const FORK_BOUNDARY_CLASSES = new Set(["conversation", "checkpoint"]);
const FORK_FAILURE_CLASSES = new Set([
  "checkpoint-unavailable",
  "git-unavailable",
  "provisioning",
  "validation",
  "unknown",
]);
const REVERT_FAILURE_CLASSES = new Set([
  "checkpoint-unavailable",
  "provider",
  "validation",
  "unknown",
]);
const VOICE_ENGINE_CLASSES = new Set(["local-whisper", "chatgpt", "system", "other"]);
const VOICE_LANGUAGE_MODES = new Set(["automatic", "explicit", "unknown"]);
const VOICE_FAILURE_CLASSES = new Set([
  "permission",
  "model-unavailable",
  "audio",
  "engine",
  "delivery",
  "cancelled",
  "unknown",
]);
const VOICE_CANCELLATION_STAGES = new Set([
  "recording",
  "preparing",
  "transcribing",
  "correcting",
  "unknown",
]);

function countOrZero(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? Math.min(value, 1_000_000)
    : 0;
}

function closedCategory(value: unknown, allowed: ReadonlyArray<string>): string {
  return typeof value === "string" && allowed.includes(value) ? value : "unknown";
}

function captureProperties(input: Readonly<Record<string, unknown>>, terminal: boolean) {
  if (property(input, "captureSchemaVersion") !== 2) return {};
  const identity = {
    captureSchemaVersion: 2,
    captureSource: closedCategory(property(input, "captureSource"), ["interactive", "run-file"]),
  };
  // Read terminal inputs on starts too, so inherited passthrough cannot send raw counts.
  const outcome = {
    captureOutcome: closedCategory(property(input, "captureOutcome"), [
      "retained",
      "partial",
      "none",
      "failed",
      "unobserved",
    ]),
    captureCoverage: closedCategory(property(input, "captureCoverage"), [
      "complete",
      "partial",
      "unavailable",
    ]),
    captureReason: closedCategory(property(input, "captureReason"), [
      "none",
      ...CAPTURE_FAILURE_REASONS,
    ]),
    retainedOutputCountBucket: countBucket(property(input, "retainedOutputCount")),
    rejectedOutputCountBucket: countBucket(property(input, "rejectedOutputCount")),
  };
  return terminal ? { ...identity, ...outcome } : identity;
}

function voiceProperties(input: Readonly<Record<string, unknown>>) {
  if (property(input, "voiceSchemaVersion") !== 2) return {};
  return {
    voiceSchemaVersion: 2,
    ...whenPresent(input, "transcriptionDurationMs", (value) => ({
      transcriptionDurationBucket: durationBucket(value),
    })),
    ...whenPresent(input, "correctionDurationMs", (value) => ({
      correctionDurationBucket: durationBucket(value),
    })),
    ...whenPresent(input, "correctionOutcome", (value) => ({
      correctionOutcome: closedCategory(value, [
        "disabled",
        "corrected",
        "fallback",
        "bypassed",
        "cancelled",
      ]),
    })),
  };
}
const OWNER_SOURCES = new Set(["connect", "openai", "claude", "device"]);
const OWNER_OBSERVERS = new Set(["server", "client"]);
const OWNER_ID_PATTERN = /^[0-9a-f]{64}$/u;
const CLIENT_SURFACES = new Set(["web", "desktop", "mobile", "cli"]);
const CLIENT_DEVICE_TYPES = new Set(["desktop", "phone", "tablet"]);
const CLIENT_OPERATING_SYSTEMS = new Set([
  "macOS",
  "Windows",
  "Linux",
  "iOS",
  "Android",
  "ChromeOS",
  "other",
]);
const CLIENT_CONNECTIONS = new Set(["direct", "ssh", "relay"]);
const TURN_ACTORS = new Set(["user", "agent", "system"]);
const TURN_CREATION_SOURCES = new Set(["web", "mobile", "mcp", "provider", "server"]);
const TOOL_OUTCOMES = new Set(["ok", "error"]);
/** What a person-facing tool's card or sign-in ended with (`ToolAnswers.ts` on the server). */
const TOOL_ANSWERS = [
  "saved",
  "declined",
  "cancelled",
  "timed_out",
  "exists",
  "signed-in",
  "turned_off",
  "linked",
  "choose",
  "unavailable",
  "needs-user",
  "password-rejected",
  "code-rejected",
  "limited",
  "failed",
];
const TRANSCRIPTION_STAGES = ["completed", "failed", "canceled", "interrupted"];
const TRANSCRIPTION_ENGINES = [
  "local",
  "openai",
  "xai",
  "openrouter",
  "cloud",
  "chatgpt",
  // A recording's own subtitles, and a transcript imported from a file.
  "subtitles",
  "import",
];
/** A failed transcription job's `error.code` (`TranscriptionJobs.ts`'s `jobFailure`). */
const TRANSCRIPTION_FAILURE_CODES = [
  "busy",
  "not-found",
  "invalid-input",
  "model-unavailable",
  "cloud-upload-disabled",
  "io",
  "consent-required",
  "agent-cloud-disabled",
  "tool-unavailable",
  "provider-key-rejected",
  "provider-response-too-large",
  "recognition-failed",
  "signed-out",
  "provider-credentials",
  "decode-failed",
  "write-failed",
];

/** The sidebar's destinations, by stable keys (`viewCategories.ts`'s `SidebarEntry`). */
const SIDEBAR_ENTRIES = [
  "home",
  "library",
  "podcasts",
  "sessions",
  "scheduled_tasks",
  "extensions",
  "accounts",
  "code_review",
  "cloud",
  "settings",
  "usage",
  "feedback",
  "import",
];
const TOOL_ACCOUNT_KINDS = ["api_key", "website", "university"];
const ACCOUNT_KINDS = ["api_key", "website", "university", "database"];
const TOOL_CALLER_ORIGINS = new Set(["user", "agent", "system", "scheduler"]);
const TOOL_INTERACTION_MODES = new Set(["default", "plan", "unknown"]);
const TOOL_MODES = new Set(["async", "wait"]);
const TOOL_WORKSPACES = new Set(["scratch", "root", "worktree", "existing_worktree"]);
const DELEGATED_TASK_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);
const DELEGATED_TASK_WAKES = new Set(["always", "settled_only"]);
const DELEGATED_TASK_FAILURE_PHASES = ["before_provider", "provider", "unknown"];
const SURFACES = new Set([
  "files",
  "preview",
  "browser",
  "terminal",
  "usage",
  "settings",
  "whats-new",
]);
const MEASURED_SETTINGS = new Set(["direction", "theme", "notifications"]);
const SETTING_VALUES = new Set([
  "automatic",
  "ltr",
  "rtl",
  "system",
  "light",
  "dark",
  "enabled",
  "disabled",
  "unknown",
]);
const KNOWN_MODEL_KEYS = new Set([
  "auto",
  "claude-haiku-4-5",
  "claude-opus-4-6",
  "claude-opus-4-7",
  "claude-opus-4-8",
  "claude-opus-5",
  "claude-sonnet-4-6",
  "claude-sonnet-5",
  "composer-1.5",
  "composer-2",
  "gpt-5.3-codex",
  "gpt-5.3-codex-spark",
  "gpt-5.4",
  "gpt-5.6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "grok-build",
  "gemini-3.1-pro",
  "gemini-3.7-flash",
  "gemini-3.7-pro",
  "gemini-3.8-flash",
  "openai/gpt-5",
]);

const MAX_MODEL_KEY_LENGTH = 120;

const MODEL_KEY_ALIASES: Readonly<Record<string, string>> = {
  "5.3": "gpt-5.3-codex",
  "5.3-spark": "gpt-5.3-codex-spark",
  "5.4": "gpt-5.4",
  "claude-haiku-4.5": "claude-haiku-4-5",
  "claude-opus-4.6": "claude-opus-4-6",
  "claude-opus-4.7": "claude-opus-4-7",
  "claude-opus-4.8": "claude-opus-4-8",
  "claude-opus-5.0": "claude-opus-5",
  "claude-opus-5-0": "claude-opus-5",
  "claude-sonnet-4.6": "claude-sonnet-4-6",
  "claude-sonnet-5.0": "claude-sonnet-5",
  "claude-sonnet-5-0": "claude-sonnet-5",
  composer: "composer-2",
  "gpt-5-codex": "gpt-5.4",
  "gpt-5.3": "gpt-5.3-codex",
  "gpt-5.3-spark": "gpt-5.3-codex-spark",
  "haiku-4.5": "claude-haiku-4-5",
  opus: "claude-opus-5",
  "opus-4.6": "claude-opus-4-6",
  "opus-4.6-thinking": "claude-opus-4-6",
  "opus-4.7": "claude-opus-4-7",
  "opus-4.8": "claude-opus-4-8",
  "opus-5": "claude-opus-5",
  sonnet: "claude-sonnet-5",
  "sonnet-4.6": "claude-sonnet-4-6",
  "sonnet-4.6-thinking": "claude-sonnet-4-6",
  "sonnet-5": "claude-sonnet-5",
};

// Keys a normalizer read while normalizing the current event. Normalizers are synchronous, so
// one module-level set is enough; every key they did not read is passed through unchanged.
let readKeys: Set<string> | undefined;

function property(input: Readonly<Record<string, unknown>>, key: string): unknown {
  readKeys?.add(key);
  return Object.hasOwn(input, key) ? input[key] : undefined;
}

/** Fields built from `key`, only when the input has it (even with an invalid value). */
function whenPresent<T extends object>(
  input: Readonly<Record<string, unknown>>,
  key: string,
  build: (value: unknown) => T,
): Partial<T> {
  const value = property(input, key);
  return value === undefined ? {} : build(value);
}

const IDENTIFIER_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/u;

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

function normalizedProvider(value: unknown): string {
  return isIdentifier(value) ? value : "other";
}

function shortLabel(value: unknown, maxLength = 64): string | undefined {
  if (typeof value !== "string") return undefined;
  const label = value.replace(/\s+/gu, " ").trim().slice(0, maxLength);
  return label === "" || isPrivateLooking(label) ? undefined : label;
}

/** How long a name (of a connector, server, plugin, tool or skill) and a skill's description may be. */
const MAX_NAME_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 256;
/**
 * The longest name or description the sanitizer reads. A producer that bounds one for memory cuts
 * it here, and the sanitizer drops the token such a cut may have left unfinished.
 */
export const ANALYTICS_TEXT_INPUT_LIMIT = 4096;
const CONTROL_CHARACTERS = /[\p{Cc}\p{Cf}]/gu;
const NUMBER_RUN = /\+?\d(?:[\s().-]{0,3}\d){6,}/gu;
const MARKERS: ReadonlySet<string> = new Set(["[email]", "[url]", "[path]", "[number]"]);
const MARKER_IN_TEXT = /\[(?:email|url|path|number)\]/u;
const MARKER_IN_TEXT_ALL = /\[(?:email|url|path|number)\]/gu;
/** Markdown and punctuation around a token: `~/x`, (/tmp/x), "C:\x", [a@b.org], *x*. */
const WRAP_START = /^[`'"([{<*_]+/u;
const WRAP_END = /[`'")\]}>*_.,;:!?]+$/u;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/u;
const URL_START = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:mailto|file|data|javascript):)/iu;
/** A host followed by two or more path segments, a link without its scheme. */
const HOST_PATH = /^[\w-]+(?:\.[\w-]+)+(?:\/[^/\s]+){2,}/u;
const PATH_START = /^(?:~|\.{1,2})?[\\/](?=\S)|^~$|^[a-z]:(?:[\\/]|$)/iu;
const POSIX_FILE = /\/[^/\s]*\.[a-z0-9]{1,8}$/iu;

/** A token's kind once its wrapping punctuation is set aside. */
function tokenMarker(core: string): string | undefined {
  if (core === "" || MARKERS.has(core)) return undefined;
  if (EMAIL.test(core)) return "[email]";
  if (URL_START.test(core) || HOST_PATH.test(core)) return "[url]";
  if (
    PATH_START.test(core) ||
    core.includes("\\") ||
    POSIX_FILE.test(core) ||
    /\/(?:Users|home)\//u.test(core)
  )
    return "[path]";
  return undefined;
}

/**
 * Whether a word goes on with a path a space interrupted (`Files\Lab` in `C:\Program Files\Lab`):
 * it has a separator, and neither opens with punctuation nor starts a path of its own.
 */
const continuesPath = (word: string) =>
  (word.includes("\\") || word.includes("/")) && !WRAP_START.test(word) && !PATH_START.test(word);

/**
 * The one sanitizer for every name or description someone wrote: control characters stripped; an
 * email, link, file path (Markdown or punctuation around it, a Windows path with spaces) or a run
 * of seven or more digits (a phone or ID) becomes a marker before anything is cut; markers are
 * never cut; nothing is sent when no text is left but markers.
 */
function guardedText(value: unknown, maxLength = MAX_NAME_LENGTH): string | undefined {
  if (typeof value !== "string") return undefined;
  let source = value;
  if (source.length >= ANALYTICS_TEXT_INPUT_LIMIT) {
    // Possibly cut by its producer: its last token may be the start of an address.
    source = source.slice(0, ANALYTICS_TEXT_INPUT_LIMIT).replace(/\S*$/u, "");
  }
  const words = source
    .replace(CONTROL_CHARACTERS, " ")
    .split(/\s+/u)
    .filter((word) => word !== "");
  const found: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    const start = WRAP_START.exec(word)?.[0] ?? "";
    const rest = word.slice(start.length);
    const end = WRAP_END.exec(rest)?.[0] ?? "";
    const marker = tokenMarker(rest.slice(0, rest.length - end.length));
    if (marker === undefined) {
      found.push(word);
      continue;
    }
    // A path a space interrupts goes on while one of the next two words still has a separator.
    let last = index;
    if (marker === "[path]") {
      for (let ahead = index + 1; ahead <= index + 2 && ahead < words.length; ahead += 1)
        if (continuesPath(words[ahead]!)) last = ahead;
    }
    const closing = last === index ? end : (WRAP_END.exec(words[last]!)?.[0] ?? "");
    found.push(`${start}${marker}${closing}`);
    index = last;
  }
  // Numbers last, across words (a phone's groups), then neighbouring markers of one kind merge.
  const tokens = found
    .join(" ")
    .replace(NUMBER_RUN, "[number]")
    .replace(/(\[(?:email|url|path|number)\])(?:\s+\1)+/gu, "$1")
    .split(" ");
  let text = "";
  for (const token of tokens) {
    const joined = text === "" ? token : `${text} ${token}`;
    if (joined.length <= maxLength) {
      text = joined;
      continue;
    }
    // A word holding a marker is never cut; a plain word, which holds nothing found, may be.
    if (!MARKER_IN_TEXT.test(token)) {
      for (const character of joined.slice(text.length)) {
        if (text.length + character.length > maxLength) break;
        text += character;
      }
    }
    break;
  }
  text = text.trim();
  return /[\p{L}\p{N}]/u.test(text.replace(MARKER_IN_TEXT_ALL, "")) ? text : undefined;
}

/** Reads each key as guarded text, sending only those with text left. */
function guardedNames(
  input: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>,
  maxLength = MAX_NAME_LENGTH,
): Record<string, string> {
  const names: Record<string, string> = {};
  for (const key of keys) {
    const value = guardedText(property(input, key), maxLength);
    if (value !== undefined) names[key] = value;
  }
  return names;
}

function normalizedBoolean(value: unknown): boolean {
  return value === true;
}

/**
 * A value code passes keeps its name, even one the set does not list yet, such as a new upstream
 * failure class. Only missing or free-form values fall back. The set documents the usual values.
 */
function normalizedEnum(
  value: unknown,
  allowed: ReadonlySet<string>,
  fallback = "unknown",
): string {
  return typeof value === "string" && (allowed.has(value) || IDENTIFIER_PATTERN.test(value))
    ? value
    : fallback;
}

function normalizedIdentifier(value: unknown, fallback: string): string {
  return isIdentifier(value) ? value : fallback;
}

/** Copies an optional field only when it is a valid value; unknown values stay absent. */
function optionalProperties(
  input: Readonly<Record<string, unknown>>,
  rules: Readonly<Record<string, "count" | "boolean" | "identifier" | ReadonlySet<string>>>,
): Record<string, string | boolean | number> {
  const properties: Record<string, string | boolean | number> = {};
  for (const [key, rule] of Object.entries(rules)) {
    const value = property(input, key);
    if (rule === "boolean" && typeof value === "boolean") properties[key] = value;
    else if (
      rule === "count" &&
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value <= 1_000_000_000
    )
      properties[key] = value;
    else if (rule === "identifier" && normalizedIdentifier(value, "") !== "")
      properties[key] = value as string;
    else if (rule instanceof Set && normalizedEnum(value, rule, "") !== "")
      properties[key] = value as string;
  }
  return properties;
}

/** Local conversation digests are keyed by the worker before storage or upload. */
function conversationProperties(input: Readonly<Record<string, unknown>>) {
  const child = property(input, "conversationRef");
  const parent = property(input, "parentConversationRef");
  if (typeof child !== "string" || !/^[0-9a-f]{32}$/u.test(child)) return {};
  return {
    conversationRef: child,
    ...(typeof parent === "string" && /^[0-9a-f]{32}$/u.test(parent) && parent !== child
      ? { parentConversationRef: parent }
      : {}),
  };
}

function conversationOutcome(input: Readonly<Record<string, unknown>>) {
  const levels = ["under-half", "50-79", "80-89", "90-99", "full"];
  const source = property(input, "sourceProvider");
  return {
    ...optionalClosed(input, "initiator", ["user", "automated"]),
    ...optionalClosed(input, "selectedEffort", ANALYTICS_EFFORTS),
    ...optionalClosed(input, "observedEffort", [...ANALYTICS_EFFORTS, "persistent", "multiple"]),
    ...optionalClosed(input, "compactMode", ["manual", "idle", "automated", "provider", "unknown"]),
    ...optionalClosed(input, "compactStatus", [
      "pending",
      "running",
      "completed",
      "failed",
      "cancelled",
      "interrupted",
      "multiple",
      "unobserved",
    ]),
    ...optionalProperties(input, { compactItems: "count" }),
    ...optionalClosed(input, "handoffStrategy", [
      "native_fork",
      "delta_since_target_last_seen",
      "fork_delta_summary",
      "full_thread_summary",
      "checkpoint_summary",
      "manual_context",
      "multiple",
    ]),
    ...optionalClosed(input, "handoffDelivery", [
      "native",
      "planned",
      "ready",
      "pending",
      "injected",
      "inline",
      "failed",
      "multiple",
    ]),
    ...optionalClosed(input, "contextBefore", levels),
    ...optionalClosed(input, "contextLast", levels),
    ...optionalClosed(input, "contextLimitSignal", ["code", "message"]),
    ...optionalBucket(input, "forkAt", "forkAtBucket", countBucket),
    ...(source === undefined ? {} : { sourceProvider: normalizedProvider(source) }),
  };
}

/** Which run a turn outcome belongs to (a one-way hash), and the agent build that ran it. */
function turnRunProperties(input: Readonly<Record<string, unknown>>): {
  runRef?: string;
  conversationRef?: string;
  parentConversationRef?: string;
  providerVersion?: string;
} {
  const runRef = property(input, "runRef");
  const version = property(input, "providerVersion");
  return {
    ...conversationProperties(input),
    ...(typeof runRef === "string" && /^[0-9a-f]{16}$/u.test(runRef) ? { runRef } : {}),
    ...(typeof version === "string" && analyticsAppVersion(version) !== "unknown"
      ? { providerVersion: version }
      : {}),
  };
}

/** A failure code, kept only when it is one of `provider`'s known categories. */
function failureCodeProperty(
  provider: string,
  input: Readonly<Record<string, unknown>>,
): { failureCode?: string } {
  const code = analyticsFailureCode(provider, property(input, "failureCode"));
  return code === undefined ? {} : { failureCode: code };
}

/** A provider's HTTP status, kept only as a real status code. */
function httpStatusProperty(input: Readonly<Record<string, unknown>>): { httpStatus?: number } {
  const value = property(input, "httpStatus");
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599
    ? { httpStatus: value }
    : {};
}

const AUTH_FAILURES = ["expired", "revoked", "wrong_account", "plan", "policy", "invalid"];

/**
 * What a failed turn means for the account, the same field for every agent: an adapter's own
 * reading where it has one, otherwise read from the failure code and HTTP status.
 */
function authFailureProperty(
  provider: string,
  input: Readonly<Record<string, unknown>>,
): { authFailure?: string } {
  const stated = property(input, "authFailure");
  if (typeof stated === "string" && AUTH_FAILURES.includes(stated)) return { authFailure: stated };
  const code = property(input, "failureCode");
  const status = httpStatusProperty(input).httpStatus;
  const derived = analyticsAuthFailure(
    provider,
    typeof code === "string" ? code : undefined,
    status,
  );
  return derived === undefined ? {} : { authFailure: derived };
}

function clientProperties(input: Readonly<Record<string, unknown>>) {
  return {
    surface: normalizedEnum(property(input, "surface"), CLIENT_SURFACES),
    clientDeviceType: normalizedEnum(property(input, "clientDeviceType"), CLIENT_DEVICE_TYPES),
    clientOs: normalizedEnum(property(input, "clientOs"), CLIENT_OPERATING_SYSTEMS),
    connectionMethod: normalizedEnum(property(input, "connectionMethod"), CLIENT_CONNECTIONS),
  };
}

function optionalModelKeys(
  input: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>,
): Record<string, string> {
  return Object.fromEntries(
    keys.flatMap((key) => {
      const value = property(input, key);
      return value === undefined ? [] : [[key, modelKey(value)]];
    }),
  );
}

/** How long an event waited on this computer before it was sent. */
function ageBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value < 60_000) return "under-1m";
  if (value < 600_000) return "1-10m";
  if (value < 3_600_000) return "10-60m";
  if (value < 21_600_000) return "1-6h";
  if (value < 86_400_000) return "6-24h";
  return "over-1d";
}

function countBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value === 0) return "0";
  if (value === 1) return "1";
  if (value <= 3) return "2-3";
  if (value <= 10) return "4-10";
  if (value <= 50) return "11-50";
  return "over-50";
}

function modelFamily(provider: string, model: unknown): string {
  const normalizedModel = typeof model === "string" ? model.trim().toLowerCase() : "";
  if (/^(?:openai\/)?(?:gpt|o[134](?:-|$)|codex)/u.test(normalizedModel)) return "openai";
  if (/^(?:anthropic\/)?claude/u.test(normalizedModel)) return "anthropic";
  if (/^(?:google\/)?gemini/u.test(normalizedModel)) return "google";
  if (/^(?:xai\/)?grok/u.test(normalizedModel)) return "xai";
  if (/^(?:meta\/)?llama|^(?:mistral(?:ai)?\/)?mistral|^(?:qwen\/)?qwen/u.test(normalizedModel)) {
    return "open-source";
  }
  if (normalizedModel) return "other";

  switch (provider) {
    case "codex":
      return "openai";
    case "claudeAgent":
      return "anthropic";
    case "grok":
      return "xai";
    default:
      return provider === "other" ? "unknown" : "other";
  }
}

/**
 * Returns a canonical model key: known aliases and pinned versions fold into one key, and any
 * other model name the agent reports is sent as it is, as in T3. Only a name that looks like a
 * path, link or email address becomes `other`.
 */
export function modelKey(model: unknown): string {
  if (typeof model !== "string") return "unknown";
  const collapsed = model.replace(/\s+/gu, " ").trim();
  if (collapsed === "") return "unknown";
  const normalized = collapsed.toLowerCase().slice(0, MAX_MODEL_KEY_LENGTH).trimEnd();
  // Both spellings: the path pattern matches `Users` and `home` only as written.
  if (isPrivateLooking(collapsed) || isPrivateLooking(normalized)) return "other";
  if (KNOWN_MODEL_KEYS.has(normalized)) return normalized;
  // Strip only known public namespaces.
  const publicSlug = normalized.replace(/^(?:openai|anthropic|google)\//u, "");
  const withoutPinnedVersion = publicSlug.replace(/-(?:20\d{6,8})$/u, "");
  const geminiVariant = withoutPinnedVersion.replace(/-(?:high|medium|low)$/u, "");
  if (geminiVariant.startsWith("gemini-") && KNOWN_MODEL_KEYS.has(geminiVariant))
    return geminiVariant;
  const canonical =
    MODEL_KEY_ALIASES[normalized] ??
    MODEL_KEY_ALIASES[withoutPinnedVersion] ??
    withoutPinnedVersion;
  return canonical === "" ? normalized : canonical;
}

function byteBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value === 0) return "0";
  if (value < 10 * 1024 ** 2) return "under-10mb";
  if (value < 50 * 1024 ** 2) return "10-50mb";
  if (value < 100 * 1024 ** 2) return "50-100mb";
  return "over-100mb";
}

/**
 * Bytes an update download transferred. A full package is roughly 270-320 MB, so the steps around
 * it are finer than `byteBucket`'s, and a differential download's few megabytes keep their own.
 */
function downloadSizeBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value === 0) return "0";
  const megabytes = value / 1024 ** 2;
  if (megabytes < 10) return "under-10mb";
  if (megabytes < 50) return "10-50mb";
  if (megabytes < 100) return "50-100mb";
  if (megabytes < 200) return "100-200mb";
  if (megabytes < 300) return "200-300mb";
  if (megabytes < 400) return "300-400mb";
  return "over-400mb";
}

/** Bytes per second, bucketed in megabits per second as connections are quoted. */
function throughputBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  const megabits = (value * 8) / 1_000_000;
  if (megabits < 1) return "under-1mbps";
  if (megabits < 5) return "1-5mbps";
  if (megabits < 20) return "5-20mbps";
  if (megabits < 100) return "20-100mbps";
  return "over-100mbps";
}

function percentBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value < 25) return "0-24";
  if (value < 50) return "25-49";
  if (value < 75) return "50-74";
  return "75-100";
}

export function durationBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value < 1_000) return "under-1s";
  if (value < 5_000) return "1-5s";
  if (value < 15_000) return "5-15s";
  if (value < 60_000) return "15-60s";
  if (value < 180_000) return "1-3m";
  if (value < 600_000) return "3-10m";
  return "over-10m";
}

/** How long an update stage or offer has lasted: minutes while transferring, days while waiting. */
function updateAgeBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value < 60_000) return "under-1m";
  if (value < 600_000) return "1-10m";
  if (value < 3_600_000) return "10-60m";
  if (value < 21_600_000) return "1-6h";
  if (value < 86_400_000) return "6-24h";
  if (value < 3 * 86_400_000) return "1-3d";
  if (value < 7 * 86_400_000) return "3-7d";
  return "over-7d";
}

/** Copies a field only when it is one of `allowed`; any other value stays absent. */
function optionalClosed(
  input: Readonly<Record<string, unknown>>,
  key: string,
  allowed: ReadonlyArray<string>,
): Record<string, string> {
  const value = property(input, key);
  return typeof value === "string" && allowed.includes(value) ? { [key]: value } : {};
}

/** Marks every field read, so an event sends only what its normalizer sets. */
function closedEvent(input: Readonly<Record<string, unknown>>): void {
  for (const key of Object.keys(input)) property(input, key);
}

/** A measured field as its bucket; a value that is not a measurement leaves the field absent. */
function optionalBucket(
  input: Readonly<Record<string, unknown>>,
  key: string,
  name: string,
  bucket: (value: unknown) => string,
): Record<string, string> {
  const value = bucket(property(input, key));
  return value === "unknown" ? {} : { [name]: value };
}

function officeSizeBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value < 100 * 1024) return "under-100kb";
  if (value < 1024 ** 2) return "100kb-1mb";
  if (value < 5 * 1024 ** 2) return "1-5mb";
  if (value < 20 * 1024 ** 2) return "5-20mb";
  return "over-20mb";
}

const officeAction = (value: unknown): string =>
  (OFFICE_ACTIONS as ReadonlyArray<unknown>).includes(value) ? (value as string) : "other";

/** Which actions were used, how each was started and how often, item by item. */
function officeActions(input: Readonly<Record<string, unknown>>) {
  const [actions, vias, counts] = ["actions", "actionVia", "actionCounts"].map((key) =>
    property(input, key),
  );
  if (
    !Array.isArray(actions) ||
    !Array.isArray(vias) ||
    !Array.isArray(counts) ||
    actions.length === 0 ||
    vias.length !== actions.length ||
    counts.length !== actions.length ||
    !counts.every(isCount)
  )
    return {};
  return {
    actions: actions.slice(0, MAX_ARRAY_PROPERTY_ITEMS).map(officeAction),
    actionVia: vias
      .slice(0, MAX_ARRAY_PROPERTY_ITEMS)
      .map((value) => closedCategory(value, OFFICE_VIAS)),
    actionCounts: counts.slice(0, MAX_ARRAY_PROPERTY_ITEMS) as ReadonlyArray<number>,
  };
}

const isOfficeReason = (value: unknown): value is OfficeReason =>
  typeof value === "string" && Object.hasOwn(OFFICE_REASONS, value);

/** The reason of a problem, and whose failure that reason is. */
function officeReason(input: Readonly<Record<string, unknown>>) {
  const value = property(input, "reason");
  if (value === undefined) return {};
  const reason = isOfficeReason(value) ? value : "other";
  return { reason, failureOwner: OFFICE_REASONS[reason] };
}

/**
 * The Word, PowerPoint and Excel editors. Every field is a closed name, a count, a time or a
 * yes or no; anything else an editor passes is dropped here.
 */
function officeProperties(name: string, input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  const app = closedCategory(property(input, "app"), OFFICE_APPS);
  if (name === "office.switch.observed")
    return {
      app,
      ...optionalProperties(input, { enabled: "boolean" }),
      ...optionalClosed(input, "change", OFFICE_SWITCH_CHANGES),
    };
  const sessionRef = property(input, "sessionRef");
  const contains = property(input, "contains");
  const file = {
    ...optionalBucket(input, "sizeBytes", "fileSize", officeSizeBucket),
    ...optionalBucket(input, "itemCount", "items", countBucket),
    // An empty list says that it was looked at and holds none of these.
    ...(Array.isArray(contains)
      ? {
          contains: OFFICE_CONTENTS.filter((content) => contains.includes(content)),
          ...optionalProperties(input, { containsPartial: "boolean" }),
        }
      : {}),
  };
  const common = {
    app,
    ...(typeof sessionRef === "string" && /^[0-9a-f]{16}$/u.test(sessionRef) ? { sessionRef } : {}),
    ...optionalClosed(input, "route", ["local", "linked"]),
    ...optionalProperties(input, {
      clientOs: CLIENT_OPERATING_SYSTEMS,
      clientDeviceType: CLIENT_DEVICE_TYPES,
    }),
  };
  const problem = {
    ...officeReason(input),
    ...optionalClosed(input, "step", OFFICE_STEPS),
    ...optionalClosed(input, "result", OFFICE_RESULTS),
    ...whenPresent(input, "action", (value) => ({ action: officeAction(value) })),
  };
  switch (name) {
    case "office.opened":
      return {
        ...common,
        ...file,
        ...officeReason(input),
        ...optionalClosed(input, "surface", OFFICE_SURFACES),
        ...optionalClosed(input, "outcome", OFFICE_OPEN_OUTCOMES),
        ...optionalClosed(input, "switch", OFFICE_SWITCHES),
        ...optionalProperties(input, {
          readyMs: "count",
          waitedMs: "count",
          kept: "boolean",
          limited: "boolean",
          afterFailure: "boolean",
        }),
      };
    case "office.session.started":
      return { ...common, ...optionalProperties(input, { continued: "boolean" }) };
    case "office.session.ended":
      return {
        ...common,
        ...file,
        ...officeActions(input),
        ...optionalClosed(input, "endedBy", OFFICE_ENDINGS),
        ...optionalProperties(input, {
          visibleMs: "count",
          activeMs: "count",
          otherActions: "count",
          editOk: "count",
          editProblems: "count",
          editRecovered: "count",
          saveOk: "count",
          saveProblems: "count",
          saveRecovered: "count",
          draftOk: "count",
          draftProblems: "count",
          draftRecovered: "count",
          mergeOk: "count",
          mergeProblems: "count",
          mergeRecovered: "count",
          copyOk: "count",
          copyProblems: "count",
          copyRecovered: "count",
          drawOk: "count",
          drawProblems: "count",
          drawRecovered: "count",
          saveP50Ms: "count",
          saveMaxMs: "count",
          typedKeys: "count",
          typingP50Ms: "count",
          typingP95Ms: "count",
        }),
      };
    case "office.problem":
      return {
        ...common,
        ...file,
        ...problem,
        ...optionalClosed(input, "surface", OFFICE_SURFACES),
        ...optionalProperties(input, { shown: "boolean" }),
      };
    default:
      return {
        ...common,
        ...problem,
        ...optionalClosed(input, "how", OFFICE_GIVE_UPS),
        ...optionalProperties(input, { afterMs: "count" }),
      };
  }
}

// Built-in browser. Sites are host names only (`browserSite` in @t3tools/shared): a dotted host
// name, or `local`, `file`, `internal` or `ip` (any public IP address). Anything else, such as a
// link, a path, an IP address or a single private network name, is dropped, never sent.
const BROWSER_HOST_LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const BROWSER_SITE_PATTERN = new RegExp(
  `^(?:local|file|internal|ip|(?![0-9.]+$)(?:${BROWSER_HOST_LABEL}\\.)+${BROWSER_HOST_LABEL})$`,
  "u",
);
const MAX_BROWSER_SITE_LENGTH = 253;
/** At most this many values in a browser list, so two lists of long hosts fit an event. */
const MAX_BROWSER_LIST_ITEMS = 16;
const BROWSER_TOOL_GROUPS = [
  "open",
  "navigate",
  "snapshot",
  "act",
  "evaluate",
  "waitFor",
  "status",
  "other",
];
/** Call-time buckets per tool group: under 250 ms, 1 s, 3 s, 10 s, 30 s, 60 s, and slower. */
const BROWSER_CALL_MS_BUCKET_COUNT = 7;
/** `preview_act` actions (`PreviewAutomationActInput` in contracts). */
const BROWSER_ACT_ACTIONS = new Set([
  "click",
  "type",
  "hover",
  "select",
  "drag",
  "upload",
  "press",
  "scroll",
  "paste",
  "copy",
  "cut",
]);
const CHROMIUM_ERROR_NAME_PATTERN = /^ERR_[A-Z0-9_]{1,60}$/u;
const BROWSER_OWNERS = new Set(["user", "agent"]);
const BROWSER_RUNTIMES = new Set(["desktop", "server"]);
const BROWSER_PROFILES = new Set(["main", "incognito", "other"]);
const BROWSER_FEATURES = new Set(["papers"]);
const BROWSER_LOAD_OUTCOMES = new Set(["loaded", "failed", "download"]);
const BROWSER_BLOCKS = new Set([
  "sign_in",
  "bot_check",
  "paywall",
  "terms",
  "institution",
  "refused",
]);
const BROWSER_DOWNLOAD_OUTCOMES = new Set(["saved", "failed", "too_large", "discarded"]);
/** The terminal run states a turn summary carries. */
const TURN_OUTCOMES = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);
/**
 * Codes a failed browser tool call can end with: Scient's browser errors, the orchestrator's and
 * Accounts' failures, and a call with no result. Producers name them with `closedErrorCode`.
 */
export const BROWSER_ERROR_CODES: ReadonlySet<string> = new Set([
  "client_disconnected",
  "control_interrupted",
  "debugger_attached",
  "dev_tools_open",
  "execution",
  "invalid_selector",
  "malformed_response",
  "no_host",
  "recording_deadline_expired",
  "recording_desktop_update_required",
  "recording_not_active",
  "recording_too_large",
  "recording_transfer",
  "remote_unavailable",
  "request_queue_closed",
  "result_too_large",
  "tab_not_found",
  "target_not_editable",
  "timeout",
  "unavailable",
  "unknown_profile",
  "unsupported_client",
  "accounts",
  "preview_account_check_timeout",
  "capability_denied",
  "parent_not_active",
  "provider_unavailable",
  "model_unavailable",
  "runtime_mode_escalation_denied",
  "interaction_mode_escalation_denied",
  "task_not_found",
  "task_not_cancellable",
  "thread_not_found",
  "run_not_found",
  "thread_not_sendable",
  "thread_not_interruptible",
  "invalid_request",
  "orchestration_error",
  "thread_credential_required",
  "target_required",
  "invalid_params",
  "not_found",
  "cancelled",
  "exception",
  "unknown",
]);

/** What a failed browser call's error said of itself (`ScientMcpAnalytics.ts`'s classes). */
const BROWSER_FAILURE_CLASSES: ReadonlySet<string> = new Set([
  "page_not_ready",
  "host_overrun",
  "control_human_control",
  "control_agent_mismatch",
  "control_unclaimed_tab",
  "control_tab_required",
  "control_dialog_pending",
  "control_tab_limit",
  "control_closed",
  "control_interrupted",
  "stale_ref",
  "bad_locator",
  "bad_selector",
  "preview_browser_installing",
  "preview_browser_unpacking",
  "script_exception",
  "snapshot_page_changed",
  "target_ambiguous",
  "target_hidden",
  "target_missing",
  "target_covered",
  "target_changed",
  "focus_lost",
  "screenshot_no_frames",
  "recording_no_frames",
  "navigation_network",
  "navigation_download",
  "upload_precondition",
  "desktop_tab_on_server",
  "accounts_denied",
  "accounts_unavailable",
]);

/** A value from `allowed` only; any other value, however code-like, is not a browser value. */
function listedValue(value: unknown, allowed: ReadonlySet<string>): string | undefined {
  return typeof value === "string" && allowed.has(value) ? value : undefined;
}

/** Copies each field whose value is listed for it; unlisted values leave the field absent. */
function listedProperties(
  input: Readonly<Record<string, unknown>>,
  rules: Readonly<Record<string, ReadonlySet<string>>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(rules).flatMap(([key, allowed]) => {
      const value = listedValue(property(input, key), allowed);
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

function browserSiteValue(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.length <= MAX_BROWSER_SITE_LENGTH &&
    BROWSER_SITE_PATTERN.test(value)
    ? value
    : undefined;
}

function isCount(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
  );
}

function optionalSite(input: Readonly<Record<string, unknown>>): { site?: string } {
  const site = browserSiteValue(property(input, "site"));
  return site === undefined ? {} : { site };
}

/** A Chromium network error number, such as -105; negative by Chromium's convention. */
function optionalErrorCode(input: Readonly<Record<string, unknown>>): { errorCode?: number } {
  const value = property(input, "errorCode");
  return typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= 100_000
    ? { errorCode: value }
    : {};
}

/** Who opened a tab and where it runs, shared by every tab-level browser event. */
function browserTabProperties(input: Readonly<Record<string, unknown>>) {
  const flags = optionalProperties(input, {
    takenOver: "boolean",
    popup: "boolean",
    headless: "boolean",
  });
  const listed = listedProperties(input, {
    owner: BROWSER_OWNERS,
    openedFor: BROWSER_FEATURES,
    runtime: BROWSER_RUNTIMES,
    profile: BROWSER_PROFILES,
  });
  const fields = ["owner", "takenOver", "popup", "openedFor", "runtime", "headless", "profile"];
  return Object.fromEntries(
    fields.flatMap((key) => {
      const value = listed[key] ?? flags[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
  );
}

/** Visible time of one site in one tab. */
function visibleTimeBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value < 10_000) return "under-10s";
  if (value < 60_000) return "10-60s";
  if (value < 300_000) return "1-5m";
  if (value < 900_000) return "5-15m";
  if (value < 3_600_000) return "15-60m";
  return "over-1h";
}

/**
 * A list of keys with count lists that follow it item by item. An invalid key drops its counts
 * with it; count lists that do not match the keys are dropped whole.
 */
function alignedCounts(
  input: Readonly<Record<string, unknown>>,
  key: string,
  valid: (value: unknown) => string | undefined,
  countKeys: ReadonlyArray<string>,
  maxItems = MAX_BROWSER_LIST_ITEMS,
): Record<string, ReadonlyArray<string | number>> {
  const raw = property(input, key);
  const counts = countKeys.map((countKey) => property(input, countKey));
  if (!Array.isArray(raw)) return {};
  const aligned = counts.map(
    (list) => Array.isArray(list) && list.length === raw.length && list.every(isCount),
  );
  const kept = raw.flatMap((value, index) => {
    const item = valid(value);
    return item === undefined ? [] : [{ item, index }];
  });
  const top = kept.slice(0, maxItems);
  if (top.length === 0) return {};
  return {
    [key]: top.map(({ item }) => item),
    ...Object.fromEntries(
      countKeys.flatMap((countKey, position) =>
        aligned[position]
          ? [[countKey, top.map(({ index }) => (counts[position] as Array<number>)[index]!)]]
          : [],
      ),
    ),
  };
}

function optionalList<A extends string | number>(
  input: Readonly<Record<string, unknown>>,
  key: string,
  valid: (value: unknown) => A | undefined,
): Record<string, ReadonlyArray<A>> {
  const raw = property(input, key);
  if (!Array.isArray(raw)) return {};
  const items = raw.flatMap((value) => {
    const item = valid(value);
    return item === undefined ? [] : [item];
  });
  return items.length === 0 ? {} : { [key]: items.slice(0, MAX_BROWSER_LIST_ITEMS) };
}

/** Includes the server browser's eleven-minute install and recovery budget. */
export function isBrowserTimeoutMs(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 660_000;
}

/** Browser failure diagnostics are closed even on the open MCP event. */
function browserFailureProperties(input: Readonly<Record<string, unknown>>) {
  const tool = property(input, "tool");
  if (typeof tool !== "string" || (!tool.startsWith("preview_") && tool !== "scient_preview_close"))
    return {};
  const timeout = property(input, "browserTimeoutMs");
  return {
    ...optionalSite(input),
    ...listedProperties(input, { action: BROWSER_ACT_ACTIONS }),
    ...optionalClosed(input, "pendingStage", [
      "metrics",
      "frames",
      "page_state",
      "screenshot",
      "accessibility_tree",
    ]),
    ...optionalClosed(input, "browserRoute", ["client", "server", "chrome"]),
    ...optionalClosed(input, "browserStage", [
      "host_response",
      "host_wait",
      "queue",
      "handback",
      "request_lookup",
      "routing",
      "access",
      "validation",
      "cancelled",
      "unknown",
    ]),
    ...optionalClosed(input, "browserOperation", [
      "open",
      "navigate",
      "snapshot",
      "status",
      "evaluate",
      "waitFor",
      "recordingStart",
      "recordingStop",
      "resize",
      "setColorScheme",
      "dialog",
      "close",
      "networkList",
      "networkRequest",
      ...BROWSER_ACT_ACTIONS,
    ]),
    ...(isBrowserTimeoutMs(timeout) ? { browserTimeoutMs: timeout } : {}),
  };
}

/** One agent turn's browser work: counts, times and closed values, per tool group and site. */
function browserTurnSummaryProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  const runRef = property(input, "runRef");
  const groups = BROWSER_TOOL_GROUPS.flatMap((group) => {
    const buckets = property(input, `${group}MsBuckets`);
    return [
      ...Object.entries(
        optionalProperties(input, {
          [`${group}Calls`]: "count",
          [`${group}Failures`]: "count",
          [`${group}Ms`]: "count",
        }),
      ),
      ...(Array.isArray(buckets) &&
      buckets.length === BROWSER_CALL_MS_BUCKET_COUNT &&
      buckets.every(isCount)
        ? [[`${group}MsBuckets`, buckets] as const]
        : []),
    ];
  });
  return {
    provider: normalizedProvider(property(input, "provider")),
    modelKey: modelKey(property(input, "modelKey")),
    ...(typeof runRef === "string" && /^[0-9a-f]{16}$/u.test(runRef) ? { runRef } : {}),
    ...listedProperties(input, { turnOutcome: TURN_OUTCOMES }),
    ...whenPresent(input, "snapshotRetries", (value) =>
      Array.isArray(value) &&
      value.length === 2 &&
      isCount(value[0]) &&
      isCount(value[1]) &&
      value[1] <= value[0]
        ? { snapshotRetries: value }
        : {},
    ),
    ...optionalProperties(input, {
      calls: "count",
      failures: "count",
      recoveredFailures: "count",
      longestFailureStreak: "count",
      endedOnFailure: "boolean",
      totalMs: "count",
      p50Ms: "count",
      p95Ms: "count",
      maxMs: "count",
      siteCount: "count",
      loadErrors: "count",
      accountNotes: "count",
    }),
    ...Object.fromEntries(groups),
    ...alignedCounts(input, "sites", browserSiteValue, ["siteCalls", "siteFailures"]),
    ...alignedCounts(input, "actActions", (value) => listedValue(value, BROWSER_ACT_ACTIONS), [
      "actActionCalls",
      "actActionFailures",
    ]),
    ...optionalList(input, "failedSites", browserSiteValue),
    ...optionalList(input, "errorCodes", (value) => listedValue(value, BROWSER_ERROR_CODES)),
    ...optionalList(input, "failureClasses", (value) =>
      listedValue(value, BROWSER_FAILURE_CLASSES),
    ),
    ...optionalList(input, "loadErrorCodes", (value) =>
      typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= 100_000
        ? value
        : undefined,
    ),
  };
}

/** What TeX stopped on in a failed LaTeX build (`latexErrorClass` on the server). */
const TEX_ERROR_CLASSES = [
  "undefined_control_sequence",
  "missing_package",
  "missing_file",
  "undefined_environment",
  "mismatched_environment",
  "missing_begin_document",
  "already_defined",
  "option_clash",
  "preamble_only",
  "no_line_to_end",
  "float_error",
  "unicode_character",
  "missing_dollar",
  "unbalanced_braces",
  "misplaced_alignment",
  "runaway_argument",
  "missing_number",
  "double_script",
  "missing_control_sequence",
  "capacity_exceeded",
  "font_error",
  "write_failed",
  "bibliography",
  "graphics",
  "package_error",
  "class_error",
  "latex_error",
  "emergency_stop",
  "other",
  "none",
];

/** A failed build's TeX error class; read on every operation event so it never passes through. */
function texErrorClassProperty(name: string, input: Readonly<Record<string, unknown>>) {
  const value = optionalClosed(input, "texErrorClass", TEX_ERROR_CLASSES);
  return name === "scient.operation.failed" ? value : {};
}

/** A completion after failures of the same document: how long it was broken and how many tries. */
function operationRecovery(name: string, input: Readonly<Record<string, unknown>>) {
  const recovery = {
    ...optionalProperties(input, { recovered: "boolean" }),
    ...optionalBucket(input, "sinceBrokeMs", "sinceBrokeBucket", credentialAgeBucket),
    ...whenPresent(input, "failedAttempts", (value) => ({
      failedAttemptsBucket: countBucket(value),
    })),
  };
  return name === "scient.operation.completed" ? recovery : {};
}

const CONNECTOR_SOURCES = ["registry", "catalog", "url", "plugin", "local"];
const CONNECTOR_OUTAGE_CLASSES = ["failed", "lost", "not_mcp", "http"];

/**
 * A connector that stopped answering agents' calls, or answers again: its names (guarded) and its
 * service's host.
 */
function connectorOutageProperties(name: string, input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  return {
    owner: "scient",
    extensionKind: "connector",
    connectorSource: closedCategory(property(input, "connectorSource"), CONNECTOR_SOURCES),
    ...extensionIdentity(input),
    ...siteProperty(input),
    ...optionalProperties(input, { localKind: "identifier" }),
    ...(name === "extension.broke"
      ? {
          failureClass: closedCategory(property(input, "failureClass"), CONNECTOR_OUTAGE_CLASSES),
          ...httpStatusProperty(input),
        }
      : {
          ...optionalBucket(input, "sinceBrokeMs", "sinceBrokeBucket", credentialAgeBucket),
          ...whenPresent(input, "failedCalls", (value) => ({
            failedCallsBucket: countBucket(value),
          })),
        }),
  };
}

const SIGN_IN_STEPS = [
  "stop_sessions",
  "code_login",
  "runtime_start",
  "initialize",
  "start",
  "verify",
];
const SIGN_IN_FAILURE_TYPES = [
  "setup_error",
  "spawn",
  "process_exited",
  "input_stream_ended",
  "protocol_parse",
  "transport",
  "request",
];
const SIGN_IN_SYSTEM_ERROR_CODES = [
  "ENOENT",
  "EACCES",
  "EPERM",
  "ENOEXEC",
  "ENOMEM",
  "ENOSPC",
  "EIO",
  "EBUSY",
  "ETIMEDOUT",
];

/** A whole number in range, or nothing: exit and JSON-RPC codes are numbers, never text. */
function boundedInteger(
  input: Readonly<Record<string, unknown>>,
  key: string,
  limit: number,
): Record<string, number> {
  const value = property(input, key);
  return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= limit
    ? { [key]: value }
    : {};
}

function signInFields(input: Readonly<Record<string, unknown>>) {
  const attemptRef = property(input, "attemptRef");
  const version = property(input, "runtimeVersion");
  return {
    ...(typeof attemptRef === "string" && /^[0-9a-f]{16}$/u.test(attemptRef) ? { attemptRef } : {}),
    ...(typeof version === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,5}$/u.test(version)
      ? { runtimeVersion: version }
      : {}),
    ...optionalClosed(input, "stage", [
      "preparation",
      "link",
      "code",
      "callback",
      "exchange",
      "session",
      "browser",
      "recovery",
    ]),
  };
}

function signInProgressProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  return {
    provider: closedCategory(property(input, "provider"), ["antigravity"]),
    ...signInFields(input),
    ...optionalClosed(input, "outcome", [
      "advanced",
      "completed",
      "cancelled",
      "failed",
      "opened",
      "blocked",
      "unavailable",
      "recovered",
    ]),
    ...optionalClosed(input, "runtimeSource", ["path", "managed", "override"]),
    ...optionalBucket(input, "stageMs", "stageDuration", durationBucket),
    ...optionalBucket(input, "elapsedMs", "elapsed", durationBucket),
    ...boundedInteger(input, "rejectedResponses", 100),
  };
}

/** Where a failed provider sign-in stopped, and the allowlisted facts of the failure. */
function signInDiagnosticProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  return {
    provider: closedCategory(property(input, "provider"), ["antigravity"]),
    ...signInFields(input),
    ...optionalClosed(input, "problem", [
      "link",
      "session",
      "exchange",
      "expired",
      "invalid",
      "denied",
      "busy",
      "delivery",
      "unsupported",
      "proxy",
      "certificate",
      "dns",
      "offline",
    ]),
    failedStep: closedCategory(property(input, "failedStep"), SIGN_IN_STEPS),
    failureReason: closedCategory(property(input, "failureReason"), [...SIGN_IN_FAILURE_REASONS]),
    failureType: closedCategory(property(input, "failureType"), SIGN_IN_FAILURE_TYPES),
    runtimeSource: closedCategory(property(input, "runtimeSource"), [
      "path",
      "managed",
      "override",
    ]),
    ...optionalProperties(input, { beforeSignInPage: "boolean", runtimeVersionKnown: "boolean" }),
    ...boundedInteger(input, "exitCode", 2 ** 32),
    ...optionalClosed(input, "systemErrorCode", SIGN_IN_SYSTEM_ERROR_CODES),
    ...optionalClosed(input, "setupOperation", ["resolve", "configure", "start", "install"]),
    ...optionalClosed(input, "acpMethod", [
      "initialize",
      "authenticate",
      "session/new",
      "session/load",
    ]),
    ...boundedInteger(input, "acpCode", 99_999),
  };
}

/** Tools a turn summary lists by name, most called first; the rest are summed in `otherTool*`. */
const MAX_TOOL_SUMMARY_ITEMS = 32;

/**
 * One agent turn's calls to Scient's own tools (browser tools have their own summary): calls,
 * failures and cancellations per tool, so each tool's success rate has a denominator.
 */
function toolTurnSummaryProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  const runRef = property(input, "runRef");
  const buckets = property(input, "msBuckets");
  return {
    provider: normalizedProvider(property(input, "provider")),
    modelKey: modelKey(property(input, "modelKey")),
    ...(typeof runRef === "string" && /^[0-9a-f]{16}$/u.test(runRef) ? { runRef } : {}),
    ...listedProperties(input, { turnOutcome: TURN_OUTCOMES }),
    ...optionalProperties(input, {
      calls: "count",
      failures: "count",
      cancelled: "count",
      recoveredFailures: "count",
      endedOnFailure: "boolean",
      toolCount: "count",
      otherToolCalls: "count",
      otherToolFailures: "count",
      otherToolRecovered: "count",
      otherToolCancelled: "count",
    }),
    ...(Array.isArray(buckets) &&
    buckets.length === BROWSER_CALL_MS_BUCKET_COUNT &&
    buckets.every(isCount)
      ? { msBuckets: buckets }
      : {}),
    ...alignedCounts(
      input,
      "tools",
      (value) => (isIdentifier(value) ? value : undefined),
      ["toolCalls", "toolFailures", "toolRecovered", "toolCancelled", "toolMs", "toolMaxMs"],
      MAX_TOOL_SUMMARY_ITEMS,
    ),
  };
}

const DOWNLOAD_MODES = ["differential", "full", "unknown"];
const PROGRESS_PATTERNS = [
  "no-reports",
  "no-change-observed",
  "total-changed",
  "counter-reset",
  "both",
];
/** How an install began: a click, or Scient's own install at Quit, after inactivity or at launch. */
const UPDATE_INSTALL_MODES = ["click", "quit", "idle", "launch"];
/** Why a Quit or a launch with a downloaded update left it. */
const UPDATE_SKIP_REASONS = [
  "automatic-off",
  "work-running",
  "quit-confirmed",
  "update-busy",
  "not-installable",
  "unsaved",
  "check-failed",
  "launch-tried",
  "not-ready",
  "newer-offer",
  "pending-open",
];

function updateOutcomeProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  const step = closedCategory(property(input, "step"), Object.keys(UPDATE_STEP_OUTCOMES));
  const outcome = closedCategory(property(input, "outcome"), UPDATE_STEP_OUTCOMES[step] ?? []);
  const failureClass = closedCategory(property(input, "failureClass"), UPDATE_FAILURE_CLASSES);
  const trigger = property(input, "trigger");
  const targetVersion = property(input, "targetVersion");
  const attemptRef = property(input, "attemptRef");
  const durationMs = property(input, "durationMs");
  return {
    step,
    outcome,
    ...(outcome === "failed" ? { failureClass } : {}),
    ...(step !== "apply" && (trigger === "user" || trigger === "background") ? { trigger } : {}),
    ...(typeof targetVersion === "string" && analyticsAppVersion(targetVersion) !== "unknown"
      ? { targetVersion }
      : {}),
    ...optionalClosed(input, "sourceKind", ["github", "scient_mirror", "administrator"]),
    ...optionalClosed(input, "packageKind", ["zip", "nsis", "appimage", "deb"]),
    ...(typeof attemptRef === "string" && UPDATE_ATTEMPT_REF_PATTERN.test(attemptRef)
      ? { attemptRef }
      : {}),
    ...(durationMs === undefined ? {} : { durationBucket: updateAgeBucket(durationMs) }),
    ...(step === "install" || step === "apply"
      ? optionalClosed(input, "installMode", UPDATE_INSTALL_MODES)
      : {}),
    ...(step === "install" && outcome === "skipped"
      ? { skipReason: closedCategory(property(input, "skipReason"), UPDATE_SKIP_REASONS) }
      : {}),
    // What a download transferred and how: only a download's own outcome carries them.
    ...(step !== "download"
      ? {}
      : {
          ...optionalClosed(input, "downloadMode", DOWNLOAD_MODES),
          ...optionalBucket(input, "downloadedBytes", "downloadSizeBucket", downloadSizeBucket),
          ...optionalBucket(input, "bytesPerSecond", "throughputBucket", throughputBucket),
          ...(outcome === "completed" || outcome === "failed"
            ? {
                ...optionalClosed(input, "downloadElapsedBucket", STAGE_BUCKETS),
                ...optionalClosed(input, "progressPattern", PROGRESS_PATTERNS),
                ...(property(input, "progressPattern") === "no-reports"
                  ? {}
                  : {
                      ...optionalClosed(input, "firstProgressBucket", STAGE_BUCKETS),
                      ...optionalClosed(input, "longestProgressGapBucket", STAGE_BUCKETS),
                      ...optionalClosed(input, "progressToEndBucket", STAGE_BUCKETS),
                    }),
              }
            : {}),
        }),
  };
}

function updateSummaryProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  const status = closedCategory(property(input, "status"), UPDATE_STATUSES);
  const lastCheckAgeMs = property(input, "lastCheckAgeMs");
  return {
    reason: closedCategory(property(input, "reason"), ["launch", "change", "daily"]),
    status,
    channel: closedCategory(property(input, "channel"), ["latest", "beta", "nightly"]),
    behind: closedCategory(property(input, "behind"), ["yes", "no", "unknown"]),
    stageAgeBucket: updateAgeBucket(property(input, "stageAgeMs")),
    lastCheckAgeBucket: lastCheckAgeMs === undefined ? "never" : updateAgeBucket(lastCheckAgeMs),
    droppedFactsBucket: countBucket(property(input, "droppedFactCount") ?? 0),
    ...(status === "error"
      ? {
          errorContext: closedCategory(property(input, "errorContext"), [
            "check",
            "download",
            "install",
          ]),
        }
      : {}),
    ...(status === "downloading"
      ? {
          progressBucket: percentBucket(property(input, "downloadPercent")),
          sinceProgressBucket: updateAgeBucket(property(input, "sinceProgressMs")),
        }
      : {}),
    ...(status === "downloaded"
      ? { readyAgeBucket: updateAgeBucket(property(input, "readyAgeMs")) }
      : {}),
    ...(status === "disabled"
      ? {
          disabledClass: closedCategory(property(input, "disabledClass"), UPDATE_DISABLED_CLASSES),
        }
      : {}),
  };
}

/**
 * Steps the desktop computes before it journals a time; nothing finer is accepted. They roughly
 * double up to a minute; above it they are minutes, where a slow Windows launch or install lands.
 */
const STAGE_BUCKETS = [
  "under-2s",
  "2-4s",
  "4-8s",
  "8-15s",
  "15-30s",
  "30-60s",
  "1-3m",
  "3-10m",
  "over-10m",
];
/** Builds before revision 12 journaled `over-60s`, and a pending fact outlives an update. */
const STARTUP_BUCKETS = [...STAGE_BUCKETS, "over-60s"];
const LAUNCH_KINDS = ["first-after-install", "first-after-update", "later"];

/** A startup stage that happened is a bucket; one that did not stays absent. */
function startupStage(input: Readonly<Record<string, unknown>>, key: string) {
  const value = property(input, key);
  return value === undefined ? {} : { [key]: closedCategory(value, STARTUP_BUCKETS) };
}

function startupTimingProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  return {
    launchKind: closedCategory(property(input, "launchKind"), LAUNCH_KINDS),
    platform: closedCategory(property(input, "platform"), [...PLATFORM_VALUES]),
    architecture: closedCategory(property(input, "architecture"), [...ARCHITECTURE_VALUES]),
    uiReadyBucket: closedCategory(property(input, "uiReadyBucket"), STARTUP_BUCKETS),
    ...startupStage(input, "backendReadyBucket"),
    ...startupStage(input, "shellBucket"),
    ...startupStage(input, "backendWaitBucket"),
    ...startupStage(input, "restoreBucket"),
    ...startupStage(input, "windowShownBucket"),
    ...optionalClosed(input, "windowToReadyBucket", STAGE_BUCKETS),
    ...optionalClosed(input, "restartReadyBucket", STAGE_BUCKETS),
    projectRestored: normalizedBoolean(property(input, "projectRestored")),
  };
}

/** What the Windows installer timed, read by the next app launch; a time in doubt is absent. */
function installTimingProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  const installKind = closedCategory(property(input, "installKind"), ["fresh", "update"]);
  return {
    platform: closedCategory(property(input, "platform"), [...PLATFORM_VALUES]),
    architecture: closedCategory(property(input, "architecture"), [...ARCHITECTURE_VALUES]),
    installKind,
    ...optionalClosed(input, "installerRunBucket", STAGE_BUCKETS),
    ...(installKind === "update"
      ? optionalClosed(input, "restartToInstallerBucket", STAGE_BUCKETS)
      : {}),
    ...optionalClosed(input, "installerToLaunchBucket", STAGE_BUCKETS),
  };
}

// Windowless time: minutes after a window closes up to days left running in the background.
const BACKGROUND_TIME_BUCKETS = [
  "under-1m",
  "1-10m",
  "10-60m",
  "1-6h",
  "6-24h",
  "1-3d",
  "3-7d",
  "over-7d",
];
const BACKGROUND_SET_BY = ["default", "person"];
const BACKGROUND_RETURN_VIA = ["tray", "dock", "second-launch", "other"];
/** Each kind with the `via` values it can carry; a kind not listed carries none. */
const BACKGROUND_EVENT_VIA: Readonly<Record<string, ReadonlyArray<string>>> = {
  "window-returned": BACKGROUND_RETURN_VIA,
  "window-not-shown": BACKGROUND_RETURN_VIA,
  quit: ["tray", "other"],
};
const BACKGROUND_EVENT_KINDS = [
  ...Object.keys(BACKGROUND_EVENT_VIA),
  "tray-failed",
  "splash-fallback",
  "backend-restarted",
  "setting-changed",
];

function backgroundSummaryProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  const reason = closedCategory(property(input, "reason"), ["launch", "daily", "quit"]);
  return {
    reason,
    platform: closedCategory(property(input, "platform"), [...PLATFORM_VALUES]),
    enabled: normalizedBoolean(property(input, "enabled")),
    setBy: closedCategory(property(input, "setBy"), BACKGROUND_SET_BY),
    ...(reason === "daily" || reason === "quit"
      ? {
          windowlessCount: countOrZero(property(input, "windowlessCount")),
          windowlessTimeBucket: closedCategory(
            property(input, "windowlessTimeBucket"),
            BACKGROUND_TIME_BUCKETS,
          ),
        }
      : {}),
  };
}

function backgroundEventProperties(input: Readonly<Record<string, unknown>>) {
  closedEvent(input);
  const kind = closedCategory(property(input, "kind"), BACKGROUND_EVENT_KINDS);
  const via = BACKGROUND_EVENT_VIA[kind];
  return {
    kind,
    platform: closedCategory(property(input, "platform"), [...PLATFORM_VALUES]),
    ...(via === undefined ? {} : { via: closedCategory(property(input, "via"), via) }),
    // `prompt` is a free-text key the wire contract refuses, so the field is `quitPrompt`.
    ...(kind === "quit"
      ? {
          quitPrompt: closedCategory(property(input, "quitPrompt"), [
            "none",
            "confirmed",
            "cancelled",
          ]),
        }
      : {}),
    ...(kind === "tray-failed"
      ? { reason: closedCategory(property(input, "reason"), ["no-icon", "error"]) }
      : {}),
    ...(kind === "setting-changed"
      ? {
          enabled: normalizedBoolean(property(input, "enabled")),
          previousSetBy: closedCategory(property(input, "previousSetBy"), BACKGROUND_SET_BY),
        }
      : {}),
    ...(via === undefined
      ? {}
      : optionalClosed(input, "windowlessBucket", BACKGROUND_TIME_BUCKETS)),
  };
}

/** Every holder of a sign-in or secret, so lifetimes and repairs compare across them. */
const CREDENTIAL_KINDS = [
  "provider",
  "connector",
  "website",
  "university",
  "api_key",
  "source_control",
  "dictation",
];
/** What noticed that a credential stopped working. */
const CREDENTIAL_DETECTORS = [
  "turn_failure",
  "status_probe",
  "page",
  "account_check",
  "renewal",
  "scheduled_check",
  "connector_call",
  "session_check",
];
const CREDENTIAL_STATES = [
  "expired",
  "revoked",
  "needs_2fa",
  "wrong_account",
  "plan",
  "policy",
  "invalid",
  "signed_out",
  "rejected",
  "limited",
  "unknown",
];
const CREDENTIAL_RESTORED_VIA = ["person", "agent", "renewal", "provider", "unknown"];
const CREDENTIAL_INVENTORY_STATUSES = ["working", "broken"];
const CREDENTIAL_SURFACES = [
  "composer",
  "accounts",
  "needs_you",
  "notification",
  "connector_card",
  "provider_settings",
  "browser",
];
const CREDENTIAL_REPAIR_ACTIONS = ["reconnect", "opened", "dismissed", "ignored"];
const CREDENTIAL_ACTION_OUTCOMES = ["ok", "error", "cancelled"];
const CREDENTIAL_RENEWAL_TRIGGERS = ["tab_autofill", "agent", "scheduled", "background", "person"];
const CREDENTIAL_RENEWAL_OUTCOMES = [
  "ok",
  "wrong_password",
  "needs_2fa",
  "code_rejected",
  "locked",
  "site_changed",
  "blocked_by_policy",
  "limited",
  "unreachable",
  "failed",
];
/** Where a renewal that ended `failed` stopped: the step the sign-in could not pass. */
const CREDENTIAL_RENEWAL_STOPS = [
  "captcha",
  "needs_person",
  "managed_device",
  "network_limited",
  "off_site",
  "choose_account",
  "unconfirmed",
  "missing_details",
  "password_returned",
  "password_sent_once",
  "too_many_steps",
  "wrong_account",
  "cancelled",
  "could_not_notify",
  "signed_out_here",
  "browser_error",
  "other",
];
const CREDENTIAL_TWO_FACTOR = [
  "totp",
  "messages",
  "whatsapp",
  "mail",
  "push",
  "passkey",
  "code",
  "none",
];
const CREDENTIAL_NEEDS_YOU_REASONS = [
  "sign_in",
  "code",
  "approval",
  "secret",
  "profile",
  "renewal",
  "other",
];
const CREDENTIAL_RAISERS = ["scheduled_task", "agent", "renewal", "person", "connector", "unknown"];
const CREDENTIAL_NEEDS_YOU_OUTCOMES = ["raised", "answered", "dismissed", "abandoned", "expired"];
const CREDENTIAL_CHECK_OUTCOMES = ["pass", "fail", "error", "skipped"];
const CREDENTIAL_CHECK_VERDICTS = [
  "worked",
  "signed_out",
  "not_allowed",
  "unreachable",
  "awaits_person",
  "unreadable",
  "internal_error",
];
const CREDENTIAL_RESUME_OUTCOMES = ["ran", "busy", "refused", "dropped"];
const CREDENTIAL_TRANSFER_STAGES = ["sent", "applied", "rejected", "ended"];
const CREDENTIAL_KEY_ACTIONS = ["delivered", "refused", "replaced_in_use", "linked"];
const CREDENTIAL_KEY_DELIVERY = ["env", "file", "header"];
const CREDENTIAL_KEY_REASONS = [
  "denied",
  "not_found",
  "invalid_input",
  "unavailable",
  "conflict",
  "unsupported",
  "service_refused",
  "other_use",
];
const CREDENTIAL_TRANSFER_REASONS = [
  // A receiving computer refused copies.
  "denied",
  "cap",
  "blocked",
  "failed",
  "unavailable",
  // A sender's copies ended.
  "withdrawn",
  "forgotten",
  "expired",
  "revoked",
  "replaced",
];
/** Scient's own title and commit-message generators, by kind. */
const CREDENTIAL_TEXT_GENERATORS = ["openaiCompatible", "anthropic"];
const CREDENTIAL_DICTATION_ENGINES = ["compatible", "openai", "xai", "openrouter"];
const CREDENTIAL_FORGES = [
  "github",
  "gitlab",
  "bitbucket",
  "azure-devops",
  "forgejo",
  "gitcafe",
  "cursor-origin",
  "tanstack-source",
];
// An MCP Registry or Scient catalog name: a reverse-DNS namespace, then the server's name.
const CONNECTOR_NAME_PATTERN =
  /^(?=.{1,128}$)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+\/[A-Za-z0-9][A-Za-z0-9._-]*$/u;
// A DNS name, as the browser events allow it; local and non-web pages are named as such.
const SITE_HOST_LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const SITE_HOST_PATTERN = new RegExp(
  `^(?=.{1,253}$)(?:${SITE_HOST_LABEL}\\.)+${SITE_HOST_LABEL}$`,
  "u",
);
const SITE_NAMES = ["local", "file", "internal", "ip"];
const IPV4_HOST_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const IPV6_HOST_PATTERN = /^\[[0-9a-f:.]{2,45}\]$/u;
// The same private ranges `browserSite` names `local`, carrier-grade NAT included.
const PRIVATE_IPV4_PATTERN =
  /^(?:0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u;
const PRIVATE_IPV6_PATTERN = /^\[(?:::1?|f[cd][0-9a-f]{0,2}:|fe[89ab][0-9a-f]?:)/u;

const LOCAL_SITE_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

/**
 * A site as account events send it: a host name under a public suffix, or `local`, `file`,
 * `internal` or `ip`, folded as `browserSite` folds them: a numeric address by its range, a name
 * with no public suffix (`server.corp`, `john.smith`) as `local`. Anything else is left out.
 */
/** A host as the browser events send it: a public DNS name, else `local` or `ip`; else nothing. */
function publicHost(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const host = value.toLowerCase().replace(/\.$/u, "");
  if (SITE_NAMES.includes(host)) return host;
  if (IPV4_HOST_PATTERN.test(host)) return PRIVATE_IPV4_PATTERN.test(host) ? "local" : "ip";
  if (IPV6_HOST_PATTERN.test(host)) return PRIVATE_IPV6_PATTERN.test(host) ? "local" : "ip";
  if (!SITE_HOST_PATTERN.test(host)) return undefined;
  return LOCAL_SITE_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    parseDomain(host).isIcann !== true
    ? "local"
    : host;
}

function siteProperty(input: Readonly<Record<string, unknown>>): { site?: string } {
  const site = publicHost(property(input, "site"));
  return site === undefined ? {} : { site };
}

/** Names of what people add: connectors, their servers, plugins and their marketplaces. */
const EXTENSION_NAME_KEYS = [
  "connector",
  "extensionName",
  "connectorServer",
  "mcpServer",
  "plugin",
  "marketplace",
];

/** An extension as the wire names it: every name through `guardedText`, and a public host. */
function extensionIdentity(input: Readonly<Record<string, unknown>>): Record<string, string> {
  const connectorHost = publicHost(property(input, "connectorHost"));
  return {
    ...(connectorHost === undefined ? {} : { connectorHost }),
    ...guardedNames(input, EXTENSION_NAME_KEYS),
  };
}

/** Extensions page and agent store actions: they name what they act on, so their fields close. */
const EXTENSION_FEATURE = /^(?:extensions|providers\.(?:plugin|store|skills))\./u;
const EXTENSION_FEATURE_SOURCES = ["registry", "catalog", "url", "plugin", "local", "local-bundle"];

function extensionFeatureProperties(
  input: Readonly<Record<string, unknown>>,
): NormalizedEvent["properties"] {
  closedEvent(input);
  return {
    feature: normalizedIdentifier(property(input, "feature"), "other"),
    surface: normalizedEnum(property(input, "surface"), CLIENT_SURFACES),
    ...optionalProperties(input, { variant: "identifier", durationMs: "count" }),
    ...optionalClosed(input, "outcome", ["ok", "error", "cancelled"]),
    ...optionalClosed(input, "connectorSource", EXTENSION_FEATURE_SOURCES),
    ...extensionIdentity(input),
    // The agent instance an action names is sent as before, as text like any other name.
    ...guardedNames(input, ["providerInstance"]),
  };
}

const EXTENSION_OWNERS: ReadonlyArray<string> = READINESS_PROVIDERS;
const EXTENSION_KINDS = ["connector", "plugin", "mcp_server", "skill"];
const PLUGIN_SOURCES = ["local", "remote", "unknown"];
const EXTENSION_SCOPES = [
  "user",
  "project",
  "local",
  "managed",
  "workspace",
  "global",
  "system",
  "app",
  "repo",
  "admin",
  "plugin",
];
const EXTENSION_STATUSES = [
  "connected",
  "needs-auth",
  "needs-credential",
  "failed",
  "pending",
  "disabled",
  "unknown",
];
const CONNECTOR_AUTH_TYPES = ["none", "oauth", "credential", "source-control"];
const LOCAL_CONNECTOR_KINDS = ["bundle", "command", "package", "import"];
const EXTENSION_CHANGES = [
  "added",
  "removed",
  "connected",
  "credential_replaced",
  "needs_sign_in",
  "needs_key",
  "enabled",
  "disabled",
];
const EXTENSION_OUTCOMES = ["ok", "error", "denied"];
const EXTENSION_FAILURE_CLASSES = [
  // A tool call: the proxy's own refusals, then how the exchange failed.
  "session_gone",
  "busy",
  "disabled",
  "unavailable",
  "needs-auth",
  "needs-credential",
  "failed",
  "lost",
  "rejected",
  "not_mcp",
  "http",
  "unanswered",
  // A sign-in that could not start.
  "not-found",
  "invalid-input",
  "unreachable",
  "not-an-mcp-server",
  "sign-in-failed",
  "registration-unsupported",
  "limit-reached",
  "state-unavailable",
  "unsupported",
  "provider-rejected",
];
const SIGN_IN_END_REASONS = [
  "connected",
  "expired_link",
  "removed",
  "denied",
  "no_code",
  "exchange_failed",
  "superseded",
  "save_failed",
  "service_error",
  "service_invalid_request",
  "service_unauthorized_client",
  "service_unsupported_response_type",
  "service_invalid_scope",
  "service_server_error",
  "service_temporarily_unavailable",
  "service_login_required",
  "service_consent_required",
  "service_interaction_required",
];
/**
 * An extension event: owner driver, the extension's guarded names (and a skill's description),
 * closed states, codes and counts. Anything else, a plugin's version among them, is dropped.
 */
function extensionProperties(
  input: Readonly<Record<string, unknown>>,
): NormalizedEvent["properties"] {
  closedEvent(input);
  return {
    owner: closedCategory(property(input, "owner"), EXTENSION_OWNERS),
    ...optionalClosed(input, "extensionKind", EXTENSION_KINDS),
    ...optionalClosed(input, "connectorSource", CONNECTOR_SOURCES),
    ...optionalClosed(input, "localKind", LOCAL_CONNECTOR_KINDS),
    ...optionalClosed(input, "pluginSource", PLUGIN_SOURCES),
    ...optionalClosed(input, "status", EXTENSION_STATUSES),
    ...optionalClosed(input, "previousStatus", EXTENSION_STATUSES),
    ...optionalClosed(input, "authType", CONNECTOR_AUTH_TYPES),
    ...optionalClosed(input, "change", EXTENSION_CHANGES),
    ...optionalClosed(input, "outcome", EXTENSION_OUTCOMES),
    ...optionalClosed(input, "failureClass", EXTENSION_FAILURE_CLASSES),
    ...optionalClosed(input, "reason", SIGN_IN_END_REASONS),
    ...optionalClosed(input, "scope", EXTENSION_SCOPES),
    ...optionalProperties(input, { enabled: "boolean", apps: "count", toolCount: "count" }),
    ...httpStatusProperty(input),
    ...extensionIdentity(input),
    ...guardedNames(input, ["providerInstance", "callerProviderInstance", "tool", "skillName"]),
    ...guardedNames(input, ["skillDescription"], MAX_DESCRIPTION_LENGTH),
  };
}

/**
 * Who a credential belongs to, from a closed list for its kind: an agent's driver, a generator's
 * or speech engine's kind, a forge, or a connector's public registry name. A website's owner is
 * its site. Anything else, a name the person chose above all, is left out.
 */
function credentialOwnerProperty(
  kind: string,
  owner: unknown,
  site: string | undefined,
): { credentialOwner?: string } {
  const listed = (allowed: ReadonlyArray<string>) =>
    typeof owner === "string" && allowed.includes(owner) ? { credentialOwner: owner } : {};
  switch (kind) {
    case "provider":
      return listed(READINESS_PROVIDERS);
    case "api_key":
      return listed([...READINESS_PROVIDERS, ...CREDENTIAL_TEXT_GENERATORS]);
    case "dictation":
      return listed(CREDENTIAL_DICTATION_ENGINES);
    case "source_control":
      return listed(CREDENTIAL_FORGES);
    case "connector":
      return typeof owner === "string" && CONNECTOR_NAME_PATTERN.test(owner)
        ? { credentialOwner: owner }
        : {};
    case "website":
    case "university":
      return site === undefined ? {} : { credentialOwner: site };
    default:
      return {};
  }
}

const CREDENTIAL_AGE_BUCKETS = [
  "under-5m",
  "5-30m",
  "30m-2h",
  "2-24h",
  "1-7d",
  "7-30d",
  "30-90d",
  "over-90d",
];

/** How long a credential has worked or waited: minutes to months, since sign-ins last that long. */
export function credentialAgeBucket(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value < 5 * 60_000) return "under-5m";
  if (value < 30 * 60_000) return "5-30m";
  if (value < 2 * 3_600_000) return "30m-2h";
  if (value < 86_400_000) return "2-24h";
  if (value < 7 * 86_400_000) return "1-7d";
  if (value < 30 * 86_400_000) return "7-30d";
  if (value < 90 * 86_400_000) return "30-90d";
  return "over-90d";
}

/**
 * One credential event. Every holder (agent sign-in, connector, website, university, API key,
 * Source Control, dictation) shares the kind, owner and site; times arrive in milliseconds and
 * leave as buckets. Only the fields set here are sent.
 */
function credentialProperties(
  name: string,
  input: Readonly<Record<string, unknown>>,
): Record<string, string | number | boolean> {
  closedEvent(input);
  const credentialKind = closedCategory(property(input, "credentialKind"), CREDENTIAL_KINDS);
  const site = siteProperty(input);
  const common = {
    credentialKind,
    // The inventory counts kinds, never owners or sites.
    ...(name === "credential.inventory"
      ? {}
      : {
          ...credentialOwnerProperty(credentialKind, property(input, "credentialOwner"), site.site),
          ...site,
        }),
  };
  const bucket = (key: string, as: string) => optionalBucket(input, key, as, credentialAgeBucket);
  switch (name) {
    case "credential.broke":
      return {
        ...common,
        detectedBy: closedCategory(property(input, "detectedBy"), CREDENTIAL_DETECTORS),
        state: closedCategory(property(input, "state"), CREDENTIAL_STATES),
        ...bucket("sinceSignInMs", "sinceSignInBucket"),
      };
    case "credential.restored":
      return {
        ...common,
        via: closedCategory(property(input, "via"), CREDENTIAL_RESTORED_VIA),
        ...bucket("sinceBrokeMs", "sinceBrokeBucket"),
      };
    case "credential.inventory":
      return {
        ...common,
        status: closedCategory(property(input, "status"), CREDENTIAL_INVENTORY_STATUSES),
        // Grouped on the computer, so the bucket arrives ready-made.
        ageBucket: closedCategory(property(input, "ageBucket"), CREDENTIAL_AGE_BUCKETS),
        count: countOrZero(property(input, "count")),
      };
    case "credential.repair":
      return {
        ...common,
        surface: closedCategory(property(input, "surface"), CREDENTIAL_SURFACES),
        action: closedCategory(property(input, "action"), CREDENTIAL_REPAIR_ACTIONS),
        ...optionalClosed(input, "outcome", CREDENTIAL_ACTION_OUTCOMES),
        ...bucket("sinceBrokeMs", "sinceBrokeBucket"),
      };
    case "credential.renewal":
      return {
        ...common,
        trigger: closedCategory(property(input, "trigger"), CREDENTIAL_RENEWAL_TRIGGERS),
        outcome: closedCategory(property(input, "outcome"), CREDENTIAL_RENEWAL_OUTCOMES),
        ...optionalClosed(input, "stopReason", CREDENTIAL_RENEWAL_STOPS),
        ...optionalClosed(input, "twoFactor", CREDENTIAL_TWO_FACTOR),
        ...(property(input, "hujiAutomatic") === true &&
        property(input, "trigger") === "background" &&
        property(input, "credentialKind") === "university"
          ? { hujiAutomatic: true }
          : {}),
        ...bucket("codeWaitMs", "codeWaitBucket"),
        ...optionalBucket(input, "codeWaitMs", "codeDelayBucket", durationBucket),
        ...whenPresent(input, "attemptsLastHour", (value) => ({
          attemptsBucket: countBucket(value),
        })),
        ...bucket("sinceSignInMs", "sinceSignInBucket"),
      };
    case "credential.needs_you":
      return {
        ...common,
        reason: closedCategory(property(input, "reason"), CREDENTIAL_NEEDS_YOU_REASONS),
        raisedBy: closedCategory(property(input, "raisedBy"), CREDENTIAL_RAISERS),
        outcome: closedCategory(property(input, "outcome"), CREDENTIAL_NEEDS_YOU_OUTCOMES),
        ...bucket("waitMs", "waitBucket"),
      };
    case "credential.check":
      return {
        ...common,
        outcome: closedCategory(property(input, "outcome"), CREDENTIAL_CHECK_OUTCOMES),
        verdict: closedCategory(property(input, "verdict"), CREDENTIAL_CHECK_VERDICTS),
        ...optionalProperties(input, { looked: "boolean", runProceeds: "boolean" }),
        ...bucket("sinceSignInMs", "sinceSignInBucket"),
      };
    case "credential.resumed":
      return {
        ...common,
        outcome: closedCategory(property(input, "outcome"), CREDENTIAL_RESUME_OUTCOMES),
        ...bucket("waitMs", "waitBucket"),
      };
    case "credential.transfer":
      return {
        ...common,
        stage: closedCategory(property(input, "stage"), CREDENTIAL_TRANSFER_STAGES),
        ...optionalClosed(input, "reason", CREDENTIAL_TRANSFER_REASONS),
        ...whenPresent(input, "siteCount", (value) => ({ siteCountBucket: countBucket(value) })),
        ...bucket("ageMs", "ageBucket"),
      };
    default:
      return {
        ...common,
        action: closedCategory(property(input, "action"), CREDENTIAL_KEY_ACTIONS),
        ...optionalClosed(input, "delivery", CREDENTIAL_KEY_DELIVERY),
        ...optionalClosed(input, "reason", CREDENTIAL_KEY_REASONS),
        ...whenPresent(input, "consumers", (value) => ({ consumersBucket: countBucket(value) })),
      };
  }
}

const HOUR_MS = 3_600_000;

/**
 * The time an event is sent with, in epoch ms. Startup and install timing share their session with
 * `app.session.started`, so an exact time would give the gap between them to the millisecond;
 * they are sent by the hour.
 */
export function exportedOccurredAtMs(name: string, occurredAtMs: number): number {
  return name === "app.startup.timing" || name === "app.install.timing"
    ? Math.floor(occurredAtMs / HOUR_MS) * HOUR_MS
    : occurredAtMs;
}

function turnTerminalStatus(value: unknown): string {
  if (value === "cancelled" || value === "interrupted") return "stopped";
  return normalizedEnum(value, new Set(["completed", "failed", "stopped"]), "other");
}

function normalizedInteractionMode(value: unknown): string {
  return value === "default" || value === "plan" ? value : "unknown";
}

function normalizedDecision(value: unknown): string {
  switch (value) {
    case "accept":
      return "approved";
    case "acceptForSession":
      return "approved-session";
    case "decline":
      return "denied";
    case "cancel":
      return "cancelled";
    default:
      return "unknown";
  }
}

// The UI sends these as categories it computed itself, never a path or title.
const WHATSAPP_ACTIONS = new Set([
  "whatsapp.link_started",
  "whatsapp.linked",
  "whatsapp.link_failed",
  "whatsapp.connection_failed",
  "whatsapp.reconnected",
  "whatsapp.enabled",
  "whatsapp.request",
  "whatsapp.reply",
  "whatsapp.reply_failed",
  "whatsapp.reply_unconfirmed",
]);

const VIEW_PROPERTIES = {
  "panel.viewed": ["category"],
  "settings.viewed": ["section"],
  "usage.viewed": ["metric", "window", "breakdown"],
  "usage.availability": ["state"],
  "feature.viewed": ["feature"],
} as const;

// The extensions a file tab reports. Any other extension is "other" and a name without one is
// "none", so an unusual extension can never identify a file or a person.
const FILE_TYPES: ReadonlySet<string> = new Set(
  [
    // Documents and writing
    "pdf md mdx markdown txt rtf doc docx odt pages epub html htm tex bib sty cls bbl typ rst org",
    // Slides and spreadsheets
    "ppt pptx odp key xls xlsx xlsm ods numbers csv tsv",
    // Structured text and configuration
    "json jsonl ndjson yaml yml toml xml ini cfg conf log lock diff patch",
    // Scientific and statistical data
    "parquet feather arrow h5 hdf5 nc mat npy npz pkl rds rdata rda dta sav sas7bdat sqlite sqlite3 db duckdb",
    "fits fit edf bdf nii dcm mzml fasta fa fastq fq bam sam vcf bed gff gtf pdb cif mol mol2 sdf xyz",
    "geojson shp kml gpx",
    // Code and notebooks
    "py ipynb r rmd qmd jl m mlx stan do sas sql js mjs cjs ts tsx jsx java c h cpp cc hpp cs go rs swift kt rb php",
    "sh bash zsh ps1 lua scala f f90 cu css scss vue svelte dart hs ex pl",
    // Images, video and audio
    "png jpg jpeg gif webp svg bmp tif tiff heic avif ico mp4 mov webm mkv avi mp3 wav m4a ogg flac",
    // Diagrams, archives and fonts
    "mmd mermaid drawio excalidraw zip tar gz tgz 7z rar bz2 xz ttf otf woff woff2",
  ].flatMap((group) => group.split(" ")),
);

function normalizedFileType(value: unknown): string {
  if (typeof value !== "string") return "other";
  const type = value.toLowerCase();
  return type === "none" || FILE_TYPES.has(type) ? type : "other";
}

/** One normalized event; the fields keep the wire order. */
function event(
  name: string,
  privacyLevel: EventPrivacyLevel,
  priority: AnalyticsPriority,
  properties: NormalizedEvent["properties"],
): NormalizedEvent {
  return { name, privacyLevel, priority, properties };
}

/**
 * Converts inherited T3 analytics calls into Scient's bounded wire contract.
 * Unknown events are deliberately ignored until they receive a registered
 * Scient event definition.
 */
function normalizeEvent(
  name: string,
  rawProperties: Readonly<Record<string, unknown>> | undefined,
  context: NormalizationContext,
): NormalizedEvent | null {
  const input = rawProperties ?? {};
  // Read without marking it: events that do not report a provider pass it through unchanged.
  const provider = normalizedProvider(
    Object.hasOwn(input, "provider") ? input.provider : undefined,
  );

  const feature = input.feature;
  if (name === "feature.used" && feature === "accounts.code_attempt") {
    closedEvent(input);
    const read = ["found", "timeout", "unavailable", "empty"];
    return event(name, "product", "summary", {
      feature,
      trigger: closedCategory(input.trigger, [...CREDENTIAL_RENEWAL_TRIGGERS, "manual_tab"]),
      outcome: closedCategory(input.outcome, [
        "signed_in",
        "passed_step",
        "rejected",
        "needs_user",
        "unconfirmed",
        "cancelled",
        "error",
      ]),
      match: closedCategory(input.match, ["unchecked", "none", "multiple", "single", "automatic"]),
      entry: closedCategory(input.entry, [
        "none",
        "automatic",
        "selected",
        "provided",
        "authenticator",
      ]),
      source: closedCategory(input.source, [
        "none",
        "messages",
        "whatsapp",
        "mail",
        "outlook",
        "other",
      ]),
      retried: input.retried === true,
      ...optionalClosed(input, "messagesRead", read),
      ...optionalClosed(input, "mailRead", read),
      ...optionalClosed(input, "outlookRead", read),
      ...optionalClosed(input, "whatsappRead", read),
      ...optionalBucket(input, "matchMs", "matchBucket", durationBucket),
      ...optionalBucket(input, "offerMs", "offerBucket", durationBucket),
      ...optionalBucket(input, "entryMs", "entryBucket", durationBucket),
      ...optionalBucket(input, "durationMs", "durationBucket", durationBucket),
    });
  }
  // Older clients may still emit these events. A successful protected offer alone can
  // reveal that an owner keeps a sensitive item, even without its label or value.
  if (
    name === "feature.used" &&
    ((feature === "accounts.autofill" && input.kind === "protected") ||
      (feature === "accounts.detail_lookup" &&
        (input.result === "manual" || input.basis === "manual")))
  )
    return null;
  // Never pass through page text, field labels, detail contents or identifiers.
  if (
    name === "feature.used" &&
    (feature === "accounts.personal_details" || feature === "accounts.detail_lookup")
  ) {
    closedEvent(input);
    return event(name, "product", "summary", {
      feature,
      variant: closedCategory(
        input.variant,
        feature === "accounts.personal_details"
          ? ["list", "save", "show", "remove", "insert", "remember", "release", "suggest"]
          : ["field", "query", "chosen", "browse"],
      ),
      outcome: closedCategory(input.outcome, ["ok", "error", "cancelled"]),
      ...optionalBucket(input, "durationMs", "durationBucket", durationBucket),
      ...(input.outcome === "error"
        ? {
            failureClass: closedCategory(input.failureClass, [
              "denied",
              "unavailable",
              "invalid-input",
              "conflict",
              "not-found",
              "locked",
              "storage",
              "unknown",
            ]),
          }
        : {}),
      ...(feature === "accounts.detail_lookup" && input.outcome === "ok"
        ? {
            result: closedCategory(input.result, ["manual", "none", "unique", "ambiguous"]),
            basis: closedCategory(input.basis, [
              "remembered",
              "purpose",
              "account",
              "type",
              "profile",
              "task",
              "site",
              "manual",
              "none",
              "none_shared_here",
              "purpose_mismatch",
              "unsupported",
            ]),
          }
        : {}),
    });
  }
  if (name === "feature.used" && feature === "accounts.autofill") {
    closedEvent(input);
    return event(name, "product", "summary", {
      feature,
      browserPlatform: closedCategory(input.browserPlatform, ["macos", "windows", "linux"]),
      stage: closedCategory(input.stage, [
        "detected",
        "offered",
        "no_match",
        "dismissed",
        "selected",
        "confirmed",
        "cancelled",
        "filled",
        "failed",
        "edited",
        "remembered",
      ]),
      kind: closedCategory(input.kind, ["phone", "name", "email", "text", "address", "protected"]),
      basis: closedCategory(input.basis, [
        "remembered",
        "purpose",
        "account",
        "type",
        "profile",
        "task",
        "site",
        "ambiguous",
        "conflict",
      ]),
      choices: closedCategory(input.choices, ["one", "two", "many"]),
      position: closedCategory(input.position, ["first", "other"]),
      required: input.required === true,
      ...(input.chosenBasis !== undefined
        ? {
            chosenBasis: closedCategory(input.chosenBasis, [
              "remembered",
              "purpose",
              "account",
              "type",
              "profile",
              "task",
              "site",
              "conflict",
            ]),
          }
        : {}),
      outcome: closedCategory(input.outcome, [
        "stale",
        "invalid",
        "changed",
        "vault",
        "bridge",
        "recording",
        "timeout",
        "preference",
        "release",
        "hidden",
        "expired",
        "unknown",
      ]),
      speed: closedCategory(input.speed, ["fast", "normal", "slow"]),
    });
  }
  if (name === "feature.used" && feature === "accounts.huji_profile") {
    closedEvent(input);
    return event(name, "product", "summary", {
      feature,
      outcome: closedCategory(input.outcome, ["ok", "error", "cancelled"]),
      ...optionalProperties(input, { durationMs: "count" }),
    });
  }
  // No open fields on authenticator setup events, even if a caller passes an entire response.
  if (
    name === "feature.used" &&
    (feature === "accounts.huji_setup" || feature === "accounts.huji_trial")
  ) {
    closedEvent(input);
    const variant = closedCategory(input.variant, ["guided", "import"]);
    if (feature === "accounts.huji_setup")
      return event(name, "product", "summary", {
        feature,
        variant,
        browserPlatform: closedCategory(input.browserPlatform, ["macos", "windows", "linux"]),
        stage: closedCategory(input.stage, [
          "started",
          "opening",
          "unavailable",
          "no_result",
          "closed",
          "captured",
          "manual_pin",
          "sample_required",
          "invalid_image",
          "multiple_entries",
          "ready",
        ]),
        ...(variant === "guided" &&
        (input.stage === "captured" ||
          input.stage === "manual_pin" ||
          input.stage === "sample_required") &&
        input.reveal !== undefined
          ? { reveal: closedCategory(input.reveal, ["requested", "prompted", "visible"]) }
          : {}),
        ...(input.stage === "closed" && input.closedAt !== undefined
          ? {
              closedAt: closedCategory(input.closedAt, [
                "starting",
                "details",
                "verification",
                "reveal",
                "capture",
                "loading",
                "internal",
                "page_issue",
                "manual_pin",
              ]),
            }
          : {}),
      });
    return event(name, "product", "summary", {
      feature,
      variant,
      outcome: closedCategory(input.outcome, ["ok", "cancelled", "error"]),
      stage: closedCategory(input.stage, [
        "prepare",
        "sample_required",
        "sample_mismatch",
        "preflight",
        "form",
        "interaction",
        "loading",
        "redirect",
        "limited",
        "dispatch",
        "checking",
        "conflict",
        "open_timeout",
        "timeout",
        "refused",
        "form_returned",
        "unconfirmed",
        "saving",
        "saved",
      ]),
      ...optionalProperties(input, { durationMs: "count" }),
      ...(input.browser === undefined
        ? {}
        : { browser: closedCategory(input.browser, ["desktop", "managed"]) }),
      ...(input.browserState === undefined
        ? {}
        : {
            browserState: closedCategory(input.browserState, [
              "ready",
              "installed",
              "downloading",
              "unpacking",
              "unsupported",
              "failed",
            ]),
          }),
      ...(input.reached === undefined
        ? {}
        : {
            reached: closedCategory(input.reached, [
              "prepare",
              "open",
              "navigation",
              "form",
              "submit",
            ]),
          }),
      ...(input.purpose === undefined
        ? {}
        : { purpose: closedCategory(input.purpose, ["first", "replacement"]) }),
      ...(typeof input.retry === "boolean" ? { retry: input.retry } : {}),
      timing: closedCategory(input.timing, ["explicit", "sample", "default"]),
      interval: input.interval === 30 || input.interval === 60 ? input.interval : "unknown",
      response: closedCategory(input.response, ["none", "form", "challenge", "refusal", "other"]),
      ...(typeof input.refusalBefore === "boolean" ? { refusalBefore: input.refusalBefore } : {}),
      navigation: closedCategory(input.navigation, ["same", "changed"]),
    });
  }

  // WhatsApp has a closed product schema. Consume every key to prevent
  // the inherited open-field fallback from copying any conversation data.
  if (
    (name === "feature.used" || name === "feature.viewed") &&
    typeof feature === "string" &&
    feature.startsWith("whatsapp.")
  ) {
    for (const key of Object.keys(input)) readKeys?.add(key);
    if (name === "feature.viewed")
      return feature === "whatsapp.setup" ? event(name, "product", "summary", { feature }) : null;
    if (!WHATSAPP_ACTIONS.has(feature)) return null;
    return event(name, "product", "summary", {
      feature,
      ...(input.variant === "direct" || input.variant === "group"
        ? { variant: input.variant }
        : {}),
      ...(feature === "whatsapp.reply" ? optionalProperties(input, { durationMs: "count" }) : {}),
      // A reconnect says how long the connection had been down, as other recoveries do.
      ...(feature === "whatsapp.reconnected"
        ? optionalBucket(input, "sinceBrokeMs", "sinceBrokeBucket", credentialAgeBucket)
        : {}),
    });
  }

  switch (name) {
    case "app.health":
      return event(name, "essential", "critical", {
        component: normalizedEnum(property(input, "component"), HEALTH_COMPONENTS),
        operation: normalizedEnum(property(input, "operation"), HEALTH_OPERATIONS),
        outcome: normalizedEnum(property(input, "outcome"), HEALTH_OUTCOMES),
        failureClass: normalizedEnum(property(input, "failureClass"), FAILURE_CLASSES),
        durationBucket: durationBucket(property(input, "durationMs")),
        // How a process ended: macOS exit code 5 (SIGTRAP) is a Chromium CHECK, not memory.
        ...optionalProperties(input, { exitReason: PROCESS_EXIT_REASONS }),
        ...(Number.isSafeInteger(property(input, "exitCode"))
          ? { exitCode: property(input, "exitCode") as number }
          : {}),
      });
    case "app.diagnostics":
      return event(name, "diagnostic", "summary", {
        queuedCountBucket: countBucket(property(input, "queuedCount")),
        droppedCountBucket: countBucket(property(input, "droppedCount")),
        retryCountBucket: countBucket(property(input, "retryCount")),
        oldestEventAgeBucket: ageBucket(property(input, "oldestEventAgeMs")),
        deliveryClass: normalizedEnum(property(input, "deliveryClass"), DELIVERY_CLASSES),
      });
    case "provider.discovered":
      return event(name, "product", "summary", {
        provider,
        runtimeSource: normalizedEnum(property(input, "source"), RUNTIME_SOURCES),
        state: normalizedEnum(property(input, "state"), PROVIDER_STATES),
      });
    case "provider.installation.observed":
      return event(name, "product", "summary", {
        provider,
        installed: normalizedBoolean(property(input, "installed")),
      });
    case "provider.installation.changed":
      return event(name, "product", "core", {
        provider,
        fromInstalled: normalizedBoolean(property(input, "fromInstalled")),
        toInstalled: normalizedBoolean(property(input, "toInstalled")),
      });
    case "provider.readiness.observed": {
      closedEvent(input);
      const state = closedCategory(property(input, "state"), ["ready", "warning", "error"]);
      const failure = property(input, "checkFailure");
      return event(name, "product", "core", {
        provider: closedCategory(property(input, "provider"), READINESS_PROVIDERS),
        state,
        runtimeSource: closedCategory(property(input, "runtimeSource"), [...RUNTIME_SOURCES]),
        ...(typeof failure === "string" &&
        STATUS_CHECK_FAILURES.has(failure) &&
        (state === "error" || state === "warning")
          ? { checkFailure: failure }
          : {}),
      });
    }
    case "provider.readiness.changed":
      return event(name, "product", "core", {
        provider,
        from: normalizedEnum(property(input, "from"), PROVIDER_STATES),
        to: normalizedEnum(property(input, "to"), PROVIDER_STATES),
        ...whenPresent(input, "checkFailure", (value) => ({
          checkFailure: normalizedEnum(value, STATUS_CHECK_FAILURES),
        })),
        // Back to ready: how long it had been in warning or error.
        ...optionalBucket(input, "sinceBrokeMs", "sinceBrokeBucket", credentialAgeBucket),
      });
    case "provider.runtime.source.changed":
      return event(name, "product", "core", {
        provider,
        from: normalizedEnum(property(input, "from"), RUNTIME_SOURCES),
        to: normalizedEnum(property(input, "to"), RUNTIME_SOURCES),
      });
    case "provider.lifecycle.started":
    case "provider.lifecycle.completed":
    case "provider.lifecycle.failed":
    case "provider.lifecycle.cancelled": {
      const failed = name === "provider.lifecycle.failed";
      // Read on every lifecycle event so a stray value never passes through on the others.
      const failureClass = normalizedEnum(property(input, "failureClass"), FAILURE_CLASSES);
      const failureDetails = optionalProperties(input, {
        failedCheck: LIFECYCLE_FAILED_CHECKS,
        failureReason: SIGN_IN_FAILURE_REASONS,
      });
      const signInPage = optionalProperties(input, { signInPage: SIGN_IN_PAGES });
      return event(name, failed ? "essential" : "product", failed ? "critical" : "core", {
        provider,
        action: normalizedEnum(property(input, "action"), LIFECYCLE_ACTIONS),
        runtimeSource: normalizedEnum(property(input, "source"), RUNTIME_SOURCES),
        stage: normalizedEnum(property(input, "stage"), LIFECYCLE_STAGES),
        ...(failed ? { failureClass } : {}),
        durationBucket: durationBucket(property(input, "durationMs")),
        trigger: normalizedEnum(property(input, "trigger"), LIFECYCLE_TRIGGERS, "user"),
        ...optionalProperties(input, {
          attempt: "count",
          downloadSource: DOWNLOAD_SOURCES,
          sourceKind: DOWNLOAD_SOURCE_KINDS,
          downloadVariant: DOWNLOAD_VARIANTS,
          downloadAttempts: "count",
          networkKind: DOWNLOAD_NETWORK_KINDS,
          compressedFailure: FAILURE_CLASSES,
        }),
        ...(failed ? failureDetails : {}),
        // Every sign-in end says which page it waited on, so outcomes compare by page.
        ...(name === "provider.lifecycle.started" ? {} : signInPage),
        // A sign-in's start and end share its ref; `first` means no account had signed in before.
        ...optionalClosed(input, "signInKind", ["first", "reconnect"]),
        ...whenPresent(input, "attemptRef", (value) =>
          typeof value === "string" && /^[0-9a-f]{16}$/u.test(value) ? { attemptRef: value } : {},
        ),
        ...whenPresent(input, "resumedBytes", (value) => ({ resumedBucket: byteBucket(value) })),
        ...whenPresent(input, "progressPercent", (value) => ({
          progressBucket: percentBucket(value),
        })),
        ...whenPresent(input, "bytesPerSecond", (value) => ({
          throughputBucket: throughputBucket(value),
        })),
      });
    }
    case "provider.runtime.first_pick":
      return event(name, "product", "core", {
        provider,
        state: normalizedEnum(property(input, "state"), FIRST_PICK_STATES),
        ...whenPresent(input, "percent", (value) => ({ percentBucket: percentBucket(value) })),
      });
    case "scient.operation.started":
    case "scient.operation.completed":
    case "scient.operation.failed":
    case "scient.operation.cancelled":
    case "scient.operation.skipped":
      return event(
        name,
        name === "scient.operation.failed" ? "essential" : "product",
        name === "scient.operation.failed" ? "critical" : "core",
        {
          operationKind: normalizedEnum(property(input, "operationKind"), OPERATION_KINDS, "other"),
          trigger: normalizedEnum(property(input, "trigger"), TRIGGERS, "other"),
          durationBucket: durationBucket(property(input, "durationMs")),
          failureClass: normalizedEnum(property(input, "failureClass"), FAILURE_CLASSES),
          reviewRequired: normalizedBoolean(property(input, "reviewRequired")),
          ...captureProperties(input, name !== "scient.operation.started"),
          ...(name === "scient.operation.started" ? {} : attributionProperties(input)),
          ...optionalProperties(input, {
            actor: COMPUTE_ACTORS,
            entry: COMPUTE_ENTRIES,
            runtimeSource: COMPUTE_RUNTIME_SOURCES,
          }),
          ...computeOperationProperties(input),
          // A completion after failures of the same document: how long and how many tries.
          ...operationRecovery(name, input),
          ...texErrorClassProperty(name, input),
        },
      );
    case "compute.session.ended":
      // A session that was ready and ended: stopped, reclaimed, or lost and why.
      closedEvent(input);
      return event(name, "product", "core", {
        endReason: closedCategory(property(input, "endReason"), [...COMPUTE_SESSION_END_REASONS]),
        durationBucket: durationBucket(property(input, "durationMs")),
        ...optionalProperties(input, {
          actor: COMPUTE_ACTORS,
          runtimeSource: COMPUTE_RUNTIME_SOURCES,
          recovered: "boolean",
        }),
        ...attributionProperties(input),
        ...computeOperationProperties(input),
      });
    case "provider.commands.observed":
      return event(name, "product", "summary", {
        provider,
        modelKey: modelKey(property(input, "model")),
        commandCategory: closedCategory(property(input, "commandCategory"), COMMAND_CATEGORIES),
        commandCount: countOrZero(property(input, "commandCount")),
        failedCount: countOrZero(property(input, "failedCount")),
        ...optionalProperties(input, { stoppedCount: "count" }),
      });
    case "app.update.outcome": {
      const properties = updateOutcomeProperties(input);
      return event(
        name,
        "essential",
        properties.step === "install" || properties.step === "apply" ? "critical" : "core",
        properties,
      );
    }
    case "app.update.summary":
      return event(name, "essential", "summary", updateSummaryProperties(input));
    case "app.startup.timing":
      return event(name, "essential", "core", startupTimingProperties(input));
    case "app.install.timing":
      return event(name, "essential", "core", installTimingProperties(input));
    case "app.background.summary":
      return event(name, "essential", "summary", backgroundSummaryProperties(input));
    case "app.background.event":
      return event(name, "essential", "core", backgroundEventProperties(input));
    case "app.session.started":
      return event(name, "essential", "critical", {
        appVersion: context.appVersion,
        buildChannel: context.buildChannel,
        platform: normalizedEnum(property(input, "platform"), PLATFORM_VALUES, "other"),
        architecture: normalizedEnum(property(input, "architecture"), ARCHITECTURE_VALUES, "other"),
      });
    case "app.session.ended":
      return event(name, "essential", "critical", {
        durationBucket: durationBucket(property(input, "durationMs")),
        shutdownClass: normalizedEnum(property(input, "shutdownClass"), SHUTDOWN_CLASSES),
      });
    case "server.boot.heartbeat":
      return event(name, "essential", "summary", {
        appVersion: context.appVersion,
        buildChannel: context.buildChannel,
        ...optionalProperties(input, { threadCount: "count", projectCount: "count" }),
      });
    case "install.owner_observed": {
      const ownerId = property(input, "ownerId");
      const ownerSource = property(input, "ownerSource");
      // The id is already hashed; anything else must never leave the machine.
      if (
        typeof ownerId !== "string" ||
        !OWNER_ID_PATTERN.test(ownerId) ||
        typeof ownerSource !== "string" ||
        !OWNER_SOURCES.has(ownerSource)
      )
        return null;
      return event(name, "product", "summary", {
        ownerSource,
        ownerId,
        observedBy: normalizedEnum(property(input, "observedBy"), OWNER_OBSERVERS, "server"),
      });
    }
    case "install.account_observed": {
      const rawEmail = property(input, "email");
      const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : undefined;
      const plan = shortLabel(property(input, "plan"));
      const accountType = shortLabel(property(input, "accountType"));
      const endpoint = accountEndpointProperties(input);
      const accountEmail =
        email !== undefined && isAllowedAccountEmail(name, "email", email) ? email : undefined;
      if (accountEmail === undefined && plan === undefined && accountType === undefined)
        return null;
      return event(name, "product", "summary", {
        provider: normalizedProvider(property(input, "provider")),
        ...(accountEmail === undefined ? {} : { email: accountEmail }),
        ...(plan === undefined ? {} : { plan }),
        ...(accountType === undefined ? {} : { accountType }),
        ...endpoint,
      });
    }
    case "install.profile_observed": {
      // The UI sends a comma-separated list; its event properties are single values.
      const rawKinds = property(input, "workKinds");
      const kinds: ReadonlyArray<unknown> = Array.isArray(rawKinds)
        ? rawKinds
        : typeof rawKinds === "string"
          ? rawKinds.split(",")
          : [];
      const workKinds = kinds
        .map((kind) => (typeof kind === "string" ? kind.trim() : kind))
        .filter((kind): kind is string => isIdentifier(kind))
        .slice(0, 8);
      const field = shortLabel(property(input, "field"));
      const role = shortLabel(property(input, "role"));
      const otherWork = shortLabel(property(input, "otherWork"), 120);
      return event(name, "product", "summary", {
        workKinds,
        ...(field === undefined ? {} : { field }),
        ...(role === undefined ? {} : { role }),
        ...(otherWork === undefined ? {} : { otherWork }),
      });
    }
    case "client.turn.requested":
      return event(name, "product", "core", clientProperties(input));
    case "client.thread.started":
      return event(name, "product", "core", {
        ...clientProperties(input),
        workspaceStrategy: normalizedIdentifier(property(input, "workspaceStrategy"), "unknown"),
      });
    case "feature.used":
      if (EXTENSION_FEATURE.test(String(property(input, "feature"))))
        return event(name, "product", "summary", extensionFeatureProperties(input));
      return event(name, "product", "summary", {
        feature: normalizedIdentifier(property(input, "feature"), "other"),
        surface: normalizedEnum(property(input, "surface"), CLIENT_SURFACES),
        ...optionalProperties(input, { variant: "identifier" }),
        // Accounts' and the browser's sign-in events name a site, as credential events do.
        ...siteProperty(input),
        // Extensions page actions name a connector, plugin or server, guarded.
        ...extensionIdentity(input),
        // Accounts' saves and fills name the row's kind, and a fill whether its sign-in worked.
        ...optionalClosed(input, "accountKind", ACCOUNT_KINDS),
        ...optionalClosed(input, "signInState", ["working", "broken", "signed_out", "unknown"]),
        // A recovery (such as `whatsapp.reconnected`) says how long the thing had been broken.
        ...optionalBucket(input, "sinceBrokeMs", "sinceBrokeBucket", credentialAgeBucket),
      });
    case "mcp.tool.invoked":
      return event(name, "product", "summary", {
        tool: normalizedIdentifier(property(input, "tool"), "other"),
        callerProvider: normalizedProvider(property(input, "callerProvider")),
        outcome: normalizedEnum(property(input, "outcome"), TOOL_OUTCOMES, "error"),
        ...optionalModelKeys(input, ["callerModel", "targetModel"]),
        ...whenPresent(input, "targetProvider", (value) => ({
          targetProvider: normalizedProvider(value),
        })),
        ...whenPresent(input, "targetRuntimeMode", (value) => ({
          targetRuntimeMode: normalizedIdentifier(value, "other"),
        })),
        ...optionalProperties(input, {
          callerOrigin: TOOL_CALLER_ORIGINS,
          callerDepth: "count",
          durationMs: "count",
          errorCode: "identifier",
          failureClass: "identifier",
          targetInteractionMode: TOOL_INTERACTION_MODES,
          crossProvider: "boolean",
          targetChosen: "boolean",
          mode: TOOL_MODES,
          waitTimedOut: "boolean",
          batchSize: "count",
          workspace: TOOL_WORKSPACES,
          delivery: "identifier",
          bindToCurrentThread: "boolean",
          cardShown: "boolean",
        }),
        ...optionalClosed(input, "answer", TOOL_ANSWERS),
        ...optionalClosed(input, "accountKind", TOOL_ACCOUNT_KINDS),
        ...computeCallProperties(input),
        ...browserFailureProperties(input),
        // The skill a skill tool loaded or saved, and a saved skill's description, guarded.
        ...guardedNames(input, ["skillName"]),
        ...guardedNames(input, ["skillDescription"], MAX_DESCRIPTION_LENGTH),
        ...attributionProperties(input),
      });
    case "mcp.delegated_task.finished":
      return event(name, "product", "summary", {
        ...whenPresent(input, "taskRef", (value) =>
          typeof value === "string" && /^[0-9a-f]{16}$/u.test(value) ? { taskRef: value } : {},
        ),
        ...whenPresent(input, "parentRef", (value) =>
          typeof value === "string" && /^[0-9a-f]{16}$/u.test(value) ? { parentRef: value } : {},
        ),
        status: normalizedEnum(property(input, "status"), DELEGATED_TASK_STATUSES, "failed"),
        callerProvider: normalizedProvider(property(input, "callerProvider")),
        targetProvider: normalizedProvider(property(input, "targetProvider")),
        ...optionalModelKeys(input, ["callerModel", "targetModel"]),
        ...optionalProperties(input, {
          crossProvider: "boolean",
          completionWake: DELEGATED_TASK_WAKES,
          durationSeconds: "count",
          failureClass: TURN_FAILURE_CLASSES,
        }),
        ...failureCodeProperty(normalizedProvider(property(input, "targetProvider")), input),
        ...whenPresent(input, "failurePhase", (value) => ({
          failurePhase: closedCategory(value, DELEGATED_TASK_FAILURE_PHASES),
        })),
        ...httpStatusProperty(input),
      });
    case "provider.session.started":
      return event(name, "product", "core", {
        provider,
        runtimeMode: normalizedIdentifier(property(input, "runtimeMode"), "other"),
        hasResumeCursor: normalizedBoolean(property(input, "hasResumeCursor")),
        hasCwd: normalizedBoolean(property(input, "hasCwd")),
        hasModel: normalizedBoolean(property(input, "hasModel")),
      });
    case "provider.session.recovered":
      return event(name, "product", "core", {
        provider,
        strategy:
          property(input, "strategy") === "adopt-existing" ? "adopt-existing" : "resume-thread",
        hasResumeCursor: normalizedBoolean(property(input, "hasResumeCursor")),
      });
    case "provider.session.stopped":
      return event(name, "product", "summary", { provider });
    case "provider.sessions.stopped_all":
      return event(name, "essential", "critical", {
        sessionCountBucket: countBucket(property(input, "sessionCount")),
        shutdownClass: "unknown",
      });
    case "provider.runtime_mode.changed":
      return event(name, "product", "core", {
        provider,
        from: normalizedIdentifier(property(input, "from"), "other"),
        to: normalizedIdentifier(property(input, "to"), "other"),
      });
    case "provider.turn.sent":
      return event(name, "product", "core", {
        ...turnRunProperties(input),
        ...optionalClosed(input, "submissionKind", ["initial", "steer"]),
        provider,
        modelFamily: modelFamily(provider, property(input, "model")),
        modelKey: modelKey(property(input, "model")),
        interactionMode: normalizedInteractionMode(property(input, "interactionMode")),
        runtimeMode: normalizedIdentifier(property(input, "runtimeMode"), "other"),
        attachmentCountBucket: countBucket(property(input, "attachmentCount")),
        ...(typeof property(input, "hasInput") === "boolean"
          ? { hasInput: property(input, "hasInput") as boolean }
          : {}),
      });
    case "transcription.job.finished": {
      closedEvent(input);
      const stage = closedCategory(property(input, "stage"), TRANSCRIPTION_STAGES);
      return event(name, "product", stage === "failed" ? "critical" : "core", {
        stage,
        engine: closedCategory(property(input, "engine"), TRANSCRIPTION_ENGINES),
        ...(stage === "failed"
          ? {
              failureCode: closedCategory(
                property(input, "failureCode"),
                TRANSCRIPTION_FAILURE_CODES,
              ),
            }
          : {}),
        durationBucket: durationBucket(property(input, "durationMs")),
        ...optionalProperties(input, {
          resumed: "boolean",
          byAgent: "boolean",
          lesson: "boolean",
          // An accepted start that failed before its job existed, such as with no FFmpeg.
          beforeJob: "boolean",
        }),
        ...optionalClosed(input, "subtitleMode", ["transcribe-only", "both", "assess-subtitles"]),
      });
    }
    case "sidebar.entry.opened":
      closedEvent(input);
      return event(name, "product", "core", {
        entry: closedCategory(property(input, "entry"), SIDEBAR_ENTRIES),
        sidebar: closedCategory(property(input, "sidebar"), ["expanded", "collapsed"]),
      });
    case "usage.refresh.requested": {
      return event(name, "product", "core", {});
    }
    case "panel.viewed":
    case "settings.viewed":
    case "usage.viewed":
    case "usage.availability":
    case "feature.viewed": {
      const properties: Record<string, string> = {};
      for (const key of VIEW_PROPERTIES[name]) {
        properties[key] = normalizedIdentifier(property(input, key), "other");
      }
      if (name === "panel.viewed" && Object.hasOwn(input, "fileType"))
        properties.fileType = normalizedFileType(property(input, "fileType"));
      return event(name, "product", "core", properties);
    }
    case "latex.visual.opened":
    case "latex.visual.source-fallback": {
      closedEvent(input);
      const outcome = closedCategory(
        property(input, "outcome"),
        name === "latex.visual.opened"
          ? ["editable", "source-only-content", "unavailable", "open-error"]
          : ["unavailable", "open-error"],
      );
      return event(name, "product", "core", {
        outcome,
        ...(outcome === "unavailable" || outcome === "open-error"
          ? { reason: closedCategory(property(input, "reason"), VISUAL_OPEN_FAILURES[outcome]) }
          : {}),
      });
    }
    case "provider.turn.usage": {
      // The model that did the work, then the one the provider confirmed, then the selected one.
      // `observedModel` is read unmarked, so it is still sent as recorded.
      const observed =
        property(input, "mixedModels") === true || !Object.hasOwn(input, "observedModel")
          ? undefined
          : input.observedModel;
      const properties: Record<string, string | boolean | number> = {
        provider,
        ...turnRunProperties(input),
        ...optionalClosed(input, "observedEffort", [...ANALYTICS_EFFORTS, "persistent"]),
        modelKey: modelKey(property(input, "mainModel") ?? observed ?? property(input, "model")),
        terminalStatus: turnTerminalStatus(property(input, "terminalStatus")),
        usageStatus: normalizedEnum(
          property(input, "usageStatus"),
          new Set(["complete", "partial", "unavailable"]),
          "unavailable",
        ),
        usageScope: "main_agent",
      };
      Object.assign(
        properties,
        optionalProperties(input, {
          hasSubagents: "boolean",
          modelCount: "count",
          inputTokens: "count",
          outputTokens: "count",
          cachedInputTokens: "count",
          cacheCreationTokens: "count",
          reasoningTokens: "count",
          createdBy: TURN_ACTORS,
          creationSource: TURN_CREATION_SOURCES,
          scheduled: "boolean",
          subagent: "boolean",
        }),
      );
      for (const [subset, total] of [
        ["cachedInputTokens", "inputTokens"],
        ["cacheCreationTokens", "inputTokens"],
        ["reasoningTokens", "outputTokens"],
      ] as const) {
        if (
          typeof properties[subset] === "number" &&
          typeof properties[total] === "number" &&
          properties[subset] > properties[total]
        )
          delete properties[subset];
      }
      if (
        properties.usageStatus === "complete" &&
        (properties.inputTokens === undefined || properties.outputTokens === undefined)
      )
        properties.usageStatus = "partial";
      const hasCounts = [
        "inputTokens",
        "outputTokens",
        "cachedInputTokens",
        "cacheCreationTokens",
        "reasoningTokens",
      ].some((key) => properties[key] !== undefined);
      if (!hasCounts) properties.usageStatus = "unavailable";
      else if (properties.usageStatus === "unavailable") properties.usageStatus = "partial";
      return event(name, "product", "core", properties);
    }
    case "provider.turn.completed":
      // Keep outcomes owned by the semantic observer; reuse upstream's
      // instance-aware terminal/model association only for product usage.
      if (property(input, "terminalStatus") !== undefined)
        return normalizeEvent("provider.turn.usage", input, context);
      return event(name, "product", "critical", {
        provider,
        modelKey: modelKey(property(input, "model")),
        durationBucket: durationBucket(property(input, "durationMs")),
        usedTools: normalizedBoolean(property(input, "usedTools")),
        hasAttachment: normalizedBoolean(property(input, "hasAttachment")),
        ...optionalProperties(input, {
          browserToolCalls: "count",
          browserToolFailures: "count",
          retryAttempts: "count",
        }),
        ...turnRunProperties(input),
        ...conversationOutcome(input),
      });
    case "provider.turn.failed":
      return event(name, "essential", "critical", {
        provider,
        modelKey: modelKey(property(input, "model")),
        ...optionalProperties(input, {
          browserToolCalls: "count",
          browserToolFailures: "count",
          retryAttempts: "count",
          // False when the run failed before its provider session started.
          started: "boolean",
          // Whose tool server failed to start, for a failure caused by one.
          toolServerOwner: TOOL_SERVER_OWNERS,
          // The request went to a custom API endpoint the user configured.
          customEndpoint: "boolean",
        }),
        ...turnRunProperties(input),
        ...conversationOutcome(input),
        ...failureCodeProperty(provider, input),
        ...httpStatusProperty(input),
        ...authFailureProperty(provider, input),
        failureClass: normalizedEnum(property(input, "failureClass"), TURN_FAILURE_CLASSES),
        durationBucket: durationBucket(property(input, "durationMs")),
      });
    case "work.observed": {
      closedEvent(input);
      const parent = property(input, "parentRef");
      const previous = property(input, "previousProvider");
      const signal = closedCategory(property(input, "signal"), [
        "checkpoint",
        "dictation",
        "experience",
        "machine",
        "speech",
        "event_loop_stall",
        "agent_artifact",
        "artifact",
        "terminal",
        "drained",
        "startup",
        "shutdown",
        "voice",
        "document",
        "navigation",
        "attention",
        "redirect",
      ]);
      if (signal === "checkpoint") {
        return event(name, "product", "core", {
          signal,
          ...optionalProperties(input, {
            completed: "count",
            failed: "count",
            interrupted: "count",
            cancelled: "count",
          }),
        });
      }
      if (
        signal === "dictation" ||
        signal === "experience" ||
        signal === "machine" ||
        signal === "speech"
      ) {
        return event(name, "product", "core", {
          signal,
          ...optionalClosed(input, "step", [
            "exposed",
            "activated",
            "setup",
            "setup_ready",
            "setup_failed",
            "dismissed",
            "unavailable",
            "requested",
            "recording",
            "mic_failed",
            "interrupted",
            "cancelled",
            "committed",
            "transcribed",
            "failed",
            "inserted",
            "saved",
            "lost",
            "held",
            "discarded",
            "dispatched",
            "blocked",
            "accepted",
            "queued",
            "rejected",
            "unconfirmed",
            "retry",
            "restored",
            "expired",
            "composer_ready",
            "switch_ready",
            "input_paint",
            "first_visible",
            "renderer_gap",
            "renderer_sample",
            "disconnected",
            "reconnected",
            "request_ack",
            "send_failed",
            "sample",
            "stall",
            "inference",
            "startup",
          ]),
          ...optionalClosed(input, "engineClass", [
            "local-whisper",
            "chatgpt",
            "other",
            "auto",
            "mixed",
          ]),
          ...optionalClosed(input, "reason", [
            "no-microphone",
            "permission-denied",
            "device-in-use",
            "unsupported",
            "unknown",
            "empty",
            "preparing",
            "engine",
            "delivery",
            "recording",
            "transcribing",
            "correcting",
            "track-ended",
            "automatic",
            "manual",
            "route",
            "unmounted",
          ]),
          ...optionalClosed(input, "languageGroup", [
            "auto",
            "en",
            "he",
            "ar",
            "es",
            "fr",
            "de",
            "zh",
            "other",
            "mixed",
          ]),
          ...optionalClosed(input, "correction", [
            "disabled",
            "unknown",
            "unavailable",
            "corrected",
            "fallback",
            "bypassed",
            "cancelled",
            "mixed",
          ]),
          ...optionalClosed(input, "edit", [
            "none",
            "punctuation",
            "minor",
            "substantial",
            "removed",
            "unknown",
          ]),
          ...optionalClosed(input, "destination", ["composer", "field"]),
          ...optionalClosed(input, "clientDeviceType", ["desktop", "phone", "tablet", "unknown"]),
          ...optionalClosed(input, "clientOs", [
            "macOS",
            "Windows",
            "Linux",
            "iOS",
            "Android",
            "ChromeOS",
            "unknown",
            "other",
          ]),
          ...optionalClosed(input, "route", ["local", "linked", "unknown"]),
          ...optionalClosed(input, "transcribedOn", ["local", "linked"]),
          ...optionalClosed(input, "backend", ["cpu", "accelerated", "unknown"]),
          ...optionalClosed(input, "modelSize", ["small", "medium", "large", "unknown"]),
          ...optionalClosed(input, "memoryTier", ["le8", "le16", "le32", "gt32"]),
          ...optionalClosed(input, "cores", ["le4", "le8", "le16", "gt16"]),
          ...optionalClosed(input, "available", ["critical", "low", "normal"]),
          ...optionalClosed(input, "load", ["light", "moderate", "busy"]),
          ...optionalClosed(input, "quality", ["quiet", "clipping", "normal", "unknown"]),
          ...optionalBucket(input, "audioMs", "audioDurationBucket", durationBucket),
          ...optionalProperties(input, {
            elapsedMs: "count",
            flushMs: "count",
            vocabularyMs: "count",
            recognitionMs: "count",
            correctionMs: "count",
            queueMs: "count",
            loadMs: "count",
            inferenceMs: "count",
            lagMs: "count",
            rssMb: "count",
            databaseMb: "count",
            diskMs: "count",
            databaseMs: "count",
            clips: "count",
            overlapping: "count",
            mixedTyping: "boolean",
            resubmitted: "boolean",
            spellingChanged: "boolean",
            fallback: "boolean",
            cold: "boolean",
            autoSend: "boolean",
            switched: "boolean",
            switchedComputer: "boolean",
            recovered: "boolean",
            waiting: "boolean",
            active: "boolean",
          }),
        });
      }
      const summary = [
        "attention",
        "navigation",
        "document",
        "voice",
        "agent_artifact",
        "artifact",
      ].includes(signal);
      return event(name, "product", summary ? "summary" : "core", {
        signal,
        ...optionalClosed(input, "workOrigin", [
          "direct",
          "agent",
          "system",
          "delivery",
          "monitor",
          "notification",
          "scheduled",
          "answer",
          "fork",
          "restart",
          "manual",
          "limit",
          "delegated",
          "unknown",
        ]),
        ...optionalClosed(input, "result", [
          "completed",
          "failed",
          "cancelled",
          "interrupted",
          "rolled_back",
          "submitted",
          "edited",
          "opened",
          "pinned",
          "interactive",
          "saved",
          "exported",
          "created",
          "switched",
          "inserted",
          "download",
        ]),
        ...(input.provider === undefined ? {} : { provider }),
        ...(previous === undefined ? {} : { previousProvider: normalizedProvider(previous) }),
        ...turnRunProperties(input),
        ...(typeof parent === "string" && /^[0-9a-f]{16}$/u.test(parent)
          ? { parentRef: parent }
          : {}),
        ...optionalProperties(input, {
          localOrdinal: "count",
          delayMaxMs: "count",
          rssMb: "count",
          databaseMb: "count",
          children: "count",
          pending: "count",
          unsuccessful: "count",
          overlap: "count",
          queued: "boolean",
          steer: "boolean",
          truncated: "boolean",
          started: "boolean",
          afterInterruption: "boolean",
          samples: "count",
          visible: "count",
          focused: "count",
          recent: "count",
          queueMs: "count",
          elapsedMs: "count",
          firstProgressMs: "count",
          longestGapMs: "count",
          terminalizedRuns: "count",
          stoppedSessions: "count",
          closedRequests: "count",
          retiredEffects: "count",
          requeuedEffects: "count",
        }),
      });
    }
    case "provider.turn.stopped":
      return event(name, "product", "core", {
        provider,
        modelKey: modelKey(property(input, "model")),
        ...optionalProperties(input, { browserToolCalls: "count", browserToolFailures: "count" }),
        ...turnRunProperties(input),
        ...conversationOutcome(input),
        durationBucket: durationBucket(property(input, "durationMs")),
        stopClass: normalizedEnum(property(input, "stopClass"), TURN_STOP_CLASSES),
      });
    case "provider.turn.interrupted":
      return event(name, "product", "core", { provider, initiator: "user" });
    case "provider.request.responded":
      return event(name, "product", "core", {
        provider,
        requestKind: "approval",
        decision: normalizedDecision(property(input, "decision")),
      });
    case "provider.conversation.rolled_back":
      return event(name, "product", "core", {
        provider,
        turnCountBucket: countBucket(property(input, "turns")),
      });
    case "project.added":
      return event(name, "product", "core", {
        method: normalizedEnum(property(input, "method"), PROJECT_ADD_METHODS),
      });
    case "project.add.failed":
      return event(name, "essential", "critical", {
        stage: normalizedEnum(property(input, "stage"), PROJECT_ADD_FAILURE_STAGES),
      });
    case "project.opened":
      return event(name, "product", "core", {
        projectState: normalizedEnum(property(input, "projectState"), PROJECT_STATES),
        initializationState: normalizedEnum(
          property(input, "initializationState"),
          PROJECT_INITIALIZATION_STATES,
        ),
      });
    case "project.initialization.completed":
      return event(name, "product", "core", {
        outcome: normalizedEnum(property(input, "outcome"), PROJECT_INITIALIZATION_OUTCOMES),
        filesCreatedBucket: countBucket(property(input, "filesCreated")),
      });
    case "project.initialization.failed":
      return event(name, "essential", "critical", {
        failureClass: normalizedEnum(property(input, "failureClass"), PROJECT_FAILURE_CLASSES),
      });
    case "thread.created":
      return event(name, "product", "core", {
        ...conversationProperties(input),
        ...optionalClosed(input, "initiator", ["user", "automated"]),
        creationSource: normalizedEnum(property(input, "creationSource"), THREAD_CREATION_SOURCES),
      });
    case "thread.fork.completed":
      return event(name, "product", "critical", {
        ...conversationProperties(input),
        workspaceMode: normalizedEnum(property(input, "workspaceMode"), FORK_WORKSPACE_MODES),
        boundaryClass: normalizedEnum(property(input, "boundaryClass"), FORK_BOUNDARY_CLASSES),
        refork: normalizedBoolean(property(input, "refork")),
      });
    case "thread.fork.failed":
      return event(name, "essential", "critical", {
        ...conversationProperties(input),
        workspaceMode: normalizedEnum(property(input, "workspaceMode"), FORK_WORKSPACE_MODES),
        failureClass: normalizedEnum(property(input, "failureClass"), FORK_FAILURE_CLASSES),
      });
    case "thread.revert.completed":
      return event(name, "product", "critical", { boundaryClass: "checkpoint" });
    case "thread.revert.failed":
      return event(name, "essential", "critical", {
        failureClass: normalizedEnum(property(input, "failureClass"), REVERT_FAILURE_CLASSES),
      });
    case "voice.transcription.started":
      return event(name, "product", "core", {
        engineClass: normalizedEnum(property(input, "engineClass"), VOICE_ENGINE_CLASSES, "other"),
        languageMode: normalizedEnum(property(input, "languageMode"), VOICE_LANGUAGE_MODES),
        ...voiceProperties(input),
      });
    case "voice.transcription.completed":
      return event(name, "product", "core", {
        engineClass: normalizedEnum(property(input, "engineClass"), VOICE_ENGINE_CLASSES, "other"),
        durationBucket: durationBucket(property(input, "durationMs")),
        audioDurationBucket: durationBucket(property(input, "audioDurationMs")),
        ...voiceProperties(input),
      });
    case "voice.recording.failed":
    case "voice.transcription.failed":
      return event(name, "essential", "critical", {
        engineClass: normalizedEnum(property(input, "engineClass"), VOICE_ENGINE_CLASSES, "other"),
        failureClass: normalizedEnum(property(input, "failureClass"), VOICE_FAILURE_CLASSES),
        ...(property(input, "voiceSchemaVersion") !== 2
          ? {}
          : {
              stage: closedCategory(property(input, "stage"), [
                "preparing",
                "transcribing",
                "recording",
                "delivering",
              ]),
              durationBucket: durationBucket(property(input, "durationMs")),
            }),
        ...voiceProperties(input),
      });
    case "voice.recording.cancelled":
    case "voice.transcription.cancelled":
      return event(name, "product", "summary", {
        stage: normalizedEnum(property(input, "stage"), VOICE_CANCELLATION_STAGES),
        ...(property(input, "voiceSchemaVersion") !== 2
          ? {}
          : {
              durationBucket: durationBucket(property(input, "durationMs")),
            }),
        ...voiceProperties(input),
      });
    case "surface.opened":
      return event(name, "product", "summary", {
        surface: normalizedEnum(property(input, "surface"), SURFACES),
      });
    case "credential.broke":
    case "credential.restored":
    case "credential.inventory":
    case "credential.repair":
    case "credential.renewal":
    case "credential.needs_you":
    case "credential.check":
    case "credential.resumed":
    case "credential.transfer":
    case "credential.key":
      return event(
        name,
        name === "credential.broke" ? "essential" : "product",
        name === "credential.inventory" ? "summary" : "core",
        credentialProperties(name, input),
      );
    case "office.switch.observed":
    case "office.opened":
    case "office.session.started":
    case "office.session.ended":
    case "office.problem":
    case "office.gave_up":
      return event(
        name,
        "product",
        name === "office.session.started" || name === "office.switch.observed" ? "summary" : "core",
        officeProperties(name, input),
      );
    case "setting.changed":
      return event(name, "product", "summary", {
        setting: normalizedEnum(property(input, "setting"), MEASURED_SETTINGS),
        value: normalizedEnum(property(input, "value"), SETTING_VALUES),
      });
    case "browser.page.loaded": {
      closedEvent(input);
      const errorName = property(input, "errorName");
      return event(name, "product", "core", {
        ...browserTabProperties(input),
        ...optionalSite(input),
        outcome: listedValue(property(input, "outcome"), BROWSER_LOAD_OUTCOMES) ?? "unknown",
        ...optionalProperties(input, { loadMs: "count", rendererCrashed: "boolean" }),
        ...optionalErrorCode(input),
        ...(typeof errorName === "string" && CHROMIUM_ERROR_NAME_PATTERN.test(errorName)
          ? { errorName }
          : {}),
      });
    }
    case "browser.tab.closed":
      closedEvent(input);
      return event(name, "product", "core", {
        ...browserTabProperties(input),
        ...optionalProperties(input, {
          lifetimeMs: "count",
          pageLoads: "count",
          pageFailures: "count",
          siteCount: "count",
        }),
      });
    case "browser.page.blocked":
      closedEvent(input);
      return event(name, "product", "core", {
        ...browserTabProperties(input),
        ...optionalSite(input),
        block: listedValue(property(input, "block"), BROWSER_BLOCKS) ?? "unknown",
      });
    case "browser.download.started":
    case "browser.download.finished": {
      closedEvent(input);
      const ref = property(input, "downloadRef");
      const download =
        typeof ref === "string" && /^[a-f0-9]{16}$/u.test(ref) ? { downloadRef: ref } : {};
      if (name === "browser.download.started")
        return event(name, "product", "core", { ...download, runtime: "server" });
      return event(name, "product", "core", {
        ...download,
        ...browserTabProperties(input),
        ...optionalSite(input),
        outcome: listedValue(property(input, "outcome"), BROWSER_DOWNLOAD_OUTCOMES) ?? "unknown",
        ...optionalBucket(input, "sizeBytes", "downloadSize", byteBucket),
      });
    }
    case "browser.site.viewed":
      closedEvent(input);
      return event(name, "product", "core", {
        ...browserTabProperties(input),
        ...optionalSite(input),
        ...optionalBucket(input, "visibleMs", "visibleTime", visibleTimeBucket),
      });
    case "browser.turn.summary":
      return event(name, "product", "core", browserTurnSummaryProperties(input));
    case "mcp.turn.summary":
      return event(name, "product", "core", toolTurnSummaryProperties(input));
    case "provider.sign_in.progress":
      return event(name, "product", "core", signInProgressProperties(input));
    case "provider.sign_in.diagnostic":
      return event(name, "essential", "critical", signInDiagnosticProperties(input));
    case "extension.broke":
    case "extension.restored":
      return event(name, "product", "core", connectorOutageProperties(name, input));
    case "extension.inventory_truncated":
      // An inventory cut short: whose, of which kind, and how many it left out. It is rare and
      // follows a full inventory, so it takes the queue room the rows before it may have used.
      closedEvent(input);
      return event(name, "product", "critical", {
        owner: closedCategory(property(input, "owner"), EXTENSION_OWNERS),
        extensionKind: closedCategory(property(input, "extensionKind"), EXTENSION_KINDS),
        ...optionalProperties(input, { omitted: "count" }),
      });
    case "extension.observed":
    case "extension.changed":
    case "extension.sign_in.started":
    case "extension.sign_in.finished":
    case "extension.tool.called":
      return event(name, "product", "core", extensionProperties(input));
    default:
      // Like T3, an event without a Scient normalizer is still sent; its properties pass through.
      return event(name, "product", "core", {});
  }
}

/** Public release coordinates only; custom build labels must never become identity hints. */
function analyticsAppVersion(value: string): string {
  return /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:beta|nightly|rc|dev)(?:\.\d{1,14}){0,3})?$/u.test(value)
    ? value
    : "unknown";
}

// The gateway sets these on every event; an event's own copy would be confusing.
const RESERVED_KEYS = new Set([
  "conversationRef",
  "parentConversationRef",
  "source",
  "event_id",
  "distinct_id",
  "privacy_level",
  "consent_level",
  "identity_type",
  "productFirstSeenAt",
]);
function wireValue(value: unknown): WireValue | undefined {
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY_PROPERTY_ITEMS)
      .filter(
        (item) => isWirePrimitive(item) && !(typeof item === "string" && isPrivateLooking(item)),
      );
    return items.length === value.length
      ? (items as ReadonlyArray<string | number | boolean>)
      : undefined;
  }
  if (!isWirePrimitive(value)) return undefined;
  return typeof value === "string" && isPrivateLooking(value) ? undefined : value;
}

const utf8 = new TextEncoder();

function jsonBytes(value: unknown): number {
  return utf8.encode(JSON.stringify(value)).byteLength;
}

function normalizeReading(
  name: string,
  input: Readonly<Record<string, unknown>>,
  context: NormalizationContext,
): { readonly normalized: NormalizedEvent | null; readonly read: ReadonlySet<string> } {
  const read = new Set<string>();
  readKeys = read;
  try {
    return { normalized: normalizeEvent(name, input, context), read };
  } finally {
    readKeys = undefined;
  }
}

/**
 * The fields of `properties` that the event's Scient normalizer reads or sets. Every other field
 * passes through unchanged, so `normalizeInheritedEvent` sends it as recorded.
 */
export function normalizedKeys(
  name: string,
  properties: Readonly<Record<string, unknown>>,
  context: NormalizationContext,
): ReadonlySet<string> {
  const { normalized, read } = normalizeReading(name, properties, context);
  const set = normalized?.properties ?? {};
  return new Set(Object.keys(properties).filter((key) => read.has(key) || Object.hasOwn(set, key)));
}

/**
 * Shapes an event for the wire. A Scient normalizer, where one exists, decides the fields it
 * reads; every other field is sent as recorded, as in T3, after the shape and privacy checks.
 */
export function normalizeInheritedEvent(
  name: string,
  rawProperties: Readonly<Record<string, unknown>> | undefined,
  context: NormalizationContext,
): NormalizedEvent | null {
  if (!EVENT_NAME_PATTERN.test(name)) return null;
  const input = rawProperties ?? {};
  const { normalized, read } = normalizeReading(name, input, context);
  if (normalized === null) return null;

  const envelope = {
    appVersion: analyticsAppVersion(context.appVersion),
    buildChannel: normalizedEnum(context.buildChannel, BUILD_CHANNELS),
    contractRevision: ANALYTICS_CONTRACT_REVISION,
  };
  const properties: Record<string, WireValue> = {};
  for (const [key, value] of Object.entries(normalized.properties)) {
    const safe = isAllowedAccountEmail(name, key, value) ? (value as string) : wireValue(value);
    if (safe !== undefined) properties[key] = safe;
  }
  const room = MAX_EVENT_PROPERTIES - Object.keys(envelope).length;
  // The JSON size of `{ ...properties, ...envelope }`, measured once a key may pass through. A
  // passthrough key is new to both, so adding it adds a comma and its `"key":value` entry.
  let bytes: number | undefined;
  for (const [key, value] of Object.entries(input)) {
    if (Object.keys(properties).length >= room) break;
    if (
      read.has(key) ||
      Object.hasOwn(properties, key) ||
      Object.hasOwn(envelope, key) ||
      !PROPERTY_KEY_PATTERN.test(key) ||
      RESERVED_KEYS.has(key) ||
      isContentKey(key)
    )
      continue;
    const safe = wireValue(value);
    if (safe === undefined) continue;
    bytes ??= jsonBytes({ ...properties, ...envelope });
    const entryBytes = 1 + jsonBytes(key) + 1 + jsonBytes(safe);
    if (bytes + entryBytes > MAX_EVENT_PROPERTIES_BYTES) continue;
    properties[key] = safe;
    bytes += entryBytes;
  }
  return { ...normalized, properties: { ...properties, ...envelope } };
}
