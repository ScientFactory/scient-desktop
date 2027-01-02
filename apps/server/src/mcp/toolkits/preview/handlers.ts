// SCIENT-FORK:START — Scient Accounts: enforce profile grants at preview discovery and open.
import {
  authorizePreviewProfile,
  authorizePreviewTab,
  filterPreviewProfiles,
  profileUnavailable,
  withPreviewAccounts,
  recordProfileUse,
} from "../../../scient/accounts/agent/previewProfileAccess.ts";
import type { AccountsError } from "@t3tools/contracts/scient/accounts";
import { PreviewAccountCheckTimeoutError } from "../../../scient/accounts/agent/previewProfileAccess.ts";
import { checkPinnedPage, pinnedPageUrl } from "../../../scient/accounts/agent/pinnedPage.ts";
import { profileDetectionScript } from "../../../scient/accounts/agent/profileDetection.ts";
import { previewProfileFallback } from "../../../scient/accounts/agent/previewProfileFallback.ts";
import { persistentOpen } from "../../../scient/accounts/agent/persistentOpen.ts";
import { AccountsService } from "../../../scient/accounts/AccountsService.ts";
import { QUIET_WAIT_MS, RESUME_GUIDANCE } from "../../../scient/browser/HumanControl.ts";
import {
  awaitPersonSignIn,
  PERSON_SIGN_IN_PENDING,
  personSignInKey,
} from "../../../scient/accounts/agent/personSignIn.ts";
import type {
  PreviewAutomationControlInterruptedError,
  PreviewAutomationExecutionError,
} from "@t3tools/contracts/previewAutomation";
import { TARGET_WAIT_MS } from "../../../preview/ServerBrowserPage.ts";
import { replyBytes } from "../../../scient/browser/SnapshotFocus.ts";
import { monotonicMillis, observeAfterAction } from "./observation.ts";
import * as Clock from "effect/Clock";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import {
  isChromeProfileId,
  newChromeLifetime,
  targetsChrome,
} from "../../../scient/browser/ChromeTabs.ts";
// SCIENT-FORK:END
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PREVIEW_EVALUATE_INLINE_MAX_BYTES,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationActInputs,
  // SCIENT-FORK:START
  type PreviewAutomationAction,
  type PreviewAutomationActInput,
  // SCIENT-FORK:END
  type PreviewAutomationOperation,
  type PreviewAutomationOpenInput,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSetColorSchemeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationSnapshotPixels,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ToolActivityIcon } from "@t3tools/contracts/providerRuntime";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewTabId } from "@t3tools/contracts/preview";

