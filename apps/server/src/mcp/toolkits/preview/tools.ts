// SCIENT-FORK:START — Scient Accounts: declare profile authorization dependencies and safe denials.
import { AccountsError } from "@t3tools/contracts/scient/accounts";
import { PreviewAccountCheckTimeoutError } from "../../../scient/accounts/agent/previewProfileAccess.ts";
import { ObservationFields } from "./observation.ts";
// SCIENT-FORK:END
import {
  BrowserNavigationTarget,
  PreviewAutomationActInput,
  PreviewAutomationCopyResult,
  PreviewAutomationPasteResult,
  PreviewAutomationScrollResult,
  PreviewAutomationDialogInput,
  PreviewAutomationError,
  PreviewAutomationEvaluateInput,
  PreviewAutomationNavigateInput,
  PreviewAutomationOpenInput,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationRecordingStatus,
  PreviewAutomationResizeInput,
  PreviewAutomationResizeResult,
  PreviewAutomationSelectResult,
  PreviewAutomationSetColorSchemeInput,
  PreviewAutomationSetColorSchemeResult,
  PreviewAutomationSnapshot,
  // SCIENT-FORK
  PreviewAutomationSnapshotInput,
  PreviewAutomationSnapshotMetadata,
  PreviewAutomationSnapshotPixels,
  PreviewAutomationStatus,
  PreviewAutomationTabTargetInput,
  PreviewAutomationWaitForInput,
} from "@t3tools/contracts/previewAutomation";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ToolActivityIcon } from "@t3tools/contracts/providerRuntime";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
// SCIENT-FORK:START
import * as Path from "effect/Path";
// SCIENT-FORK:END
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  PreviewAutomationBroker.PreviewAutomationBroker,
];

// SCIENT-FORK:START — Scient Accounts: preserve safe profile denial messages.
const PreviewToolFailure = Schema.Union([
  PreviewAutomationError,
  OrchestratorMcpFailure,
  AccountsError,
  PreviewAccountCheckTimeoutError,
]);
// SCIENT-FORK:END

const presentationFields = { toolIcon: Schema.optional(ToolActivityIcon) };

// SCIENT-FORK:START — Let a sequential caller answer a dialog that paused input in Chrome.
const InterruptedAction = Schema.Struct({
  interrupted: Schema.Literal(true),
  tabId: Schema.String,
  guidance: Schema.String,
  snapshot: Schema.Struct({
    url: Schema.String,
    title: Schema.String,
    accessibilityTree: Schema.Unknown,
  }),
});
const PreviewActionResult = Schema.Struct({
  ...presentationFields,
  dialog: PreviewAutomationStatus.fields.dialog,
  // A click that starts a download returns the file.
  download: PreviewAutomationStatus.fields.download,
});
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: wheel scrolling and each tab's own clipboard. Results with
// required fields come before the all-optional one, which would match and drop their fields.
const actResultFields = { ...presentationFields, ...ObservationFields };
const PreviewActResults = [
  Schema.Struct({ ...PreviewAutomationSelectResult.fields, ...actResultFields }),
  Schema.Struct({ ...PreviewAutomationCopyResult.fields, ...actResultFields }),
  Schema.Struct({ ...PreviewAutomationPasteResult.fields, ...actResultFields }),
  Schema.Struct({
    ...PreviewActionResult.fields,
    ...PreviewAutomationScrollResult.fields,
    ...ObservationFields,
  }),
] as const;
// SCIENT-FORK:END

const browserTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const safeBrowserTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const readonlyBrowserTool = <T extends Tool.Any>(tool: T): T =>
  safeBrowserTool(tool).annotate(Tool.Readonly, true).annotate(Tool.Idempotent, true) as T;

