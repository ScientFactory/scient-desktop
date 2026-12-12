import type { ChatSurfaceDepartureGuards } from "../../scient/fileSurfaces/useChatSurfaceSaveGuards";
import {
  copyFilePathToClipboard,
  resolveFilePathCopyValue,
  type FilePathCopyFormat,
  type FileSurfacePath,
} from "../files/filePathClipboard";
import { msg } from "gt-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import type { ThreadPreviewState } from "../../previewStateStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  type DeviceServiceState,
  type ScopedThreadRef,
  type PreviewSessionSnapshot,
  type ServerSettings,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadComposer, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { readThreadShell } from "../../state/entities";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useEffect } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useDiffPanelStore } from "../../diffPanelStore";
import { type ThreadPanelPresentation } from "../../rightPanelLayout";
import {
  selectSelectedRightPanelSurface,
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  type FileTabMode,
  type RightPanelSurface,
  useRightPanelStore,
  withPullRequestUrlHost,
} from "../../rightPanelStore";
import { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { setActivePreviewTab } from "../../previewStateStore";
import { isBrowserSettingsReadError } from "../../browser/openFileInPreview";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { focusActivePanelTerminal, focusTerminal } from "../../lib/terminalFocus";
import { subscribePreviewAction } from "../preview/previewActionBus";
import {
  dockFloatingPreviewInPanel,
  floatPanelSurfaceOnClose,
  panelBrowserTabId,
  panelSurfaceMiniPlayerSource,
} from "../preview/agentOpenedPreviews";
import { getClientSettings } from "../../hooks/useSettings";
import type { threadPullRequestPanelTarget } from "../pullRequest/pullRequestDetail.logic";
import { readLoadedDeviceState } from "../../state/device";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { openDeviceSetupDialog } from "./ChatOverlayHosts";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ChatShortcutCommands } from "./useChatShortcuts";
interface RightPanelActionsInput {
  readonly diffAvailable: boolean;
  readonly activeWorkspaceRoot: string | undefined;
  readonly runAfterPendingFileSave: ChatSurfaceDepartureGuards["runAfterPendingFileSave"];
  readonly openFileSurfaceNow: (relativePath: string, tabMode?: FileTabMode) => void;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly activeRightPanelSurface: RightPanelSurface | null;
  readonly activePreviewState: ThreadPreviewState;
  readonly serverSettings: ServerSettings | null;
  readonly pullRequestPanelTarget: ReturnType<typeof threadPullRequestPanelTarget> | null;
  readonly threadPanelPresentation: ThreadPanelPresentation;
  /** A side chat pane; the main view already answers preview bus actions. */
  readonly embedded: boolean;
  readonly browserAvailable: boolean;
  readonly canOperatePreview: boolean;
  readonly diffOpen: boolean;
  readonly previewPanelOpen: boolean;
  readonly rightPanelOpen: boolean;
  readonly canMaximizeRightPanel: boolean;
  readonly rightPanelMaximized: boolean;
  readonly supportsPullRequests: boolean;
  readonly pullRequestsSurfaceAvailable: boolean;
  readonly subagentsSurfaceAvailable: boolean;
  readonly onDiffPanelOpen: (() => void) | undefined;
}

export function needsDeviceSetup(
  loadedState: Pick<DeviceServiceState, "onboardingCompleted" | "hostStatus"> | null,
  serverSettings: Pick<ServerSettings, "enableDeviceSupport" | "deviceOnboardingCompleted"> | null,
): boolean {
  return loadedState !== null
    ? !loadedState.onboardingCompleted || loadedState.hostStatus === "disabled"
    : !serverSettings?.enableDeviceSupport || !serverSettings.deviceOnboardingCompleted;
}

/**
 * Opening, closing, and arranging the right panel's surfaces: browser, diff, files, pull
 * requests, device, and terminal tabs.
 */
