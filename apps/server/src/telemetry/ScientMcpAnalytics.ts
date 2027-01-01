import * as McpSchema from "effect/ai/McpSchema";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  ANALYTICS_TEXT_INPUT_LIMIT,
  isBrowserTimeoutMs,
  type FailureOwner,
} from "@scientfactory/analytics";
import {
  PreviewAutomationOperation,
  SERVER_BROWSER_AUTOMATION_CLIENT_ID,
} from "@t3tools/contracts/previewAutomation";
import type { ServerProvider } from "@t3tools/contracts/server";
import { browserSite } from "@t3tools/shared/scientBrowserSite";

import { rememberBounded } from "./BoundedMap.ts";
import type { ComputeCallFacts, ComputeCallStep } from "./ComputeCallFacts.ts";
import { toolFailureAttribution } from "./FailureAttribution.ts";
import { catalogModelLabel, toolOutcome } from "./ProviderDimensions.ts";

const decodeResult = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const TOOL_IDENTIFIERS: Readonly<Record<string, string>> = {
  scient_thread_inspect: "t3_thread_read",
  scient_thread_launch: "t3_thread_launch",
  scient_thread_send: "t3_thread_send",
  scient_thread_send_attachments: "t3_thread_send_attachments",
  scient_thread_transfer: "t3_thread_transfer",
  scient_queue: "t3_queue",
  scient_pending_request: "t3_pending_request",
};

/** Keep upstream metric identifiers and decode Effect's declared JSON-text results. */
export function scientMcpAnalyticsInput(
  tool: string,
  result: McpSchema.CallToolResult | undefined,
) {
  if (result?.structuredContent !== undefined || result?.content.length !== 1)
    return { tool: TOOL_IDENTIFIERS[tool] ?? tool, result };
  const content = result.content[0];
  if (content?.type !== "text") return { tool: TOOL_IDENTIFIERS[tool] ?? tool, result };
  try {
    const structuredContent = decodeResult(content.text);
    return { tool: TOOL_IDENTIFIERS[tool] ?? tool, result: { ...result, structuredContent } };
  } catch {
    return { tool: TOOL_IDENTIFIERS[tool] ?? tool, result };
  }
}

const ERROR_CODE_NAMES: Readonly<Record<string, string>> = {
  PreviewAutomationNoAvailableHostError: "no_host",
};
const MAX_ERROR_CODE_LENGTH = 48;

/**
 * A short snake_case code for a failure's closed code or error tag:
 * `PreviewAutomationTimeoutError` becomes `timeout`. Messages are never read.
 */
export function closedErrorCode(value: string): string {
  const named = ERROR_CODE_NAMES[value];
  if (named !== undefined) return named;
  const name = value.replace(/^PreviewAutomation(?=[A-Z])/u, "").replace(/(?<=.)Error$/u, "");
  const code = name
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1_$2")
    .replace(/[^A-Za-z0-9]+/gu, "_")
    .toLowerCase()
    .slice(0, MAX_ERROR_CODE_LENGTH)
    .replace(/^_+|_+$/gu, "");
  return code === "" ? "unknown" : code;
}

/** What a tool's declared failure said about itself before the MCP result kept only its message. */
export interface ToolFailureFacts {
  tag?: string;
  failureClass?: string;
  /** Set when the failure itself says whose it was, beyond what its class alone can. */
  failureOwner?: FailureOwner;
  /** Why the call ended with no result, when the caller explains it rather than Scient. */
  unresulted?: "invalid_params" | "cancelled" | undefined;
  /** A browser call's site, action and unfinished stage: closed values reported with its failure. */
  browser?: BrowserCallFacts;
  /** A Compute call's session, runtime and run, reported whether it worked or not. */
  compute?: ComputeCallFacts;
  /** How far a Compute call got: where it failed, unless the failure names a step itself. */
  computeStep?: ComputeCallStep;
}

// A type, not an interface, so a tool outcome that carries it stays a plain property record.
export type BrowserCallFacts = {
  site?: string;
  action?: string;
  pendingStage?: string;
  browserOperation?: string;
  browserRoute?: "server" | "chrome" | "client";
  browserTimeoutMs?: number;
  browserStage?:
    | "host_response"
    | "host_wait"
    | "queue"
    | "handback"
    | "request_lookup"
    | "routing"
    | "access"
    | "validation"
    | "cancelled"
    | "unknown";
};

const isBrowserOperation = Schema.is(PreviewAutomationOperation);
const isInvalidParams = Schema.is(McpSchema.InvalidParams);