const PreviewStatusTool = Tool.make("preview_status", {
  // SCIENT-FORK:START — Prefer Scient and use shared Chrome tabs when relevant.
  description:
    "Scient tabs and profiles by default. Act in any thread tab. On control.intervention use preview_snapshot, then resume from user edits. Use browser=chrome without asking again if requested or a shared sign-in or tab helps. preview_open(url, profileId) creates, preview_open(tabId) borrows.",
  parameters: Schema.Struct({
    ...PreviewAutomationTabTargetInput.fields,
    browser: Schema.optional(Schema.Literal("chrome")),
  }),
  // SCIENT-FORK:END
  success: PreviewAutomationStatus,
  failure: PreviewToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Get preview status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// `url` already covers websites, so open only adds the dev-server target.
const EnvironmentPortTarget = BrowserNavigationTarget.members[1];

const PreviewOpenTool = browserTool(
  Tool.make("preview_open", {
    description:
      // SCIENT-FORK: Keep the built-in browser the default.
      "Reuse Scient tab unless tabId or reuseExistingTab=false (parallel: false then your tabId). Dev server: target. Background: open=false. Chrome: url + exact profileId from preview_status(browser=chrome).",
    parameters: PreviewAutomationOpenInput.mapFields(
      (fields) => ({ ...fields, target: Schema.optional(EnvironmentPortTarget) }),
      { unsafePreserveChecks: true },
    ),
    // SCIENT-FORK
    success: Schema.Union([InterruptedAction, PreviewAutomationStatus]),
    failure: PreviewToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Open browser preview")
    .annotate(Tool.Destructive, false),
);

const PreviewDialogTool = browserTool(
  Tool.make("preview_dialog", {
    description:
      "Answer `preview_status` dialogs. HTTP sign-in is user-only. Dismiss it with its `authChallengeId`.",
    parameters: PreviewAutomationDialogInput,
    success: PreviewAutomationStatus,
    failure: PreviewToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Resolve browser dialog"),
);

const PreviewNavigateTool = safeBrowserTool(
  Tool.make("preview_navigate", {
    description:
      "Navigate with either `url` or `target:{kind:'environment-port',port}` for a dev server.",
    parameters: PreviewAutomationNavigateInput,
    // SCIENT-FORK
    success: Schema.Union([InterruptedAction, PreviewAutomationStatus]),
    failure: PreviewToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Navigate browser preview"),
);

const PreviewResizeTool = safeBrowserTool(
  Tool.make("preview_resize", {
    description:
      "Resize CSS only: {mode:'fill'}, {mode:'freeform',width,height}, or {mode:'preset',preset,orientation}.",
    parameters: PreviewAutomationResizeInput,
    success: Schema.Struct({ ...PreviewAutomationResizeResult.fields, ...presentationFields }),
    failure: PreviewToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Resize browser viewport")
    .annotate(Tool.Idempotent, true),
);

const PreviewSetAppearanceTool = safeBrowserTool(
  Tool.make("preview_set_appearance", {
    description: "Set `prefers-color-scheme` to 'dark', 'light', or 'system' to reset.",
    parameters: PreviewAutomationSetColorSchemeInput,
    success: Schema.Struct({
      ...PreviewAutomationSetColorSchemeResult.fields,
      ...presentationFields,
    }),
    failure: PreviewToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Set preview appearance")
    .annotate(Tool.Idempotent, true),
);

// Not read-only: save=true writes the screenshot to disk.
export const PreviewSnapshotTool = safeBrowserTool(
  Tool.make("preview_snapshot", {
    // SCIENT-FORK: agents act in any of the thread's tabs.
    description:
      "Use it only when the current request asks for browser work, including checking an edit in the browser. Never use it unasked to verify your own edit, or to repeat a snapshot from an earlier turn. Works on a tab the user is driving. Returns page state, elements, diagnostics, and screenshot size. Target one element with `locator='aria-ref=<ref>'` from `accessibilityTree`, even in frames. Refs die on navigation, a new snapshot, or handoff. A large page is cut, keeping what is on screen; `query` finds rows, sections or controls anywhere on it, and `preview_evaluate` reads more. To show a screenshot when asked: `save=true`, then embed ![alt](screenshotPath).",
    parameters: Schema.Struct({
      ...PreviewAutomationTabTargetInput.fields,
      // SCIENT-FORK
      query: PreviewAutomationSnapshotInput.fields.query,
      includeImage: Schema.optional(
        Schema.Boolean.annotate({
          description: "Default false. True only to see the page.",
        }),
      ),
      save: Schema.optional(
        Schema.Boolean.annotate({
          description: "Write PNG, return `screenshotPath`.",
        }),
      ),
    }),
    success: Schema.Union([
      PreviewAutomationSnapshot,
      PreviewAutomationSnapshotMetadata,
      PreviewAutomationSnapshotPixels,
    ]),
    failure: PreviewToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Inspect browser page"),
);

const PreviewActTool = browserTool(
  Tool.make("preview_act", {
    description:
      // SCIENT-FORK: A Chrome input can pause for a dialog.
      "Act on the chosen tab. `observe` also returns the page the action leaves. Answer a returned `dialog` with `preview_dialog`. Target with `locator='aria-ref=<ref>'` from `preview_snapshot`; `x` and `y` go together. `timeoutMs` defaults to 15000; unset, a click or typing is refused after 3 seconds if an idle page has no usable target. click: `button`, `clickCount` 1 to 3. type: literal `text`, `clear=true` replaces it. hover: shows menus or tooltips. select: `values` in one native <select>, by value or label; for a custom dropdown, click it open, then click the option. drag: `source` onto `target`. upload: absolute `paths` answer the file picker `preview_status` reports, [] cancels it, or a `locator` sets an <input type=file>. press: one `key`, such as 'Enter', with `modifiers`, to the focused element; click a field first to focus it. scroll: wheel over a locator, `x`/`y` or the center; positive `deltaY` scrolls down, `deltaX` right. copy/cut return the focused selection's `formats` by MIME type; paste sends `formats` ({mime: text}) or the tab's last copy to the focus. These and Cmd/Ctrl+C/X/V use the tab's own clipboard, never the user's.",
    parameters: PreviewAutomationActInput,
    success: Schema.Union([
      // SCIENT-FORK
      InterruptedAction,
      // SCIENT-FORK
      ...PreviewActResults,
    ]),
    failure: PreviewToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Act in preview page"),
);

/** Wrap non-objects: MCP requires object structuredContent, and Claude Code rejects invalid results entirely. */
export const PreviewEvaluateResult = Schema.Struct({
  ...presentationFields,
  // SCIENT-FORK:START — A result over 64 KB comes as a file.
  value: Schema.optional(
    Schema.Unknown.annotate({
      description: "The JSON-serializable value the expression produced, or null.",
    }),
  ),
  valuePath: Schema.optional(Schema.String),
  valueBytes: Schema.optional(Schema.Int),
  // SCIENT-FORK:END
});

const PreviewEvaluateTool = browserTool(
  Tool.make("preview_evaluate", {
    // SCIENT-FORK: agents act in any of the thread's tabs.
    description:
      // SCIENT-FORK: long scripts return a job to wait on; large results a file.
      "Run JavaScript in the page. It can change page state. Returns `{value}`, or over 64 KB `{valuePath}`, a file. A script still running at `timeoutMs` keeps going; wait with the `jobId` the error names. To read a tab the user drives, use `preview_snapshot`. Page tools write only on user request. Show results with `html_render`, never page tools.",
    parameters: PreviewAutomationEvaluateInput,
    // SCIENT-FORK
    success: Schema.Union([InterruptedAction, PreviewEvaluateResult]),
    failure: PreviewToolFailure,
    // SCIENT-FORK
    dependencies: [...dependencies, FileSystem.FileSystem, Path.Path, ServerConfig.ServerConfig],
  }).annotate(Tool.Title, "Evaluate JavaScript in preview"),
);

const PreviewWaitForTool = readonlyBrowserTool(
  Tool.make("preview_wait_for", {
    description:
      "Wait until all given locator, selector, text, and URL conditions match in the chosen tab.",
    parameters: PreviewAutomationWaitForInput,
    success: PreviewActionResult,
    failure: PreviewToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Wait for preview page condition"),
);

const PreviewRecordingStartTool = safeBrowserTool(
  Tool.make("preview_recording_start", {
    description: "Start recording the chosen tab.",
    parameters: PreviewAutomationTabTargetInput,
    success: Schema.Struct({
      ...PreviewAutomationRecordingStatus.fields,
      maxSizeBytes: Schema.Int,
      ...presentationFields,
    }),
    failure: PreviewToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Start browser recording"),
);

const PreviewRecordingStopTool = safeBrowserTool(
  Tool.make("preview_recording_stop", {
    description:
      "Stop recording the chosen tab. Returns a local path to the recording file (max 50 MiB).",
    parameters: PreviewAutomationTabTargetInput,
    success: Schema.Struct({ ...PreviewAutomationRecordingArtifact.fields, ...presentationFields }),
    failure: PreviewToolFailure,
    dependencies: [...dependencies, FileSystem.FileSystem, ServerConfig.ServerConfig],
  }).annotate(Tool.Title, "Stop browser recording"),
);

export const PreviewToolkit = Toolkit.make(
  PreviewDialogTool,
  PreviewStatusTool,
  PreviewOpenTool,
  PreviewNavigateTool,
  PreviewResizeTool,
  PreviewSetAppearanceTool,
  PreviewSnapshotTool,
  PreviewActTool,
  PreviewEvaluateTool,
  PreviewWaitForTool,
  PreviewRecordingStartTool,
  PreviewRecordingStopTool,
);

export const PreviewStandardToolkit = Toolkit.make(
  PreviewDialogTool,
  PreviewStatusTool,
  PreviewOpenTool,
  PreviewNavigateTool,
  PreviewResizeTool,
  PreviewSetAppearanceTool,
  PreviewActTool,
  PreviewEvaluateTool,
  PreviewWaitForTool,
  PreviewRecordingStartTool,
  PreviewRecordingStopTool,
);

export const PreviewSnapshotToolkit = Toolkit.make(PreviewSnapshotTool);