import {
  parseAttachmentUuid,
  parseAttachmentFileExtension,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../../../attachmentStore.ts";
import { resolveAttachmentRelativePath } from "../../../attachmentPaths.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { scientInvocationForMcp } from "../../ScientMcpInvocation.ts";

import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { PreviewSnapshotToolkit, PreviewStandardToolkit, PreviewToolkit } from "./tools.ts";

/** Whether a preview the agent
 * said nothing about surfaces is the user's `browserAutoShowFloatingPreview`
 * preference, which is desktop-local and unreadable from here — filling in
 * `true` would silently override it for every `preview_open`.
 */
function normalizePreviewOpenInput(input: PreviewAutomationOpenInput): PreviewAutomationOpenInput {
  const open = input.open ?? input.show;
  return {
    ...input,
    ...(open === undefined ? {} : { open, show: open }),
    reuseExistingTab: input.reuseExistingTab ?? true,
  };
}

// SCIENT-FORK:START — Scient Accounts: the check before an action spends the action's budget.
/** Operations whose host reads `input.timeoutMs` (falling back to its own default) besides the envelope's. */
const OPERATIONS_WITH_INPUT_TIMEOUT: ReadonlySet<PreviewAutomationOperation> = new Set([
  "navigate",
  "resize",
  "click",
  "hover",
  "select",
  "drag",
  "upload",
  "type",
  "waitFor",
]);

/** A result this long, such as copied text, is returned without the page it could not fit beside. */
const LONG_RESULT_BYTES = 10_000;
// SCIENT-FORK:END

const invoke = Effect.fn("PreviewToolkit.invoke")(function* <A>(
  operation: PreviewAutomationOperation,
  input: unknown,
  timeoutMs?: number,
  tabId?: PreviewTabId,
  chromeLifetime?: AbortController,
  // SCIENT-FORK: Preserve the original failure unless a temporary gesture really interrupted it.
  interrupted?: PreviewAutomationControlInterruptedError | PreviewAutomationExecutionError,
): Effect.fn.Return<
  { result: A; toolIcon?: ToolActivityIcon },
  | import("@t3tools/contracts/previewAutomation").PreviewAutomationError
  | import("@t3tools/contracts/orchestratorMcp").OrchestratorMcpFailure
  // SCIENT-FORK:START — Scient Accounts: existing-tab operations can deny revoked profiles.
  | AccountsError
  | PreviewAccountCheckTimeoutError,
  // SCIENT-FORK:END
  McpInvocationContext.McpInvocationContext | PreviewAutomationBroker.PreviewAutomationBroker
> {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview").pipe(
    Effect.map(scientInvocationForMcp),
  );
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  // SCIENT-FORK:START — Require the Accounts service even for shared Chrome profiles.
  if (
    targetsChrome({ operation, input, scope, ...(tabId === undefined ? {} : { tabId }) }) &&
    (yield* Effect.serviceOption(AccountsService))._tag === "None"
  )
    return yield* profileUnavailable();
  // SCIENT-FORK:END
  let targetTabId = tabId;
  // SCIENT-FORK:START — Scient Accounts: recheck existing-tab profile access before every action.
  const request = (
    budgetMs = timeoutMs,
    persistent?: { readonly scientPersistentKey?: string },
    resumeTab?: PreviewTabId,
    pageInput: unknown = input,
    checkedTab = tabId,
  ) =>
    broker.invoke<A>({
      ...(chromeLifetime ? { chromeLifetime } : {}),
      onTargetTab: (resolvedTabId) => {
        targetTabId = resolvedTabId;
      },
      scope,
      operation,
      // SCIENT-FORK: only the agent's own script can claim a download as the agent's.
      ...(operation === "evaluate" ? { agentScript: true as const } : {}),
      input: {
        ...(pageInput as object),
        ...persistent,
        ...(resumeTab ? { resumeAfterGesture: true } : {}),
        ...(budgetMs !== undefined && OPERATIONS_WITH_INPUT_TIMEOUT.has(operation)
          ? { timeoutMs: budgetMs }
          : {}),
      },
      ...(budgetMs === undefined ? {} : { timeoutMs: budgetMs }),
      ...(resumeTab ? { tabId: resumeTab } : checkedTab === undefined ? {} : { tabId: checkedTab }),
    });
  // The check spends the action's budget, so the call still ends when the agent asked.
  const budgetMs = timeoutMs ?? PreviewAutomationBroker.PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS;
  const snapshot = operation === "snapshot";
  const startedAt = yield* monotonicMillis;
  const remainingMs = Effect.map(monotonicMillis, (now) =>
    Math.floor(budgetMs - (now - startedAt)),
  );
  const result = yield* operation === "status" || operation === "open"
    ? request()
    : withPreviewAccounts(interrupted ? Effect.fail(interrupted) : request(), (accountScope) =>
        Effect.gen(function* () {
          // Work sent with no time left would act on the page after the agent was told it failed.
          const expired = new PreviewAccountCheckTimeoutError({ operation, timeoutMs: budgetMs });
          const statusMs = yield* remainingMs;
          if (statusMs < 1) return yield* expired;
          const status = yield* broker.invoke<PreviewAutomationStatus>({
            scope,
            operation: "status",
            input: snapshot ? { waitForQuiet: true } : {},
            timeoutMs: snapshot ? statusMs + QUIET_WAIT_MS : statusMs,
            updateCurrentTab: false,
            ...(tabId === undefined ? {} : { tabId }),
          });
          // Recheck access after waiting, including sign-in privacy and scheduled-task binding.
          const intervention = status.control?.intervention;
          if (interrupted && (!intervention || status.tabId !== tabId)) return yield* interrupted;
          const tab = yield* authorizePreviewTab(accountScope, status, tabId);
          if (snapshot && intervention === "waiting")
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "This person is still editing. Work on other tabs or call preview_snapshot again to wait. Do not repeat the interrupted action or ask for a message.",
            });
          const persistent = yield* persistentOpen(accountScope, tab.profileId);
          // A tab left on a sign-in only the person can finish: the look waits for them first.
          const { personSignIns } = yield* (yield* AccountsService).signInAttempts;
          const signingIn = snapshot
            ? personSignIns.get(personSignInKey(scope.threadId, tab.tabId))
            : undefined;
          const waited = signingIn
            ? yield* awaitPersonSignIn(scope, {
                tabId: tab.tabId,
                requestedUrl: signingIn.requestedUrl,
                persistent,
              })
            : undefined;
          if (waited?.outcome === "waiting")
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: PERSON_SIGN_IN_PENDING,
            });
          // The person who just signed in there paused it: this look is the fresh observation.
          const resume =
            snapshot &&
            (intervention === "ready" ||
              (waited?.outcome === "done" && waited.status.control?.intervention === "ready"));
          let pageInput = input;
          const inspectPinned = Effect.gen(function* () {
            const inspectMs = yield* remainingMs;
            if (inspectMs < 1) return yield* expired;
            yield* checkPinnedPage(
              accountScope,
              scope.environmentId,
              tab,
              broker.invoke<unknown>({
                scope,
                operation: "evaluate",
                tabId: tab.tabId,
                updateCurrentTab: false,
                input: { ...persistent, expression: profileDetectionScript },
                timeoutMs: inspectMs,
              }),
            );
          });
          const scheduled = accountScope.scheduledTaskId && !tab.tabId.startsWith("chrome:");
          const checkAfterResume = scheduled && resume && !status.dialog;
          if (scheduled) {
            if (operation === "navigate") {
              const nav =
                input as import("@t3tools/contracts/previewAutomation").PreviewAutomationNavigateInput;
              const pinned = (url: string) =>
                pinnedPageUrl(accountScope, scope.environmentId, tab.profileId, url);
              if (nav.target?.kind === "url")
                pageInput = {
                  ...nav,
                  target: { ...nav.target, url: yield* pinned(nav.target.url) },
                };
              else if (!nav.target && nav.url) pageInput = { ...nav, url: yield* pinned(nav.url) };
            } else if (
              !status.dialog &&
              operation !== "dialog" &&
              operation !== "recordingStop" &&
              operation !== "close" &&
              !checkAfterResume &&
              status.control?.owner !== "human"
            ) {
              // A pending dialog prevents evaluation. Stopping a capture must always remain possible.
              yield* inspectPinned;
            }
          }
          const leftMs = signingIn
            ? budgetMs
            : Math.min(budgetMs, (yield* remainingMs) + (resume ? QUIET_WAIT_MS : 0));
          if (leftMs < 1) return yield* expired;
          // Only the tab we waited for can supply the new snapshot.
          const result = yield* request(
            leftMs,
            persistent,
            resume ? tab.tabId : undefined,
            pageInput,
            scheduled ? tab.tabId : tabId,
          );
          // A fresh snapshot gives control back to the task. Check before releasing it.
          if (checkAfterResume) yield* inspectPinned;
          return result;
        }),
      );
  // SCIENT-FORK:END
  if (["status", "open", "navigate", "snapshot"].includes(operation)) return { result };
  const statusTabId =
    (operation !== "evaluate" && typeof result === "object" && result !== null
      ? (result as { tabId?: PreviewTabId }).tabId
      : undefined) ?? targetTabId;
  const page = yield* broker
    .invoke<Pick<PreviewAutomationStatus, "url">>({
      scope,
      operation: "status",
      input: { urlOnly: true },
      timeoutMs: 500,
      updateCurrentTab: false,
      ...(statusTabId === undefined ? {} : { tabId: statusTabId }),
    })
    .pipe(Effect.orElseSucceed(() => null));
  return {
    result,
    ...(page?.url && /^https?:\/\//i.test(page.url) && page.url.length <= 4096
      ? { toolIcon: { _tag: "website" as const, pageUrl: page.url } }
      : {}),
  };
});