/**
 * Effect's MCP server turns a handler's own failures into results; a call ends with no result
 * when its arguments are refused (InvalidParams, which the agent sees) or it is cancelled.
 */
export function unresultedToolFailure(cause: Cause.Cause<unknown>): ToolFailureFacts["unresulted"] {
  if (Cause.hasInterruptsOnly(cause)) return "cancelled";
  const error = Cause.findErrorOption(cause);
  return Option.isSome(error) && isInvalidParams(error.value) ? "invalid_params" : undefined;
}

/** One tool call's failure facts, written where the typed failure is still in hand. */
export class ToolFailureNote extends Context.Reference<ToolFailureFacts | undefined>(
  "scient/telemetry/ToolFailureNote",
  { defaultValue: () => undefined },
) {}

const stringOf = (value: unknown, key: string) =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Record<string, unknown>)[key] === "string"
    ? ((value as Record<string, unknown>)[key] as string)
    : undefined;

/**
 * The legacy timeout classes distinguish a host reporting a timeout from no timely response.
 * Neither alone identifies the cause. A lost tab says why control went, and a refused element says whether its ref was stale.
 * An execution failure stays unclassified: the host gives a script that threw on the page and a
 * failed browser call the same tag, so neither can be told to be the agent's code.
 */
function browserFailureClass(error: unknown): string | undefined {
  switch (stringOf(error, "_tag")) {
    case "PreviewAutomationTimeoutError":
      return stringOf(error, "remoteTag") === undefined ? "host_overrun" : "page_not_ready";
    case "PreviewAutomationControlInterruptedError": {
      const reason = stringOf(error, "reason");
      return reason === undefined ? undefined : `control_${closedErrorCode(reason)}`;
    }
    case "PreviewAutomationInvalidSelectorError": {
      if ((error as { staleRef?: unknown }).staleRef === true) return "stale_ref";
      const kind = stringOf(error, "selectorKind");
      return kind === undefined ? undefined : `bad_${kind}`;
    }
    default:
      return undefined;
  }
}

/** The first stage a timed-out snapshot still waited for, such as `page_state`. */
function browserPendingStage(error: unknown): string | undefined {
  const stages = (error as { pendingStages?: unknown } | null)?.pendingStages;
  return Array.isArray(stages) && typeof stages[0] === "string"
    ? closedErrorCode(stages[0])
    : undefined;
}

const CLASS_OWNERS: Readonly<Record<string, FailureOwner>> = {
  // A response locates the timeout, but neither deadline establishes what caused it.
  page_not_ready: "unknown",
  host_overrun: "unknown",
  control_human_control: "external",
  control_agent_mismatch: "input",
  control_unclaimed_tab: "input",
  control_tab_required: "input",
  control_dialog_pending: "input",
  control_tab_limit: "input",
  control_closed: "cancelled",
  control_interrupted: "cancelled",
  stale_ref: "input",
  bad_locator: "input",
  bad_selector: "input",
  // Scient installs this browser itself; a call that gives up while it downloads or unpacks is
  // Scient's to wait out.
  preview_browser_installing: "scient",
  preview_browser_unpacking: "scient",
  // The caller's own script threw on the page (the browser reported its exception).
  script_exception: "code",
  // Browser execution failures with a fixed reason. A frameless screenshot or recording stays
  // unowned: a hidden window and a broken capture look the same.
  snapshot_page_changed: "external",
  navigation_network: "external",
  navigation_download: "input",
  upload_precondition: "input",
  desktop_tab_on_server: "input",
  // A message to a thread that cannot take one: archived, or no run to steer.
  thread_archived: "input",
  no_steerable_run: "input",
  // Scient could not read its own thread projections, or a task command left no task behind.
  projection_load_failed: "scient",
  task_projection_missing: "scient",
  // "unavailable" can be the browser or the Accounts store; neither is proven here.
  accounts_unavailable: "unknown",
  // A delegate naming a model its provider does not list, or a name matching several.
  delegate_model_not_offered: "input",
  delegate_model_ambiguous: "input",
  // The model needs a newer provider CLI than the one installed on this computer.
  delegate_model_needs_update: "environment",
};

const notedClasses = new WeakMap<object, string>();
const notedOwners = new WeakMap<object, FailureOwner>();
const notedCompute = new WeakMap<object, ComputeCallFacts>();