export function useRightPanelActions(input: RightPanelActionsInput) {
  const {
    activeThreadRef,
    activeRightPanelSurface,
    activePreviewState,
    serverSettings,
    pullRequestPanelTarget,
    threadPanelPresentation,
    embedded,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    previewPanelOpen,
    rightPanelOpen,
    canMaximizeRightPanel,
    rightPanelMaximized,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    subagentsSurfaceAvailable,
    onDiffPanelOpen,
  } = input;

  const { diffAvailable, activeWorkspaceRoot, runAfterPendingFileSave, openFileSurfaceNow } = input;
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const onToggleDiff = () => {
    if (!activeThreadRef) return false;
    const { byThreadKey, toggle } = useRightPanelStore.getState();
    const { surfaces } = selectThreadRightPanelState(byThreadKey, activeThreadRef);
    // Without a Git diff, only a retained tool-call diff still has something to show.
    const retainsToolCallDiff =
      surfaces.some((surface) => surface.kind === "diff") &&
      useDiffPanelStore.getState().byThreadKey[scopedThreadKey(activeThreadRef)]?.kind ===
        "tool-call";
    if (!diffAvailable && !diffOpen && !retainsToolCallDiff) return false;
    // SCIENT-FORK:START — a pending file save settles first, and the shortcut opens unstaged
    // changes; with no Git diff, the retained tool-call diff stays selected.
    runAfterPendingFileSave("diff", () => {
      if (!diffOpen) {
        if (diffAvailable) useDiffPanelStore.getState().selectGitScope(activeThreadRef, "unstaged");
        onDiffPanelOpen?.();
      }
      toggle(activeThreadRef, "diff");
    });
    // SCIENT-FORK:END
  };
  const createBrowserSurface = (profileId?: string, duplicateFrom?: PreviewSessionSnapshot) => {
    if (!activeThreadRef || !canOperatePreview) return;
    runAfterPendingFileSave(null, () => {
      void addBrowserSurface({
        threadRef: activeThreadRef,
        openPreview,
        ...(profileId === undefined ? {} : { profileId }),
        ...(duplicateFrom === undefined ? {} : { duplicateFrom }),
      }).then((result) => {
        if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
        const error = squashAtomCommandFailure(result);
        if (isBrowserSettingsReadError(error)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: m(msg("Unable to open browser")),
              description: errorDisplayMessage(error, m) ?? error.message,
            }),
          );
        }
      });
    });
  };
  const createBrowserSurfaceStable = useStableCallback(createBrowserSurface);
  const openDiffSurface = (scope: "branch" | "unstaged") => {
    if (!activeThreadRef || !diffAvailable) return;
    runAfterPendingFileSave("diff", () => {
      useDiffPanelStore.getState().selectGitScope(activeThreadRef, scope);
      useRightPanelStore.getState().open(activeThreadRef, "diff");
      onDiffPanelOpen?.();
    });
  };
  const addDiffSurfaceStable = useStableCallback(() => openDiffSurface("unstaged"));
  const openChangesFromThreadPanelStable = useStableCallback(() => openDiffSurface("branch"));
  const addFilesSurface = () => {
    if (!activeThreadRef || activeWorkspaceRoot === undefined) return;
    runAfterPendingFileSave("files", () => {
      useRightPanelStore.getState().open(activeThreadRef, "files");
    });
  };
  const addFilesSurfaceStable = useStableCallback(addFilesSurface);
  const addPullRequestsSurface = () => {
    if (!activeThreadRef || !pullRequestsSurfaceAvailable) return;
    runAfterPendingFileSave("pull-requests", () => {
      useRightPanelStore.getState().open(activeThreadRef, "pull-requests");
    });
  };
  const addPullRequestsSurfaceStable = useStableCallback(addPullRequestsSurface);
  const addSubagentsSurface = () => {
    if (!activeThreadRef || !subagentsSurfaceAvailable) return;
    useRightPanelStore.getState().open(activeThreadRef, "subagents");
  };
  const addSubagentsSurfaceStable = useStableCallback(addSubagentsSurface);
  const addDeviceSurface = () => {
    if (!activeThreadRef) return;
    if (needsDeviceSetup(readLoadedDeviceState(activeThreadRef.environmentId), serverSettings)) {
      openDeviceSetupDialog(scopedThreadKey(activeThreadRef));
      return;
    }
    runAfterPendingFileSave("device", () => {
      useRightPanelStore.getState().open(activeThreadRef, "device");
    });
  };
  const addDeviceSurfaceStable = useStableCallback(addDeviceSurface);
  const openFileSurface = (relativePath: string, tabMode?: FileTabMode) => {
    runAfterPendingFileSave(`file:${relativePath}`, () => {
      openFileSurfaceNow(relativePath, tabMode);
    });
  };
  const openFileSurfaceStable = useStableCallback(openFileSurface);
  const keepFileSurface = (relativePath: string) => {
    if (!activeThreadRef) return;
    useRightPanelStore.getState().keepFile(activeThreadRef, relativePath);
  };
  const keepFileSurfaceStable = useStableCallback(keepFileSurface);
  const closePreviewPanel = () => {
    if (!activeThreadRef) return;
    runAfterPendingFileSave(null, () => {
      const source = panelSurfaceMiniPlayerSource(activeRightPanelSurface);
      if (source) {
        floatPanelSurfaceOnClose(activeThreadRef, source, {
          autoShowFloatingPreview: getClientSettings().browserAutoShowFloatingPreview,
          previewState: activePreviewState,
          deviceState:
            source.kind === "device" ? readLoadedDeviceState(activeThreadRef.environmentId) : null,
        });
      }
      useRightPanelStore.getState().setMaximized(activeThreadRef, false);
      useRightPanelStore.getState().close(activeThreadRef);
    });
  };
  const closePreviewPanelStable = useStableCallback(closePreviewPanel);
  const togglePreviewPanel = () => {
    if (!activeThreadRef || !browserAvailable) return;
    if (previewPanelOpen) {
      closePreviewPanel();
      return;
    }
    if (!canOperatePreview) return;
    const panelSurface = selectSelectedRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      activeThreadRef,
    );
    const tabId = panelBrowserTabId(
      activePreviewState,
      panelSurface?.kind === "preview" ? panelSurface.resourceId : null,
    );
    if (tabId) {
      runAfterPendingFileSave(null, () => {
        useRightPanelStore.getState().openBrowser(activeThreadRef, tabId);
        dockFloatingPreviewInPanel(activeThreadRef);
      });
    } else {
      createBrowserSurface();
    }
  };
  const togglePreviewPanelStable = useStableCallback(togglePreviewPanel);
  const activateRightPanelSurface = (surface: RightPanelSurface) => {
    if (!activeThreadRef) return;
    runAfterPendingFileSave(surface.id, () => {
      useRightPanelStore.getState().activateSurface(activeThreadRef, surface.id);
      dockFloatingPreviewInPanel(activeThreadRef);
      if (surface.kind === "preview" && surface.resourceId) {
        setActivePreviewTab(activeThreadRef, surface.resourceId);
      }
      if (surface.kind === "terminal") {
        focusTerminal(activeThreadRef, surface.activeTerminalId);
      }
      if (surface.kind === "thread") {
        const kind = sideThreadKindOf(
          readThreadShell(scopeThreadRef(activeThreadRef.environmentId, surface.threadId)),
        );
        // A thread with no composer, or one not known yet, takes focus as any other tab does.
        requestWorkspaceFocus(
          kind !== null && sideThreadComposer(kind) === "composer"
            ? {
                area: "panel",
                selector: `[data-side-chat-pane="${CSS.escape(surface.threadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
              }
            : { area: "panel" },
        );
      }
      if (surface.kind === "diff" && !diffOpen) {
        onDiffPanelOpen?.();
      }
    });
  };
  const activateRightPanelSurfaceStable = useStableCallback(activateRightPanelSurface);
  const toggleRightPanel = () => {
    if (!activeThreadRef) return;
    if (rightPanelOpen) {
      closePreviewPanel();
      return;
    }
    useRightPanelStore.getState().toggleVisibility(activeThreadRef);
    dockFloatingPreviewInPanel(activeThreadRef);
    focusActivePanelTerminal(activeThreadRef);
  };
  const toggleRightPanelStable = useStableCallback(toggleRightPanel);
  const toggleThreadPanel = () => {
    if (!activeThreadRef) return;
    const store = useRightPanelStore.getState();
    if (threadPanelPresentation === "inline") {
      const open = selectThreadPanelOpen(
        store.threadPanelVisibilityByThreadKey,
        activeThreadRef,
        "inline",
      );
      if (!open) requestWorkspaceFocus({ area: "details" });
      else if (document.activeElement?.closest('[data-workspace-area="details"]'))
        requestWorkspaceContentFocus();
    }
    store.toggleThreadPanel(activeThreadRef, threadPanelPresentation);
  };
  const toggleThreadPanelStable = useStableCallback(toggleThreadPanel);
  const toggleRightPanelMaximized = () => {
    if (!activeThreadRef) return;
    if (!rightPanelOpen) {
      // A closed panel opens straight into maximized.
      requestWorkspaceFocus({ area: "panel" });
      useRightPanelStore.getState().requestMaximize(activeThreadRef);
      toggleRightPanel();
      return;
    }
    if (!canMaximizeRightPanel) return;
    if (!rightPanelMaximized) requestWorkspaceFocus({ area: "panel" });
    useRightPanelStore.getState().setMaximized(activeThreadRef, !rightPanelMaximized);
  };
  const toggleRightPanelMaximizedStable = useStableCallback(toggleRightPanelMaximized);
  const moveRightPanelSurfaces = (surfaceIds: readonly string[], targetId: string) => {
    if (activeThreadRef)
      useRightPanelStore.getState().moveSurfaces(activeThreadRef, surfaceIds, targetId);
  };
  const moveRightPanelSurfacesStable = useStableCallback(moveRightPanelSurfaces);
  const copyRightPanelFilePath = (path: FileSurfacePath, format: FilePathCopyFormat) => {
    const value = resolveFilePathCopyValue({
      path,
      workspaceRoot: activeWorkspaceRoot,
      format,
    });
    if (value === null) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to copy full path")),
          description: m(msg("This thread has no active workspace path.")),
        }),
      );
      return;
    }
    void copyFilePathToClipboard({ value, format });
  };
  const copyRightPanelFilePathStable = useStableCallback(copyRightPanelFilePath);
  const addPullRequestSurface = () => {
    if (!supportsPullRequests || activeThreadRef === null || pullRequestPanelTarget === null)
      return;
    runAfterPendingFileSave("pull-request", () => {
      useRightPanelStore
        .getState()
        .openPullRequest(activeThreadRef, withPullRequestUrlHost(pullRequestPanelTarget));
    });
  };
  const addPullRequestSurfaceStable = useStableCallback(addPullRequestSurface);
  const onOpenToolDiffStable = useStableCallback((target: ToolCallDiffTarget) => {
    if (!activeThreadRef) return;
    runAfterPendingFileSave("diff", () => {
      useDiffPanelStore.getState().selectToolCall(activeThreadRef, target);
      useRightPanelStore.getState().open(activeThreadRef, "diff");
      onDiffPanelOpen?.();
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the preview action bus to toggle the preview panel
  useEffect(
    () =>
      embedded
        ? undefined
        : subscribePreviewAction((action) => {
            if (action === "toggle-panel") togglePreviewPanelStable();
          }),
    [embedded, togglePreviewPanelStable],
  );

  const shortcuts = {
    "rightPanel.toggle": () => toggleRightPanel(),
    "rightPanel.toggleMaximized": ({ event }) => {
      if (!event.repeat) toggleRightPanelMaximized();
    },
    "threadPanel.toggle": () => toggleThreadPanel(),
    "diff.toggle": () => onToggleDiff(),
  } satisfies ChatShortcutCommands;

  return {
    shortcuts,
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    addSubagentsSurfaceStable,
    closePreviewPanelStable,
    copyRightPanelFilePathStable,
    createBrowserSurface,
    createBrowserSurfaceStable,
    keepFileSurfaceStable,
    moveRightPanelSurfacesStable,
    onOpenToolDiffStable,
    openChangesFromThreadPanelStable,
    openFileSurfaceStable,
    toggleRightPanelMaximizedStable,
    toggleRightPanelStable,
    toggleThreadPanelStable,
  };
}