// SCIENT-FORK:START — Google tools drive a tab through the same checked page operations.
export { invoke as invokePreviewOperation };
// SCIENT-FORK:END

const invokeTargeted = <A extends object>(
  operation: PreviewAutomationOperation,
  input: {
    readonly tabId?: PreviewTabId | undefined;
    readonly [key: string]: unknown;
  },
  timeoutMs?: number,
  chromeLifetime?: AbortController,
) => {
  const { tabId, ...operationInput } = input;
  return invoke<A>(operation, operationInput, timeoutMs, tabId, chromeLifetime).pipe(
    Effect.map(({ result, toolIcon }) => ({
      ...result,
      ...(toolIcon ? { toolIcon } : {}),
    })),
  );
};

// SCIENT-FORK:START — Keep an interrupted tool alive through a short gesture.
/** Why an action was not sent, if its target came to stand for something else. */
const targetChangeReason = (
  error: PreviewAutomationControlInterruptedError | PreviewAutomationExecutionError,
) => {
  if (error._tag !== "PreviewAutomationExecutionError") return undefined;
  const detail = (error.cause as { readonly detail?: { readonly targetChanged?: unknown } | null })
    ?.detail;
  return detail?.targetChanged === true ? error.reason : undefined;
};
// Chrome wraps CDP failures as execution errors. Only a matching tab owner's
// temporary state may replace either error with a fresh observation.
const resumeAfterGesture = <A, E, R>(
  work: Effect.Effect<A, E, R>,
  /** False for a failure whose tab isn't the one the call was for. */
  namesItsTab: (error: { readonly operation: PreviewAutomationOperation }) => boolean = () => true,
) =>
  work.pipe(
    Effect.catchIf(
      (
        error,
      ): error is E &
        (PreviewAutomationControlInterruptedError | PreviewAutomationExecutionError) =>
        error instanceof Error &&
        "_tag" in error &&
        (error._tag === "PreviewAutomationControlInterruptedError" ||
          error._tag === "PreviewAutomationExecutionError"),
      (error) =>
        Effect.gen(function* () {
          if (
            !error.tabId ||
            !namesItsTab(error) ||
            (error._tag === "PreviewAutomationControlInterruptedError" &&
              error.reason !== "humanControl" &&
              error.reason !== "interrupted")
          )
            return yield* error;
          // The agent chooses again from the page as it is, in the same turn.
          const changed = targetChangeReason(error);
          const { result } = yield* invoke<PreviewAutomationSnapshotMetadata>(
            "snapshot",
            { pixelsRequired: false },
            undefined,
            error.tabId,
            undefined,
            changed === undefined ? error : undefined,
          ).pipe(Effect.mapError((failure) => (changed === undefined ? failure : error)));
          return {
            interrupted: true as const,
            tabId: error.tabId,
            guidance: changed ?? RESUME_GUIDANCE,
            snapshot: {
              url: result.url,
              title: result.title,
              accessibilityTree: result.accessibilityTree,
            },
          };
        }),
    ),
  );
