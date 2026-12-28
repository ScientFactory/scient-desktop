import type { AssetCreateUrlResult, AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PreviewOpenInput, PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isWorkspaceBrowserPreviewPath,
  isWorkspacePdfPreviewPath,
} from "@t3tools/shared/filePreview";
import {
  type AtomCommandResult,
  mapAtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { isPreviewAvailableFor, previewRuntimeFor } from "~/browser/previewRuntime";
import {
  applyPreviewServerSnapshot,
  readThreadPreviewState,
  rememberPreviewUrl,
  setActivePreviewTab,
  updatePreviewServerSnapshot,
} from "~/previewStateStore";
import {
  rightPanelHostRef,
  selectSelectedRightPanelSurface,
  // SCIENT-FORK
  selectThreadRightPanelState,
  startPanelOpen,
  useRightPanelStore,
} from "~/rightPanelStore";
import { useHtmlPdfSourceStore } from "~/scient/documentExport/htmlPdfSourceStore";
import { resolveBrowserDefaults } from "./browserDefaults";
import { getMessages, msg } from "gt-react";
import { markedTextEnglish, type MarkedText } from "@t3tools/client-runtime/errors";
// SCIENT-FORK:START — Scient Accounts: choose the profile a new tab opens in.
import { openProfileId } from "~/scient/accounts/openProfile";
// SCIENT-FORK:END

export const isBrowserPreviewFile = (path: string): boolean => /\.(?:html?|pdf)$/i.test(path);

// SCIENT-FORK:START — HTML stays browser-first; PDFs route to the Scient file surface.
export function isTrackableWorkspaceHtml(path: string): boolean {
  return isWorkspaceBrowserPreviewPath(path) && !isWorkspacePdfPreviewPath(path);
}

/**
 * HTML workspace links keep T3's browser-first behavior. PDF links instead
 * mount the Scient file surface, which owns the range-aware PDF reader. Users
 * can still explicitly open a PDF in the integrated browser from that surface.
 */
export function resolveWorkspaceFileLinkOpenTarget(path: string): "browser" | "file" {
  const sourcePath = path.split(/[?#]/u, 1)[0] ?? "";
  return isWorkspaceBrowserPreviewPath(sourcePath) && !isWorkspacePdfPreviewPath(sourcePath)
    ? "browser"
    : "file";
}
// SCIENT-FORK:END

export class BrowserPreviewUnavailableError extends Schema.TaggedError<BrowserPreviewUnavailableError>()(
  "BrowserPreviewUnavailableError",
  { message: Schema.String },
) {}

export class BrowserSettingsReadError extends Schema.TaggedError<BrowserSettingsReadError>()(
  "BrowserSettingsReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Saved browser settings could not be loaded.")];
  }
}

export const isBrowserSettingsReadError = Schema.is(BrowserSettingsReadError);

export type OpenPreviewMutation<E = unknown> = (input: {
  readonly environmentId: EnvironmentId;
  readonly input: PreviewOpenInput;
}) => Promise<AtomCommandResult<PreviewSessionSnapshot, E>>;

function workspaceFilePreviewAssetResource(input: {
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly threadRef: ScopedThreadRef;
  readonly filePath: string;
}): AssetResource {
  return {
    _tag: "workspace-file",
    cwd: input.workspaceRoot,
    relativePath: input.relativePath,
    // Retain the legacy pair so this client can still open persisted-thread
    // previews when it is connected to an older server.
    threadId: input.threadRef.threadId,
    path: input.filePath,
  };
}

export async function openUrlInPreview<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly url: string;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly profileId?: PreviewOpenInput["profileId"];
  readonly background?: boolean;
  readonly onOpened?: (snapshot: PreviewSessionSnapshot) => void;
  // SCIENT-FORK:START — preserve an originating file-link intent across Browser awaits.
  readonly isCurrent?: () => boolean;
  // SCIENT-FORK:END
  /** From `startPanelOpen`, when the open began before this call. */
  readonly openPanel?: ReturnType<typeof startPanelOpen>;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  // Read before any await: a side chat pane that unmounts meanwhile drops its host mapping.
  const threadRef = rightPanelHostRef(input.threadRef);
  const openPanel = input.openPanel ?? startPanelOpen();
  // SCIENT-FORK:START — stale opens must not navigate or trigger a fallback.
  if (input.isCurrent?.() === false) return AsyncResult.success(undefined);
  const defaults = await resolveBrowserDefaults().catch(
    (cause: unknown) => new BrowserSettingsReadError({ cause }),
  );
  if (input.isCurrent?.() === false) return AsyncResult.success(undefined);
  // SCIENT-FORK:END
  if (isBrowserSettingsReadError(defaults)) {
    return AsyncResult.failure(Cause.fail(defaults));
  }
  // SCIENT-FORK:START — Scient Accounts: the site's, conversation's or project's profile.
  const profileId = input.profileId ?? (await openProfileId(threadRef, input.url, defaults));
  if (input.isCurrent?.() === false) return AsyncResult.success(undefined);
  // SCIENT-FORK:END
  const runtime = previewRuntimeFor(threadRef.environmentId);
  const previousActiveTabId = readThreadPreviewState(threadRef).activeTabId;
  // The server changes the active tab, not panel selection; selection changes come from the user.
  const selectedSurface = () =>
    selectSelectedRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef)?.id ??
    null;
  const surfaceBeforeOpen = selectedSurface();
  const result = await input.openPreview({
    environmentId: threadRef.environmentId,
    input: {
      threadId: threadRef.threadId,
      url: input.url,
      viewport: defaults.viewport,
      profileId,
      ...(runtime === undefined
        ? {}
        : { runtime, zoomFactor: defaults.zoomFactor, colorScheme: defaults.appearance }),
    },
  });
  // SCIENT-FORK:START — the user may have selected another surface during openPreview.
  if (input.isCurrent?.() === false) return AsyncResult.success(undefined);
  // SCIENT-FORK:END
  return mapAtomCommandResult(result, (snapshot) => {
    rememberPreviewUrl(threadRef, input.url);
    if (input.background) {
      updatePreviewServerSnapshot(threadRef, snapshot);
      // SCIENT-FORK:START — a desktop window lists only the tabs it added itself
      // (followPreviewSessions), so this open adds its own, behind the current one. The tabs
      // already shown are named too: a tab left out is closed, and their sessions may not be
      // listed yet.
      const panels = useRightPanelStore.getState();
      const shown = selectThreadRightPanelState(panels.byThreadKey, threadRef).surfaces.flatMap(
        (surface) => (surface.kind === "preview" && surface.resourceId ? [surface.resourceId] : []),
      );
      panels.reconcileBrowserSurfaces(threadRef, [...new Set([...shown, snapshot.tabId])]);
      // SCIENT-FORK:END
      // Restore focus unless the user picked a tab while opening this one.
      if (
        previousActiveTabId &&
        readThreadPreviewState(threadRef).activeTabId === snapshot.tabId &&
        selectedSurface() === surfaceBeforeOpen
      ) {
        setActivePreviewTab(threadRef, previousActiveTabId);
      }
      return;
    }
    applyPreviewServerSnapshot(threadRef, snapshot);
    openPanel(() => useRightPanelStore.getState().openBrowser(threadRef, snapshot.tabId));
    input.onOpened?.(snapshot);
  });
}