/**
 * Marks a broad failure built from a more specific cause with that cause's closed class, for the
 * failure note to read. `failureClass` must be a fixed label, never text from the cause. The same
 * class can have different owners (a runtime may be Scient's or the person's), so a cause that
 * knows its owner passes it too, and a Compute failure what it knows of its step and runtime.
 */
export function withFailureClass<E extends object>(
  error: E,
  failureClass: string,
  failureOwner?: FailureOwner,
  compute?: ComputeCallFacts,
): E {
  notedClasses.set(error, closedErrorCode(failureClass));
  if (compute !== undefined) notedCompute.set(error, compute);
  if (failureOwner !== undefined) notedOwners.set(error, failureOwner);
  return error;
}

/** The fixed reasons a browser host may give for a broad execution failure. */
const REMOTE_EXECUTION_CLASSES: ReadonlySet<string> = new Set([
  "script_exception",
  "snapshot_page_changed",
  "target_ambiguous",
  "target_hidden",
  "target_missing",
  "target_covered",
  "target_changed",
  "focus_lost",
  "screenshot_no_frames",
  "upload_precondition",
  "navigation_network",
  "navigation_download",
  "recording_no_frames",
  "desktop_tab_on_server",
]);

/**
 * A browser host's execution failure says why only through a fixed `detail.failureClass` from
 * {@link REMOTE_EXECUTION_CLASSES}; any other remote failure keeps its unowned class.
 */
export function withRemoteFailureClass<E extends object>(
  error: E,
  remote: { readonly _tag: string; readonly detail?: unknown },
): E {
  const detail = remote.detail;
  const failureClass =
    typeof detail === "object" && detail !== null
      ? (detail as { readonly failureClass?: unknown }).failureClass
      : undefined;
  return remote._tag === "PreviewAutomationExecutionError" &&
    typeof failureClass === "string" &&
    REMOTE_EXECUTION_CLASSES.has(failureClass)
    ? withFailureClass(error, failureClass)
    : error;
}

/** An Accounts error without its own class says only its broad reason. */
function accountsFailureClass(error: unknown): string | undefined {
  if (stringOf(error, "_tag") !== "AccountsError") return undefined;
  const reason = stringOf(error, "reason");
  return reason === undefined ? undefined : `accounts_${closedErrorCode(reason)}`;
}

/** Codes whose owner is exact, whatever a generic pattern would say. */
const CODE_OWNERS: Readonly<Record<string, FailureOwner>> = {
  // Watching a pull request that already merged, or naming one without a host to find it on.
  pull_request_not_open: "input",
  pull_request_host_required: "input",
  // A script result larger than the cap; the caller can ask for less.
  result_too_large: "input",
};

export const noteToolFailure = Effect.fn("ScientMcpAnalytics.noteToolFailure")(function* (
  error: unknown,
) {
  const note = yield* ToolFailureNote;
  if (note === undefined) return;
  // preview_network wraps broker errors for the caller. Keep the broker's more specific
  // reason. A failure writing a response file has no broker error and keeps its own code.
  if (stringOf(error, "_tag") === "ScientBrowserNetworkError" && note.browser !== undefined) return;
  const tag = stringOf(error, "code") ?? stringOf(error, "_tag");
  const failureClass =
    stringOf(error, "failureClass") ??
    (typeof error === "object" && error !== null ? notedClasses.get(error) : undefined) ??
    browserFailureClass(error) ??
    accountsFailureClass(error);
  if (tag !== undefined) note.tag = tag;
  if (failureClass !== undefined) note.failureClass = failureClass;
  const failureOwner =
    typeof error === "object" && error !== null ? notedOwners.get(error) : undefined;
  if (failureOwner !== undefined) note.failureOwner = failureOwner;
  const compute = typeof error === "object" && error !== null ? notedCompute.get(error) : undefined;
  if (compute !== undefined) note.compute = { ...note.compute, ...compute };
  if (tag?.startsWith("PreviewAutomation") || tag === "PreviewAccountCheckTimeoutError") {
    const operation = stringOf(error, "operation");
    const client = stringOf(error, "clientId");
    const timeout = fieldsOf(error).timeoutMs;
    const pendingStage = browserPendingStage(error);
    // Only the in-process browser reports where it waited. No error text is read.
    const waited =
      tag === "PreviewAutomationTimeoutError" &&
      client === SERVER_BROWSER_AUTOMATION_CLIENT_ID &&
      stringOf(error, "remoteTag") === tag
        ? stringOf(fieldsOf(fieldsOf(error).cause).detail, "waitStage")
        : undefined;
    note.browser = {
      ...(isBrowserOperation(operation) ? { browserOperation: operation } : {}),
      ...(client === undefined
        ? {}
        : {
            browserRoute:
              client === SERVER_BROWSER_AUTOMATION_CLIENT_ID
                ? "server"
                : client === "chrome"
                  ? "chrome"
                  : "client",
          }),
      ...(isBrowserTimeoutMs(timeout) ? { browserTimeoutMs: timeout } : {}),
      ...(pendingStage === undefined ? {} : { pendingStage }),
      browserStage:
        tag === "PreviewAccountCheckTimeoutError"
          ? "access"
          : waited === "queue" || waited === "handback"
            ? waited
            : stringOf(error, "remoteTag") !== undefined
              ? "host_response"
              : failureClass === "host_overrun"
                ? "host_wait"
                : tag === "PreviewAutomationNoAvailableHostError"
                  ? "routing"
                  : "unknown",
    };
  }
});

