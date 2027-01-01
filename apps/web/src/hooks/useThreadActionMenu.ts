import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "../components/ThreadGroupDialog";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { requestCustomSnooze } from "../components/customSnoozeDialogStore";
import { openGuestShareDialog } from "../components/chat/guestShareDialogState";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { canSnooze, effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { useRouter } from "@tanstack/react-router";
import { type M, useMessages, msg } from "gt-react";

import { pickSnoozePreset, resolveSnoozePresets } from "../components/Sidebar.snooze";
import {
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  threadActionRequiresOperate,
  type ThreadActionMenuId,
  type ThreadActionMenuState,
} from "../components/threadActionMenu.logic";
import { titleRegenerationToast } from "../components/threadTitleRegenerationToast";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { popOutThread } from "../threadPopoutActions";
import { closeThreadPopout, isThreadPoppedOut, threadPopoutsSupported } from "../threadPopoutStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import { threadEnvironment } from "../state/threads";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope } from "../state/session";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readProjects,
  readThreadShell,
} from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { readLocalApi } from "../localApi";
import { settleAndAdvance, snoozeAndAdvance } from "../settleAndAdvance";
// SCIENT-FORK:START — thread links go through Scient's own origin, never T3's hosted app.
import { scientHostedThreadOrigin } from "@t3tools/shared/scientThreadLinks";
// SCIENT-FORK:END
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { buildPhysicalToLogicalProjectKeyMap } from "../sidebarProjectGrouping";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { useUiStateStore } from "../uiStateStore";
import { useCopyToClipboard } from "./useCopyToClipboard";
import { type NewThreadHandler, useNewThreadHandler } from "./useHandleNewThread";
import { useClientSettings } from "./useSettings";
import { canTurnThreadIntoProject, useThreadActions } from "./useThreadActions";
// SCIENT-FORK:START
import type { SectionCreateAnchor } from "../scient/sections/NewSectionPopover";
import { useThreadSectionMenu } from "../scient/sections/useThreadSectionMenu";
import { handleConversationExportMenuAction } from "../scient/conversationExport/menu";
import { handleShareLinkMenuAction } from "../scient/cloud/menu";
import { handleWhatsAppMenuAction, whatsAppMenuItem } from "../scient/extensions/whatsAppMenu";
import {
  handleOpenInNewWindowMenuAction,
  openInNewWindowMenuItem,
} from "../scient/multiWindow/openInNewWindow";
// SCIENT-FORK:END

function failureToast(title: string, error: unknown, m: M) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

// SCIENT-FORK:START
const noSectionPicker = () => {};
// SCIENT-FORK:END

export async function newThreadOnBranch(
  thread: EnvironmentThreadShell,
  handleNewThread: NewThreadHandler,
  m: M,
) {
  const result = await settlePromise(() =>
    handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId), {
      branch: thread.branch,
      worktreePath: thread.worktreePath,
      envMode: thread.worktreePath ? "worktree" : "local",
      startFromOrigin: false,
      environmentSelection: "manual",
    }),
  );
  if (result._tag === "Failure") {
    failureToast(m(msg("Could not create thread")), squashAtomCommandFailure(result), m);
  }
}