export async function openFileInPreview<AssetError, PreviewError>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot?: string;
  readonly filePath: string;
  readonly httpBaseUrl: string;
  readonly createAssetUrl: (input: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly resource: AssetResource };
  }) => Promise<AtomCommandResult<AssetCreateUrlResult, AssetError>>;
  readonly openPreview: OpenPreviewMutation<PreviewError>;
  // SCIENT-FORK:START — the chat click owns intent through authorization too.
  readonly isCurrent?: () => boolean;
  // SCIENT-FORK:END
}): Promise<
  AtomCommandResult<
    void,
    AssetError | PreviewError | BrowserPreviewUnavailableError | BrowserSettingsReadError
  >
> {
  // SCIENT-FORK:START — a superseded click cannot mint or open a new capability.
  if (input.isCurrent?.() === false) return AsyncResult.success(undefined);
  // SCIENT-FORK:END
  if (!isPreviewAvailableFor(input.threadRef.environmentId)) {
    return AsyncResult.failure(
      Cause.fail(
        new BrowserPreviewUnavailableError({
          message: (await getMessages())(
            msg("The integrated browser is unavailable in this runtime."),
          ),
        }),
      ),
    );
  }
  const hostRef = rightPanelHostRef(input.threadRef);
  const openPanel = startPanelOpen();
  const workspaceRelativePath =
    input.workspaceRoot === undefined
      ? undefined
      : mediaFileReference(input.filePath, input.workspaceRoot).relativePath;
  const resource: AssetResource =
    workspaceRelativePath === undefined || input.workspaceRoot === undefined
      ? {
          _tag: "media-file",
          threadId: input.threadRef.threadId,
          path: input.filePath,
        }
      : workspaceFilePreviewAssetResource({
          ...input,
          workspaceRoot: input.workspaceRoot,
          relativePath: workspaceRelativePath,
        });
  const assetResult = await input.createAssetUrl({
    environmentId: input.threadRef.environmentId,
    input: { resource },
  });
  // SCIENT-FORK:START — authorization may finish after another link or panel action.
  if (input.isCurrent?.() === false) return AsyncResult.success(undefined);
  // SCIENT-FORK:END
  if (assetResult._tag === "Failure") {
    return AsyncResult.failure(assetResult.cause);
  }
  const assetUrl = resolveAssetUrl(input.httpBaseUrl, assetResult.value.relativeUrl);
  if (assetUrl === null) {
    return AsyncResult.failure(
      Cause.die(new Error("The environment returned an invalid asset URL.")),
    );
  }
  return openUrlInPreview({
    threadRef: hostRef,
    url: assetUrl,
    openPreview: input.openPreview,
    openPanel,
    // SCIENT-FORK:START — pass the same predicate, never claim a second intent.
    ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
    // SCIENT-FORK:END
    onOpened: (snapshot) => {
      if (
        input.workspaceRoot === undefined ||
        workspaceRelativePath === undefined ||
        !isTrackableWorkspaceHtml(workspaceRelativePath)
      ) {
        return;
      }
      useHtmlPdfSourceStore.getState().bind({
        // SCIENT-FORK:START — the tab lives in the panel's thread, which reads the relation.
        threadRef: hostRef,
        // SCIENT-FORK:END
        tabId: snapshot.tabId,
        authorizedUrl: assetUrl,
        source: {
          _tag: "workspace-html",
          environmentId: input.threadRef.environmentId,
          workspaceRoot: input.workspaceRoot,
          relativePath: workspaceRelativePath,
          absolutePath: assetResult.value.sourcePath ?? input.filePath,
        },
      });
    },
  });
}