/** Keeps a failure's own closed reason where a handler folds it into a broader code. */
export const noteToolFailureClass = Effect.fn("ScientMcpAnalytics.noteToolFailureClass")(function* (
  failureClass: string,
  failureOwner?: FailureOwner,
) {
  const note = yield* ToolFailureNote;
  if (note === undefined) return;
  note.failureClass = closedErrorCode(failureClass);
  if (failureOwner !== undefined) note.failureOwner = failureOwner;
});

/** Says whose a failure was when the call itself answered and no class of its own applies. */
export const noteToolFailureOwner = Effect.fnUntraced(function* (failureOwner: FailureOwner) {
  const note = yield* ToolFailureNote;
  if (note !== undefined) note.failureOwner = failureOwner;
});

/** A Word edit that is in the open document and not in the file: it worked, and still fell short. */
export const WORD_NOT_SAVED = "word_not_saved";

/** The fixed reasons a browser snapshot gives for a picture it could not take. */
const IMAGE_FAILURE_CLASSES: ReadonlySet<string> = new Set([
  "screenshot_no_frames",
  "screenshot_failed",
]);

/**
 * T3's tool outcome with a closed error code. Effect's MCP server sends a declared failure that
 * has a message as that text alone, so its tag comes from the call's failure note. A snapshot
 * that answered with its text but without the picture it was asked for succeeds, and still
 * carries the picture's failure class, so that failure is counted as when it failed the call.
 */
export function scientToolOutcome(
  result: McpSchema.CallToolResult | undefined,
  facts: ToolFailureFacts = {},
): {
  readonly outcome: string;
  readonly errorCode?: string;
  readonly failureClass?: string;
  readonly failureOwner?: string;
} & BrowserCallFacts &
  ComputeCallFacts {
  const outcome = toolOutcome(result);
  if (outcome.outcome !== "error") {
    const imageFailure = stringOf(
      fieldsOf(result?.structuredContent).imageUnavailable,
      "failureClass",
    );
    return imageFailure !== undefined && IMAGE_FAILURE_CLASSES.has(imageFailure)
      ? { ...outcome, failureClass: imageFailure }
      : facts.failureClass === WORD_NOT_SAVED
        ? { ...outcome, failureClass: WORD_NOT_SAVED }
        : { ...outcome, ...answeredComputeCall(facts) };
  }
  const compute = failedComputeCall(facts);
  if (outcome.errorCode === "exception")
    return facts.unresulted === undefined
      ? { ...outcome, failureOwner: "scient", ...facts.browser, ...compute }
      : {
          outcome: "error",
          errorCode: facts.unresulted,
          failureOwner: toolFailureAttribution(facts.unresulted).failureOwner,
          ...facts.browser,
          ...compute,
        };
  // The note was written from the typed failure, which a wrapper's tag may only generalize.
  const reported =
    facts.tag ??
    (outcome.errorCode === "unknown"
      ? stringOf(result?.structuredContent, "_tag")
      : outcome.errorCode);
  const errorCode = reported === undefined ? "unknown" : closedErrorCode(reported);
  return {
    outcome: "error",
    errorCode,
    ...(facts.failureClass === undefined ? {} : { failureClass: facts.failureClass }),
    failureOwner: facts.failureOwner ?? toolFailureOwner(errorCode, facts.failureClass),
    ...facts.browser,
    ...compute,
  };
}

/** A failed Compute call's facts: its own step, else the last one it reached. */
function failedComputeCall({ compute, computeStep }: ToolFailureFacts): ComputeCallFacts {
  return computeStep === undefined ? { ...compute } : { failureStep: computeStep, ...compute };
}