// SCIENT-FORK:END

// SCIENT-FORK:START — A result too large to return inline is written where screenshots go.
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/**
 * Returns a value as is up to the inline limit; a larger one is written to a file, text as
 * text and anything else as JSON, and its path returned, so no result is lost to its size.
 */
const evaluationValue = Effect.fn("PreviewToolkit.evaluationValue")(function* (value: unknown) {
  // The browser returned this value as JSON, so it encodes.
  const json = yield* encodeJson(value).pipe(Effect.orDie);
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes <= PREVIEW_EVALUATE_INLINE_MAX_BYTES) return { value };
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const millis = yield* Clock.currentTimeMillis;
  const unique = (yield* Random.nextIntBetween(0, 0xffffff)).toString(16).padStart(6, "0");
  const text = typeof value === "string";
  // The file holds text as it is, so its size is the text's, not its JSON's.
  const contents = text ? value : json;
  const fileBytes = text ? Buffer.byteLength(contents, "utf8") : bytes;
  const valuePath = path.join(
    config.browserArtifactsDir,
    `browser-evaluate-${millis.toString(36)}-${unique}.${text ? "txt" : "json"}`,
  );
  yield* fileSystem.makeDirectory(config.browserArtifactsDir, { recursive: true }).pipe(
    // Page results can hold the person's data, so only their account may read the file.
    Effect.andThen(fileSystem.writeFileString(valuePath, contents, { mode: 0o600, flag: "wx" })),
    Effect.mapError(
      (cause) =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `The script finished, but its ${fileBytes}-byte result could not be saved to ${valuePath}: ${cause.message}`,
        }),
    ),
  );
  return { valuePath, valueBytes: fileBytes };
});
// SCIENT-FORK:END

