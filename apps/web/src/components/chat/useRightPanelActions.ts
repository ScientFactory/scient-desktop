import type { ChatSurfaceDepartureGuards } from "../../scient/fileSurfaces/useChatSurfaceSaveGuards";
import {
  copyFilePathToClipboard,
  resolveFilePathCopyValue,
  type FilePathCopyFormat,
  type FileSurfacePath,
} from "../files/filePathClipboard";
import { useMessages, msg } from "gt-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { DeviceServiceState } from "@t3tools/contracts/device";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import type { ServerSettings } from "@t3tools/contracts/settings";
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
import { closeRightPanel } from "../../lib/closeRightPanel";
import { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { readThreadPreviewState, setActivePreviewTab } from "../../previewStateStore";
import { isBrowserSettingsReadError } from "../../browser/openFileInPreview";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { focusActivePanelTerminal, focusTerminal } from "../../lib/terminalFocus";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { subscribePreviewAction } from "../preview/previewActionBus";
import { dockFloatingPreviewInPanel, panelBrowserTabId } from "../preview/agentOpenedPreviews";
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
  const m = useMessages();
  const {
    activeThreadRef,
    activeRightPanelSurface,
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
  // The window that shows this chat, whose panel and focus these actions move.
  const view = useOwnerWindow();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const onToggleDiff = () => {
    if (!activeThreadRef) return false;
    const { byThreadKey, open, close } = useRightPanelStore.getState();
    const { surfaces } = selectThreadRightPanelState(byThreadKey, activeThreadRef);
    // Without a Git diff, only a retained tool-call diff still has something to show.
    const retainsToolCallDiff =
      surfaces.some((surface) => surface.kind === "diff") &&
      useDiffPanelStore.getState().byThreadKey[scopedThreadKey(activeThreadRef)]?.kind ===
        "tool-call";
    if (!diffAvailable && !diffOpen && !retainsToolCallDiff) return false;
    // SCIENT-FORK:START — settle a pending file save before switching panels.
    runAfterPendingFileSave("diff", () => {
      if (diffOpen) return close(activeThreadRef);
      onDiffPanelOpen?.();
      open(activeThreadRef, "diff");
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
  const openDiffSurface = () => {
    if (!activeThreadRef || !diffAvailable) return;
    runAfterPendingFileSave("diff", () => {
      useDiffPanelStore.getState().selectDefaultScope(activeThreadRef);
      useRightPanelStore.getState().open(activeThreadRef, "diff");
      onDiffPanelOpen?.();
    });
  };
  const addDiffSurfaceStable = useStableCallback(openDiffSurface);
  const openChangesFromThreadPanel = (
    repositoryPath: string | null,
    scope: "branch" | "unstaged",
  ) => {
    if (!activeThreadRef) return;
    // SCIENT-FORK:START — settle the file save before opening the selected repository.
    runAfterPendingFileSave("diff", () => {
      const diff = useDiffPanelStore.getState();
      if (repositoryPath === null) diff.selectDefaultScope(activeThreadRef, null);
      else diff.selectGitScope(activeThreadRef, scope, repositoryPath);
      useRightPanelStore.getState().open(activeThreadRef, "diff");
      onDiffPanelOpen?.();
    });
    // SCIENT-FORK:END
  };
  const openChangesFromThreadPanelStable = useStableCallback(openChangesFromThreadPanel);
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
    // SCIENT-FORK:START — settle a pending file save before closing the panel.
    runAfterPendingFileSave(null, () => {
      // A desktop page stays mounted and focused after the panel closes, so no focus loss is seen.
      const focusedTabId = view.document.activeElement?.getAttribute("data-preview-server-tab");
      if (
        focusedTabId &&
        activeRightPanelSurface?.kind === "preview" &&
        activeRightPanelSurface.resourceId === focusedTabId
      )
        requestWorkspaceContentFocus(view.document);
      closeRightPanel(activeThreadRef, activeRightPanelSurface);
    });
    // SCIENT-FORK:END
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
      readThreadPreviewState(activeThreadRef),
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
    useRightPanelStore.getState().toggleVisibility(activeThreadRef, view !== window);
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
      if (!open) requestWorkspaceFocus({ area: "details" }, view.document);
      else if (view.document.activeElement?.closest('[data-workspace-area="details"]'))
        requestWorkspaceContentFocus(view.document);
    }
    store.toggleThreadPanel(activeThreadRef, threadPanelPresentation);
  };
  const toggleThreadPanelStable = useStableCallback(toggleThreadPanel);
  const toggleRightPanelMaximized = () => {
    if (!activeThreadRef) return;
    if (!rightPanelOpen) {
      // A closed panel opens straight into maximized.
      requestWorkspaceFocus({ area: "panel" }, view.document);
      useRightPanelStore.getState().requestMaximize(activeThreadRef);
      toggleRightPanel();
      return;
    }
    if (!canMaximizeRightPanel) return;
    if (!rightPanelMaximized) requestWorkspaceFocus({ area: "panel" }, view.document);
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
          }, view),
    [embedded, togglePreviewPanelStable, view],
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