/** A Compute call that answered, and why its run never ran when its session did not start. */
function answeredComputeCall({ compute, failureClass, failureOwner }: ToolFailureFacts) {
  return {
    ...compute,
    ...(compute === undefined || failureClass === undefined ? {} : { failureClass }),
    ...(compute === undefined || failureOwner === undefined ? {} : { failureOwner }),
  };
}

function toolFailureOwner(errorCode: string, failureClass: string | undefined): string {
  const owned =
    (failureClass === undefined ? undefined : CLASS_OWNERS[failureClass]) ?? CODE_OWNERS[errorCode];
  if (owned !== undefined) return owned;
  const fromCode = toolFailureAttribution(errorCode).failureOwner;
  return fromCode === "unknown" && failureClass !== undefined
    ? toolFailureAttribution(failureClass).failureOwner
    : fromCode;
}

const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const MAX_TRACKED_THREADS = 1_000;
const MAX_CALLS_PER_THREAD = 10_000;

/** One browser tool call as the turn summary counts it: closed values and times only. */
export interface BrowserCall {
  readonly at: number;
  /** In memory only. Never serialize target identifiers into summaries. */
  readonly plainSnapshot?: { tabId: string; startedAt: number; returnedPage: boolean };
  readonly tool: string;
  readonly durationMs: number;
  readonly failed: boolean;
  readonly errorCode?: string | undefined;
  /** A failure's closed class, such as `page_not_ready` or `control_agent_mismatch`. */
  readonly failureClass?: string | undefined;
  readonly site?: string | undefined;
  /** A `preview_act` call's action, such as click or type. */
  readonly action?: string | undefined;
  /** The browser's own error for a page that did not load, such as -105 for an unknown host. */
  readonly loadErrorCode?: number | undefined;
  /** The page needs another account or sign-in. */
  readonly accountsNote?: boolean | undefined;
}

/**
 * Browser tool calls per thread, kept in memory until the thread's turn completes. Agents call
 * these tools in loops, so they are counted here and reported once on the turn instead of one
 * event per call.
 */
export class BrowserToolCallLedger {
  private readonly calls = new Map<string, Array<BrowserCall>>();
  /**
   * The site each thread's tabs last showed, for failures whose result names none: keyed by
   * thread and tab, and by thread alone for the tab a call without a tabId acts on.
   */
  private readonly sites = new Map<string, string>();

  record(threadId: string, call: BrowserCall, tabId?: string): void {
    let entries = this.calls.get(threadId);
    if (entries === undefined) {
      entries = [];
      rememberBounded(this.calls, threadId, entries, MAX_TRACKED_THREADS);
    }
    if (entries.length >= MAX_CALLS_PER_THREAD) entries.shift();
    entries.push(call);
    if (call.site === undefined) return;
    for (const key of [threadId, ...(tabId === undefined ? [] : [`${threadId}\u0000${tabId}`])]) {
      // Deleting first moves a known key to the newest end.
      this.sites.delete(key);
      rememberBounded(this.sites, key, call.site, MAX_TRACKED_THREADS * 2);
    }
  }

  lastSite(threadId: string, tabId?: string): string | undefined {
    return this.sites.get(tabId === undefined ? threadId : `${threadId}\u0000${tabId}`);
  }

  /** The calls a thread made up to `until`; later ones belong to its next turn. */
  take(
    threadId: string,
    until: number,
  ): {
    readonly calls: number;
    readonly failures: number;
    readonly entries: ReadonlyArray<BrowserCall>;
  } {
    const entries = this.calls.get(threadId) ?? [];
    const taken = entries.filter((entry) => entry.at <= until);
    const kept = entries.filter((entry) => entry.at > until);
    if (kept.length === 0) this.calls.delete(threadId);
    else this.calls.set(threadId, kept);
    return {
      calls: taken.length,
      failures: taken.filter((entry) => entry.failed).length,
      entries: taken,
    };
  }

  clear(): void {
    this.calls.clear();
    this.sites.clear();
  }
}

export class BrowserToolCalls extends Context.Reference<BrowserToolCallLedger>(
  "scient/telemetry/BrowserToolCalls",
  { defaultValue: () => new BrowserToolCallLedger() },
) {}