const decodeActInput = Record.map(PreviewAutomationActInputs, (schema) =>
  Schema.decodeUnknownEffect(schema),
);

// SCIENT-FORK:START — The flat schema offers every field to every action, and decoding silently
// drops those the action lacks. Dropping one of these would act somewhere else, or with another key.
const ACT_TARGETS = [
  "locator",
  "selector",
  "x",
  "y",
  "coordinateSpace",
  "source",
  "target",
] as const;
const unusedActInput = (
  action: PreviewAutomationAction,
  input: Omit<PreviewAutomationActInput, "action" | "observe">,
) => {
  const { fields } = PreviewAutomationActInputs[action];
  if (input.modifiers !== undefined && !("modifiers" in fields))
    return `${action} does not take modifiers; only press does.`;
  const unused = ACT_TARGETS.filter((name) => input[name] !== undefined && !(name in fields));
  if (unused.length === 0) return undefined;
  return "locator" in fields || "source" in fields
    ? `${action} does not take ${unused.join(" or ")}, so nothing was sent.`
    : `${action} goes to the focused element and does not take ${unused.join(" or ")}, so nothing was sent. Click the target first, then ${action} without it.`;
};
// SCIENT-FORK:END

const UploadedRecordingArtifact = Schema.Struct({
  ...PreviewAutomationRecordingArtifact.fields,
  uploadedAttachmentId: Schema.optional(Schema.String),
});
const decodeUploadedRecordingArtifact = Schema.decodeUnknownEffect(UploadedRecordingArtifact);