export function useThreadActionMenu(input: {
  readonly threadRef: ScopedThreadRef | null;
  /** Null where the caller has no project at hand; the thread's own is then looked up. */
  readonly projectCwd: string | null;
  /** Omitted where no inline title editor is rendered; the rename item is then disabled. */
  readonly onStartRename?: (() => void) | undefined;
  readonly onFind?: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly canShareWithGuest: boolean;
  /** Only where the menu belongs to the open thread, which is what the shortcuts act on. */
  readonly shortcutLabel?: ThreadActionMenuState["shortcutLabel"];
  // SCIENT-FORK:START — "New section…" needs a name, which the caller asks for. Without it
  // (the command palette's thread actions) the menu has no Section entry.
  readonly onRequestNewSection?: (
    threadRefs: readonly ScopedThreadRef[],
    anchor: SectionCreateAnchor,
  ) => void;
  // SCIENT-FORK:END
}) {
  const m = useMessages();
  const { threadRef, projectCwd, onStartRename, onFind, canShareWithGuest, shortcutLabel } = input;
  // SCIENT-FORK:START
  const { menuFor: sectionMenuFor, handleMenuAction: handleSectionMenuAction } =
    useThreadSectionMenu(input.onRequestNewSection ?? noSectionPicker);
  // SCIENT-FORK:END
  const router = useRouter();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    archiveThread,
    deleteThread,
    markThreadUnread,
    turnThreadIntoProject,
  } = useThreadActions();
  const setThreadGroups = useSetThreadGroups();
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const handleNewThread = useNewThreadHandler();
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => failureToast(m(msg("Failed to copy path")), error, m),
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => failureToast(m(msg("Failed to copy branch")), error, m),
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => failureToast(m(msg("Failed to copy thread ID")), error, m),
  });

  /** The thread's menu as of now, and a runner for its actions. Null until the thread loads. */
  const readMenu = (shortcutLabel?: ThreadActionMenuState["shortcutLabel"]) => {
    if (threadRef === null) return null;
    const thread = readThreadShell(threadRef);
    if (!thread) return null;
    const now = new Date();
    const configLoaded = readEnvironmentServerConfigLoaded(threadRef.environmentId);
    const supports = {
      settlement: configLoaded,
      autoSettleOptOut: readEnvironmentSupportsAutoSettleOptOut(threadRef.environmentId),
      snooze: configLoaded,
      pinning: configLoaded,
      titleRegeneration: configLoaded,
    };
    const isRegeneratingTitle = thread.titleRegeneration != null;
    const snoozePresets = resolveSnoozePresets(now, timestampFormat, threadRef.environmentId, m);
    const groups = joinableGroups([thread]);
    const canOperate = readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
    // Server visits override local watermarks, including mark-unread rewinds.
    const lastVisitedAt =
      thread.lastVisitedAt === undefined
        ? useUiStateStore.getState().threadLastVisitedAtById[scopedThreadKey(threadRef)]
        : (thread.lastVisitedAt ?? undefined);
    const canToggleUnread =
      !hasUnseenCompletion({ ...thread, lastVisitedAt }) &&
      (thread.lastVisitedAt === undefined || canOperate);
    // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
    const wasPoppedOut = isThreadPoppedOut(threadRef);
    const items = buildThreadActionMenuItems(
      {
        canOperate,
        canTriage: threadTriagePermitted(threadRef.environmentId),
        canFind: onFind !== undefined,
        // With Labs off, an open window still offers its way back.
        canPopout: threadPopoutsSupported && (threadPopoutWindowsEnabled || wasPoppedOut),
        isPoppedOut: wasPoppedOut,
        canRename: onStartRename !== undefined,
        ...(groups ? { grouped: !!thread.group, groups } : {}),
        branch: thread.branch ?? null,
        isPinned: thread.pinnedAt != null,
        isSettled: supports.settlement && thread.settledOverride === "settled",
        autoSettleEnabled: thread.autoSettleDisabledAt == null,
        isSnoozed: supports.snooze && effectiveSnoozed(thread, { now: now.toISOString() }),
        canSnoozeNow: canSnooze(thread, { now: now.toISOString() }),
        isRegeneratingTitle,
        isRunning: !threadRuntimeCanArchive(thread.runtime),
        hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
        canToggleUnread,
        supports,
        snoozePresets,
        canShareWithGuest,
        canMoveWorkspace: canMoveThreadWorkspace(thread),
        canContinueElsewhere:
          threadCanStartHandoff(thread.handoff) && readCanMoveThreads(threadRef.environmentId),
        canTurnIntoProject: canTurnThreadIntoProject(threadRef),
        // SCIENT-FORK:START
        sectionMenu: input.onRequestNewSection ? sectionMenuFor([thread]) : null,
        openInNewWindow: openInNewWindowMenuItem(m),
        whatsAppMenu: whatsAppMenuItem(threadRef, m),
        // SCIENT-FORK:END
        ...(shortcutLabel ? { shortcutLabel } : {}),
      },
      m,
    );
    const run = async (
      action: ThreadActionMenuId,
      // SCIENT-FORK:START — the section picker opens where the context menu was.
      anchor?: { x: number; y: number },
      // SCIENT-FORK:END
    ) => {
      const api = readLocalApi();
      if (!api) return;
      // SCIENT-FORK:START
      if (handleOpenInNewWindowMenuAction(action, threadRef)) return;
      // SCIENT-FORK:END
      if (
        threadActionRequiresOperate(action) &&
        !(isThreadTriageAction(action)
          ? threadTriagePermitted(threadRef.environmentId)
          : readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope))
      ) {
        failureToast(
          m(msg("Thread action unavailable")),
          new Error(m(msg("This connection cannot change threads."))),
          m,
        );
        return;
      }
      if (action.startsWith("snooze:")) {
        const preset =
          action === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                action.slice("snooze:".length),
                timestampFormat,
                threadRef.environmentId,
                m,
              );
        if (!preset || snoozeAndAdvance(threadRef, preset)) return;
        const result = await snoozeThread(threadRef, preset.snoozedUntil);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(m(msg("Failed to snooze thread")), squashAtomCommandFailure(result), m);
        }
        return;
      }
      // SCIENT-FORK:START
      if (anchor && (await handleSectionMenuAction(action, [threadRef], anchor))) return;
      if (handleConversationExportMenuAction(action, threadRef)) return;
      if (handleShareLinkMenuAction(action, threadRef)) return;
      if (handleWhatsAppMenuAction(action, threadRef)) return;
      // SCIENT-FORK:END
      if (action.startsWith("group:")) {
        // Read again: a group can be renamed or removed while the menu is open.
        const group = joinableGroups([thread])?.find((g) => g.id === action.slice("group:".length));
        if (group) void setThreadGroups([{ thread, group }]);
        return;
      }
      const reportFailure = async (
        title: string,
        run: () => Promise<AtomCommandResult<unknown, unknown>>,
      ) => {
        const result = await run();
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(title, squashAtomCommandFailure(result), m);
        }
      };
      switch (action) {
        case "group":
          openThreadGroupDialog({ kind: "add", threads: [thread] });
          return;
        case "ungroup":
          void setThreadGroups(ungrouped([thread]));
          return;
        case "find":
          onFind?.(threadRef);
          return;
        case "popout":
          if (!wasPoppedOut) {
            popOutThread(threadRef, m);
            return;
          }
          closeThreadPopout(threadRef);
          // The thread comes into view in the main window. Chosen in the pop-out, its router
          // also brings that window to the front.
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
          return;
        case "project-settings": {
          const projects = readProjects();
          const project = projects.find(
            (candidate) =>
              candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
          );
          if (!project) return;
          const logicalProjectKeyByPhysicalKey = buildPhysicalToLogicalProjectKeyMap({
            projects,
            settings: projectGroupingSettings,
            primaryEnvironmentId,
          });
          const projectKey =
            logicalProjectKeyByPhysicalKey.get(derivePhysicalProjectKey(project)) ??
            deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
          void router.navigate({
            to: "/projects/$projectKey",
            params: { projectKey },
          });
          return;
        }
        case "new-thread-on-branch":
          return newThreadOnBranch(thread, handleNewThread, m);
        case "settle":
          if (settleAndAdvance(threadRef)) return;
          await reportFailure(m(msg("Failed to settle thread")), () => settleThread(threadRef));
          return;
        case "unsettle":
          await reportFailure(m(msg("Failed to un-settle thread")), () =>
            unsettleThread(threadRef),
          );
          return;
        case "unsnooze":
          await reportFailure(m(msg("Failed to wake thread")), () => unsnoozeThread(threadRef));
          return;
        case "pin":
          await reportFailure(m(msg("Failed to pin thread")), () => pinThread(threadRef));
          return;
        case "unpin": {
          await reportFailure(m(msg("Failed to unpin thread")), () =>
            confirmAndUnpinThread(threadRef),
          );
          return;
        }
        case "auto-settle:enabled":
        case "auto-settle:disabled":
          await reportFailure(m(msg("Failed to update auto-settle")), () =>
            setThreadAutoSettle(threadRef, action === "auto-settle:enabled"),
          );
          return;
        case "rename":
          onStartRename?.();
          return;
        case "regenerate-title": {
          if (isRegeneratingTitle) return;
          const toast = titleRegenerationToast(
            [
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ],
            m,
          );
          if (toast) toastManager.add(toast);
          return;
        }
        case "mark-unread":
          markThreadUnread(threadRef);
          return;
        case "move-workspace":
          openThreadWorkspaceDialog(threadRef, "project");
          return;
        case "continue-elsewhere":
          openThreadHandoffDialog(threadRef);
          return;
        case "share-guest":
          openGuestShareDialog(threadRef);
          return;
        case "turn-into-project": {
          const result = await turnThreadIntoProject(threadRef);
          if (!result) return;
          if (result._tag === "Success") {
            toastManager.add({
              type: "success",
              title: m(msg("Project created")),
              description: thread.title,
            });
          } else if (!isAtomCommandInterrupted(result)) {
            failureToast(
              m(msg("Could not turn thread into a project")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "copy-path": {
          const workspacePath =
            thread.worktreePath ??
            projectCwd ??
            readProjects().find(
              (candidate) =>
                candidate.environmentId === thread.environmentId &&
                candidate.id === thread.projectId,
            )?.workspaceRoot;
          if (!workspacePath) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: m(msg("Path unavailable")),
                description: m(msg("This thread does not have a workspace path to copy.")),
              }),
            );
            return;
          }
          copyPathToClipboard(workspacePath, { path: workspacePath });
          return;
        }
        case "copy-branch":
          if (thread.branch) {
            copyBranchToClipboard(thread.branch, { branch: thread.branch });
          }
          return;
        case "copy-thread":
          void copyThreadReference(
            threadChipCopyTarget(threadRef, thread.title, scientHostedThreadOrigin(), m),
          );
          return;
        case "copy-thread-id":
          copyThreadIdToClipboard(thread.id, { threadId: thread.id });
          return;
        case "archive": {
          if (confirmThreadArchive) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(m(msg`Archive thread "${{ title: thread.title }}"?`)),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          let didArchive = false;
          const result = await archiveThread(threadRef, {
            onArchived: () => {
              didArchive = true;
            },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            failureToast(
              didArchive
                ? m(msg("Thread archived, but navigation failed"))
                : m(msg("Failed to archive thread")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "delete": {
          if (confirmThreadDelete) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(
                [
                  m(msg`Delete thread "${{ title: thread.title }}"?`),
                  m(msg("This permanently clears conversation history for this thread.")),
                  m(msg("Side chats and subagent conversations will also be deleted.")),
                ].join("\n"),
                { variant: "destructive" },
              ),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          const deleted = await deleteThread(threadRef);
          if (
            deleted._tag === "Failure" &&
            !isAtomCommandInterrupted(deleted) &&
            // A missing thread means cleanup failed after deletion; deleteThread already toasted that failure.
            readThreadShell(threadRef) !== null
          ) {
            failureToast(m(msg("Failed to delete thread")), squashAtomCommandFailure(deleted), m);
          }
          return;
        }
        default:
          return;
      }
    };
    return { items, run, canToggleUnread };
  };

  const openMenu = (position: { x: number; y: number }, source?: ContextMenuSource) => {
    void (async () => {
      const api = readLocalApi();
      if (!api || threadRef === null) return;
      const menu = readMenu(shortcutLabel);
      if (!menu) {
        failureToast(
          m(msg("Thread actions unavailable")),
          new Error(m(msg("This thread has not loaded yet."))),
          m,
        );
        return;
      }
      const clicked = await settlePromise(() => api.contextMenu.show(menu.items, position, source));
      if (clicked._tag === "Failure" || clicked.value === null) return;
      // SCIENT-FORK:START — the section picker opens where the context menu was.
      await menu.run(clicked.value, position);
      // SCIENT-FORK:END
    })();
  };

  const closeMenu = () => {
    void readLocalApi()?.contextMenu.close();
  };

  return { openMenu, closeMenu, readMenu };
}