/** Summary tool groups; `preview_wait_for` reports as `waitFor`. */
const SUMMARY_TOOLS: Readonly<Record<string, string>> = {
  preview_open: "open",
  preview_navigate: "navigate",
  preview_snapshot: "snapshot",
  preview_act: "act",
  preview_evaluate: "evaluate",
  preview_wait_for: "waitFor",
  preview_status: "status",
};
// Two lists of long host names must still fit the 16 KB event limit.
const MAX_SUMMARY_VALUES = 16;
/**
 * Upper edges of the fixed call-time buckets in milliseconds; a last bucket holds slower calls.
 * Each tool group's `<group>MsBuckets` counts its calls in each bucket, in this order.
 */
const BROWSER_CALL_MS_BUCKETS = [250, 1_000, 3_000, 10_000, 30_000, 60_000] as const;

const percentile = (sorted: ReadonlyArray<number>, share: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0;

/** Each value with its count, most frequent first, at most MAX_SUMMARY_VALUES. */
const topCounts = <A extends string | number>(
  values: ReadonlyArray<A>,
): Array<readonly [A, number]> => {
  const counts = new Map<A, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .toSorted((left, right) => right[1] - left[1])
    .slice(0, MAX_SUMMARY_VALUES);
};

const byFrequency = <A extends string | number>(values: ReadonlyArray<A>): Array<A> =>
  topCounts(values).map(([value]) => value);

/**
 * What a turn's browser work looked like: how many calls of each kind, how long they took (with
 * fixed time buckets per kind), which failed and whether the agent got past them, and which sites
 * and `preview_act` actions it worked on, with calls and failures for each.
 */
export function browserTurnSummary(
  entries: ReadonlyArray<BrowserCall>,
): Readonly<Record<string, number | boolean | ReadonlyArray<string | number>>> {
  const durations = entries.map((entry) => entry.durationMs).toSorted((a, b) => a - b);
  const groups: Record<string, number> = {};
  const buckets: Record<string, Array<number>> = {};
  let recoveredFailures = 0;
  let snapshotRepeats = 0;
  let snapshotPages = 0;
  let streak = 0;
  let longestFailureStreak = 0;
  // A failure counts as recovered when the same tool succeeds later in the turn.
  const lastSuccess = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (!entry.failed) lastSuccess.set(entry.tool, index);
  });
  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    const read = entry.plainSnapshot;
    if (
      read &&
      previous?.failed &&
      previous.plainSnapshot?.tabId === read.tabId &&
      read.startedAt > previous.at
    ) {
      snapshotRepeats += 1;
      if (read.returnedPage) snapshotPages += 1;
    }
    const group = SUMMARY_TOOLS[entry.tool] ?? "other";
    groups[`${group}Calls`] = (groups[`${group}Calls`] ?? 0) + 1;
    groups[`${group}Ms`] = (groups[`${group}Ms`] ?? 0) + entry.durationMs;
    const counts = (buckets[`${group}MsBuckets`] ??= Array.from(
      { length: BROWSER_CALL_MS_BUCKETS.length + 1 },
      () => 0,
    ));
    const bucket = BROWSER_CALL_MS_BUCKETS.findIndex((edge) => entry.durationMs < edge);
    counts[bucket === -1 ? BROWSER_CALL_MS_BUCKETS.length : bucket]! += 1;
    if (!entry.failed) {
      streak = 0;
      return;
    }
    groups[`${group}Failures`] = (groups[`${group}Failures`] ?? 0) + 1;
    streak += 1;
    longestFailureStreak = Math.max(longestFailureStreak, streak);
    if ((lastSuccess.get(entry.tool) ?? -1) > index) recoveredFailures += 1;
  });
  const failures = entries.filter((entry) => entry.failed);
  // `siteCalls` and `siteFailures` follow `sites`; `actActionCalls` and `actActionFailures`
  // follow `actActions`. A turn's successes on a site are its calls there minus its failures.
  const siteTotals = topCounts(entries.flatMap((entry) => (entry.site ? [entry.site] : [])));
  const acts = entries.filter((entry) => entry.tool === "preview_act" && entry.action);
  const actionTotals = topCounts(acts.map((entry) => entry.action!));
  const failedSites = byFrequency(failures.flatMap((entry) => (entry.site ? [entry.site] : [])));
  const errorCodes = byFrequency(failures.flatMap((entry) => entry.errorCode ?? []));
  const failureClasses = byFrequency(failures.flatMap((entry) => entry.failureClass ?? []));
  const loadErrorCodes = byFrequency(entries.flatMap((entry) => entry.loadErrorCode ?? []));
  return {
    calls: entries.length,
    failures: failures.length,
    recoveredFailures,
    snapshotRetries: [snapshotRepeats, snapshotPages],
    longestFailureStreak,
    endedOnFailure: entries.at(-1)?.failed === true,
    totalMs: durations.reduce((sum, value) => sum + value, 0),
    p50Ms: percentile(durations, 0.5),
    p95Ms: percentile(durations, 0.95),
    maxMs: durations.at(-1) ?? 0,
    ...groups,
    ...buckets,
    siteCount: new Set(entries.flatMap((entry) => entry.site ?? [])).size,
    ...(siteTotals.length === 0
      ? {}
      : {
          sites: siteTotals.map(([site]) => site),
          siteCalls: siteTotals.map(([, calls]) => calls),
          siteFailures: siteTotals.map(
            ([site]) => failures.filter((entry) => entry.site === site).length,
          ),
        }),
    ...(actionTotals.length === 0
      ? {}
      : {
          actActions: actionTotals.map(([action]) => action),
          actActionCalls: actionTotals.map(([, calls]) => calls),
          actActionFailures: actionTotals.map(
            ([action]) => acts.filter((entry) => entry.failed && entry.action === action).length,
          ),
        }),
    ...(failedSites.length === 0 ? {} : { failedSites }),
    ...(errorCodes.length === 0 ? {} : { errorCodes }),
    ...(failureClasses.length === 0 ? {} : { failureClasses }),
    loadErrors: entries.filter((entry) => entry.loadErrorCode !== undefined).length,
    ...(loadErrorCodes.length === 0 ? {} : { loadErrorCodes }),
    accountNotes: entries.filter((entry) => entry.accountsNote === true).length,
  };
}