export const claimPreviewRecording = Effect.fn("PreviewToolkit.claimRecording")(function* (
  threadId: ThreadId,
  response: unknown,
) {
  const artifact = yield* decodeUploadedRecordingArtifact(response).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewAutomationRecordingTransferError({
          threadId,
          cause,
        }),
    ),
  );
  if (!artifact.uploadedAttachmentId) {
    return yield* new PreviewAutomationRecordingDesktopUpdateRequiredError({ threadId });
  }
  const config = yield* ServerConfig.ServerConfig;
  const uuid = parseAttachmentUuid(artifact.uploadedAttachmentId);
  const extension = parseAttachmentFileExtension(artifact.uploadedAttachmentId);
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${uuid}-${extension}`;
  if (!uuid || !extension || !threadSegment || artifact.uploadedAttachmentId !== pendingId) {
    return yield* new PreviewAutomationRecordingTransferError({
      threadId,
    });
  }
  const finalId = `${threadSegment}-${uuid}-${extension}`;
  const currentPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${pendingId}.${extension}`,
  });
  const finalPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${finalId}.${extension}`,
  });
  if (!currentPath || !finalPath) {
    return yield* new PreviewAutomationRecordingTransferError({ threadId });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const validateFile = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.filterOrFail(
        (stat) =>
          stat.type === "File" &&
          Number(stat.size) === artifact.sizeBytes &&
          artifact.sizeBytes > 0 &&
          artifact.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        () => new PreviewAutomationRecordingTransferError({ threadId }),
      ),
    );
  yield* Effect.gen(function* () {
    yield* validateFile(currentPath);
    yield* fileSystem.rename(currentPath, finalPath);
  }).pipe(
    Effect.catchIf(
      (cause) =>
        cause._tag !== "PreviewAutomationRecordingTransferError" &&
        cause.reason._tag === "NotFound",
      () => validateFile(finalPath),
    ),
    Effect.mapError((cause) => new PreviewAutomationRecordingTransferError({ threadId, cause })),
  );
  const { uploadedAttachmentId: _uploadedAttachmentId, ...recording } = artifact;
  return { ...recording, id: finalId, path: finalPath };
});

const handlers = {
  // SCIENT-FORK:START — Scient Accounts: enforce profile grants before opening the resolved profile.
  preview_dialog: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const status = yield* invokeTargeted<PreviewAutomationStatus>("dialog", input);
      return yield* withPreviewAccounts(Effect.succeed(status), (scope) =>
        filterPreviewProfiles(scope, status),
      );
    }),
  ),
  preview_status: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const status = yield* invokeTargeted<PreviewAutomationStatus>("status", input ?? {});
      return yield* withPreviewAccounts(Effect.succeed(status), (scope) =>
        filterPreviewProfiles(scope, status),
      );
    }),
  ),
  // Models often pass a dev server as both `url` and `target`; the target knows the environment.
  preview_open: McpToolAccess.actsAsCaller(({ target, url, ...rest }) => {
    // SCIENT-FORK:START — A Chrome profile creates a fresh tab. A tabId only borrows or shows one.
    const createChrome = isChromeProfileId(rest.profileId);
    if (createChrome && (rest.tabId !== undefined || target !== undefined || !url))
      return Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "For a new Chrome tab pass a URL and the profileId from preview_status(browser=chrome), without tabId or target.",
        }),
      );
    if (
      rest.tabId?.startsWith("chrome:") &&
      (url !== undefined || target !== undefined || rest.profileId !== undefined)
    )
      return Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Borrow a Chrome tab with tabId alone. Use preview_navigate separately.",
        }),
      );
    // SCIENT-FORK:END
    const input: PreviewAutomationOpenInput =
      target === undefined && url !== undefined ? { ...rest, url } : rest;
    const openThenTarget = Effect.fn("PreviewToolkit.openThenTarget")(function* (
      openInput: PreviewAutomationOpenInput & { chromeListing?: string },
      chromeLifetime?: AbortController,
    ) {
      const opened = yield* invokeTargeted<PreviewAutomationStatus>(
        "open",
        normalizePreviewOpenInput(openInput),
        undefined,
        chromeLifetime,
      );
      if (target === undefined || opened.tabId === null) return opened;
      return yield* invokeTargeted<PreviewAutomationStatus>("navigate", {
        target,
        tabId: opened.tabId,
        ...((input.open ?? input.show) === true
          ? { [PreviewAutomationBroker.explicitReveal]: true }
          : {}),
      });
    });
    const opening = withPreviewAccounts(openThenTarget(input), (scope) =>
      Effect.gen(function* () {
        const status = yield* invokeTargeted<PreviewAutomationStatus & { chromeListing?: string }>(
          "status",
          createChrome
            ? { browser: "chrome", profileId: input.profileId }
            : input.tabId === undefined
              ? {}
              : { tabId: input.tabId },
        );
        // No matching by display name, current tab or default for an explicit Chrome id.
        if (createChrome && (!status.chromeListing || status.profiles?.[0]?.id !== input.profileId))
          return yield* profileUnavailable();
        const profile = yield* authorizePreviewProfile(scope, status, input);
        if (
          createChrome &&
          (profile.profileId !== input.profileId ||
            !(yield* filterPreviewProfiles(scope, status)).profiles?.length)
        )
          return yield* profileUnavailable();
        const accounts = yield* AccountsService;
        const chromeLifetime = newChromeLifetime(input);
        const persistent =
          chromeLifetime || input.tabId?.startsWith("chrome:")
            ? {}
            : yield* persistentOpen(scope, profile.profileId);
        const direct =
          input.url && scope.scheduledTaskId && !createChrome
            ? yield* pinnedPageUrl(
                scope,
                (yield* McpInvocationContext.McpInvocationContext).environmentId,
                profile.profileId,
                input.url,
              )
            : undefined;
        // Counted as open while it opens: a Remove decided meanwhile waits for it, or refuses.
        const opened = yield* accounts.admitProfileTab(
          profile.profileId,
          scope.threadId,
          recordProfileUse(
            scope,
            profile.profileId,
            openThenTarget(
              {
                ...input,
                ...(direct ? { url: direct } : {}),
                ...persistent,
                profileId: profile.profileId,
                ...(createChrome
                  ? { chromeListing: status.chromeListing!, reuseExistingTab: false }
                  : {}),
              },
              chromeLifetime,
            ),
          ),
          chromeLifetime ? { scope, lifetime: chromeLifetime } : undefined,
        );
        if (opened.tabId?.startsWith("chrome:")) return yield* filterPreviewProfiles(scope, opened);
        const checked = yield* previewProfileFallback(scope, opened, {
          operation: "open",
          persistent,
          requestedUrl: input.url,
          input: normalizePreviewOpenInput(input),
          profileId: profile.profileId,
          targetsExistingTab:
            "scientPersistentKey" in persistent ||
            input.tabId !== undefined ||
            (input.reuseExistingTab !== false && status.tabId !== null),
        });
        return yield* filterPreviewProfiles(scope, checked);
      }),
    );
    // A failed open of a new tab can name the tab used before it, which is not the one to look at.
    return resumeAfterGesture(
      opening,
      ({ operation }) =>
        operation !== "open" || (input.reuseExistingTab !== false && !createChrome),
    );
  }),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient Accounts: flag access failures after navigating an existing tab.
  preview_navigate: McpToolAccess.actsAsCaller((input) =>
    resumeAfterGesture(
      Effect.gen(function* () {
        const status = yield* invokeTargeted<PreviewAutomationStatus>(
          "navigate",
          input,
          input.timeoutMs,
        );
        return yield* withPreviewAccounts(Effect.succeed(status), (scope) =>
          previewProfileFallback(scope, status, {
            operation: "navigate",
            requestedUrl:
              input.url ?? (input.target?.kind === "url" ? input.target.url : undefined),
            targetsExistingTab: true,
          }).pipe(Effect.flatMap((checked) => filterPreviewProfiles(scope, checked))),
        );
      }),
    ),
  ),
  // SCIENT-FORK:END
  preview_resize: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationResizeResult>("resize", input, input.timeoutMs),
  ),
  preview_set_appearance: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationSetColorSchemeResult>("setColorScheme", input),
  ),
  preview_snapshot: McpToolAccess.readsAsCaller((input) => {
    const { includeImage, save, ...operationInput } = input ?? {};
    // The saved file is for people, so it keeps the resolution the agent's image is capped below.
    return invokeTargeted<
      | PreviewAutomationSnapshot
      | PreviewAutomationSnapshotMetadata
      | PreviewAutomationSnapshotPixels
    >("snapshot", {
      ...operationInput,
      ...(save === true ? { fullScreenshot: true } : {}),
      ...(includeImage === true || save === true ? {} : { pixelsRequired: false }),
      ...(save === true && includeImage !== true ? { pageDetailsRequired: false } : {}),
    });
  }),
  // SCIENT-FORK
  preview_act: McpToolAccess.actsAsCaller(({ action, observe, ...input }) => {
    const refusal = unusedActInput(action, input);
    return (
      refusal !== undefined
        ? Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message: refusal }))
        : decodeActInput[action](input).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
            ),
          )
    ).pipe(
      // SCIENT-FORK:START
      Effect.flatMap((decoded) =>
        Effect.gen(function* () {
          const startedAt = yield* monotonicMillis;
          const timeoutMs = "timeoutMs" in decoded ? decoded.timeoutMs : undefined;
          const result = yield* resumeAfterGesture(
            invokeTargeted<Pick<PreviewAutomationStatus, "dialog" | "download">>(
              action,
              // An agent that gives a timeout asked to wait that long.
              timeoutMs === undefined && (action === "click" || action === "type")
                ? { ...decoded, targetWaitMs: TARGET_WAIT_MS }
                : decoded,
              timeoutMs,
            ),
          );
          if (!observe) return result;
          // These already say what the action led to, and an open dialog blocks a read.
          if ("interrupted" in result || result.dialog || result.download) return result;
          const otherBytes = replyBytes(result);
          if (otherBytes > LONG_RESULT_BYTES) return result;
          const spent = (yield* monotonicMillis) - startedAt;
          const observed = yield* observeAfterAction(
            (fields, budgetMs) =>
              invoke<PreviewAutomationSnapshotMetadata>(
                "snapshot",
                { ...fields, otherBytes },
                budgetMs,
                input.tabId,
              ).pipe(Effect.map((read) => read.result)),
            {
              observe,
              budgetMs:
                (timeoutMs ?? PreviewAutomationBroker.PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS) -
                spent,
            },
          );
          // A warning about dispatch takes priority over a later warning about the optional read.
          return { ...observed, ...result };
        }),
      ),
      // SCIENT-FORK:END
    );
  }),
  // SCIENT-FORK:START — The agent's limit is the browser's, and a large result comes as a file.
  preview_evaluate: McpToolAccess.actsAsCaller(({ tabId, timeoutMs, ...input }) =>
    resumeAfterGesture(
      invoke<unknown>("evaluate", input, timeoutMs, tabId).pipe(
        Effect.flatMap(({ result, toolIcon }) =>
          Effect.map(evaluationValue(result ?? null), (value) => ({
            ...value,
            ...(toolIcon ? { toolIcon } : {}),
          })),
        ),
      ),
    ),
  ),
  // SCIENT-FORK:END
  preview_wait_for: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<object>("waitFor", input, input.timeoutMs),
  ),
  preview_recording_start: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationRecordingStatus>("recordingStart", input ?? {}).pipe(
      Effect.map((status) => ({ ...status, maxSizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES })),
    ),
  ),
  preview_recording_stop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview").pipe(
        Effect.map(scientInvocationForMcp),
      );
      const { tabId, ...operationInput } = input;
      const response = yield* invoke<unknown>(
        "recordingStop",
        { ...operationInput, transferToEnvironment: true },
        PREVIEW_RECORDING_STOP_TIMEOUT_MS,
        tabId,
      );
      const artifact = yield* claimPreviewRecording(scope.threadId, response.result);
      return { ...artifact, ...(response.toolIcon ? { toolIcon: response.toolIcon } : {}) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PreviewToolkit.tools>;

const { preview_snapshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(PreviewStandardToolkit, standardHandlers);

export const layerSnapshot = McpToolAccess.toLayer(PreviewSnapshotToolkit, {
  preview_snapshot,
});