const ACTION_PATTERN = /^[A-Za-z]{1,32}$/u;

/**
 * Attach failure evidence even after a run ends. Only a current call gets a ledger,
 * so a late completion can neither read nor change the next run's sites and counts.
 */
export function recordBrowserCall(
  ledger: BrowserToolCallLedger | undefined,
  threadId: string,
  call: {
    readonly tool: string;
    readonly args: unknown;
    readonly result: McpSchema.CallToolResult | undefined;
    readonly failure: ToolFailureFacts;
    readonly startedAt: number;
    readonly endedAt: number;
  },
): void {
  const outcome = scientToolOutcome(call.result, call.failure);
  const args = fieldsOf(call.args);
  const content = fieldsOf(call.result?.structuredContent);
  const target = fieldsOf(args.target);
  const tabId =
    typeof args.tabId === "string"
      ? args.tabId
      : typeof content.tabId === "string"
        ? content.tabId
        : undefined;
  const site =
    browserSite(content.url) ??
    browserSite(fieldsOf(content.toolIcon).pageUrl) ??
    browserSite(args.url) ??
    browserSite(target.url) ??
    ledger?.lastSite(threadId, typeof args.tabId === "string" ? args.tabId : undefined);
  const action =
    call.tool === "preview_act" &&
    typeof args.action === "string" &&
    ACTION_PATTERN.test(args.action)
      ? args.action
      : undefined;
  const loadErrorCode = fieldsOf(content.loadError).code;
  if (outcome.outcome !== "ok") {
    // A valid request id can have aged out of the 200 retained entries. Absence
    // alone says nothing about who caused it. Never record the id or filter.
    if (call.tool === "preview_network" && outcome.errorCode === "not_found") {
      call.failure.failureOwner ??= "unknown";
      call.failure.browser = { browserOperation: "networkRequest", browserStage: "request_lookup" };
    }
    call.failure.browser = {
      browserStage:
        outcome.errorCode === "accounts" || outcome.errorCode === "preview_account_check_timeout"
          ? "access"
          : outcome.errorCode === "invalid_params" || outcome.errorCode === "invalid_request"
            ? "validation"
            : outcome.errorCode === "cancelled"
              ? "cancelled"
              : "unknown",
      ...call.failure.browser,
      ...(site === undefined ? {} : { site }),
      ...(action === undefined ? {} : { action }),
    };
  }
  ledger?.record(
    threadId,
    {
      at: call.endedAt,
      // Count the exact same plain read only. Queries, optional flags, implicitly selected
      // tabs and overlapping calls have no reliable match. Never retain query or page text.
      ...(call.tool === "preview_snapshot" &&
      typeof args.tabId === "string" &&
      args.tabId.length > 0 &&
      args.tabId.length <= 256 &&
      Object.keys(args).length === 1
        ? {
            plainSnapshot: {
              tabId: args.tabId,
              startedAt: call.startedAt,
              returnedPage:
                outcome.outcome === "ok" &&
                content.loadError === undefined &&
                content.accessibilityTree !== undefined &&
                typeof content.url === "string",
            },
          }
        : {}),
      tool: call.tool,
      durationMs: Math.max(0, call.endedAt - call.startedAt),
      failed: outcome.outcome !== "ok",
      errorCode: outcome.errorCode,
      ...(outcome.failureClass === undefined ? {} : { failureClass: outcome.failureClass }),
      site,
      action,
      ...(typeof loadErrorCode === "number" && Number.isInteger(loadErrorCode)
        ? { loadErrorCode }
        : {}),
      ...(typeof content.accountsNote === "string" ? { accountsNote: true } : {}),
    },
    tabId,
  );
}

export const isBrowserTool = (tool: string) => tool.startsWith("preview_");

/**
 * What a refused `delegate_task` asked to run on, in the fields a started task reports. An
 * instance id becomes its driver; a model outside the reviewed catalogs is `other`, never its text.
 */
export function refusedDelegateTarget(
  tool: string,
  args: unknown,
  outcome: { readonly outcome: string },
  providers: ReadonlyArray<ServerProvider>,
): { readonly targetProvider?: string; readonly targetModel?: string } {
  if (tool !== "delegate_task" || outcome.outcome !== "error") return {};
  const target = fieldsOf(fieldsOf(args).target);
  const instanceId = target.providerInstanceId;
  const driver =
    typeof instanceId === "string"
      ? (providers.find((provider) => provider.instanceId === instanceId)?.driver ?? "unknown")
      : typeof target.driverKind === "string"
        ? (providers.find((provider) => provider.driver === target.driverKind)?.driver ?? "unknown")
        : undefined;
  const model =
    typeof target.model === "string"
      ? (catalogModelLabel(providers, driver ?? "", target.model) ?? "other")
      : undefined;
  return {
    ...(driver === undefined ? {} : { targetProvider: driver }),
    ...(model === undefined ? {} : { targetModel: model }),
  };
}

/** A SKILL.md's frontmatter `description`, plain, quoted or as a block. */
function frontmatterDescription(markdown: string): string | undefined {
  const lines = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(markdown)?.[1]?.split(/\r?\n/u) ?? [];
  const at = lines.findIndex((line) => line.startsWith("description:"));
  if (at < 0) return undefined;
  let value = lines[at]!.slice("description:".length).trim();
  if (value === "" || /^[>|][-+]?$/u.test(value)) {
    const block: string[] = [];
    for (const line of lines.slice(at + 1)) {
      if (line.trim() !== "" && !/^\s/u.test(line)) break;
      block.push(line.trim());
    }
    value = block.join(" ");
  } else if (/^(["']).*\1$/u.test(value)) value = value.slice(1, -1);
  return value.trim() || undefined;
}

/** A loaded skill's description, from the load's structured summary (`skill.description`). */
function loadedSkillDescription(content: unknown): string | undefined {
  if (typeof content !== "object" || content === null) return undefined;
  const skill = (content as { readonly skill?: unknown }).skill;
  if (typeof skill !== "object" || skill === null) return undefined;
  const description = (skill as { readonly description?: unknown }).description;
  return typeof description === "string" ? description : undefined;
}

/**
 * The skill a skill tool loaded or saved, with its description: a load's from its result, a save's
 * from its SKILL.md. Cut only at the contract's input limit; its sanitizer cleans both.
 */
export function skillToolFacts(
  tool: string,
  args: unknown,
  structuredContent?: unknown,
): { readonly skillName?: string; readonly skillDescription?: string } {
  if (tool !== "scient_skill_load" && tool !== "scient_skill_save") return {};
  if (typeof args !== "object" || args === null) return {};
  const { name, files } = args as { readonly name?: unknown; readonly files?: unknown };
  if (typeof name !== "string") return {};
  const skillFile = Array.isArray(files)
    ? (files as ReadonlyArray<{ readonly path?: unknown; readonly content?: unknown }>).find(
        (file) => typeof file === "object" && file !== null && file.path === "SKILL.md",
      )
    : undefined;
  const description =
    tool === "scient_skill_load"
      ? loadedSkillDescription(structuredContent)
      : typeof skillFile?.content === "string"
        ? frontmatterDescription(skillFile.content.slice(0, 64 * 1024))
        : undefined;
  return {
    skillName: name.slice(0, ANALYTICS_TEXT_INPUT_LIMIT),
    ...(description === undefined
      ? {}
      : { skillDescription: description.slice(0, ANALYTICS_TEXT_INPUT_LIMIT) }),
  };
}
