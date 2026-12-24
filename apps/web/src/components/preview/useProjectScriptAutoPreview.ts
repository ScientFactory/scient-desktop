import { useStableCallback } from "~/hooks/useStableCallback";
import type { ProjectScript } from "@t3tools/contracts/project";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { msg, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import type { OpenPreviewMutation } from "~/browser/openFileInPreview";
import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { useDiscoveredPortsState } from "~/portDiscoveryState";
import { readThreadPreviewState, useThreadPreviewState } from "~/previewStateStore";
import { toastManager } from "~/components/ui/toast";

import {
  captureProjectScriptPreviewWaitBaseline,
  isCurrentProjectScriptPreviewLaunch,
  isProjectScriptPreviewServerReady,
  openProjectScriptPreview,
  planProjectScriptAutoPreview,
  resolveProjectScriptPreviewRequest,
  shouldCancelProjectScriptPreviewWait,
  type ProjectScriptPreviewWaitBaseline,
  type ProjectScriptPreviewRequest,
} from "./projectScriptAutoPreview";

const PROJECT_SCRIPT_PREVIEW_START_TIMEOUT_MS = 60_000;

interface PendingProjectScriptPreview {
  readonly id: number;
  readonly threadRef: ScopedThreadRef;
  readonly request: ProjectScriptPreviewRequest;
  readonly baseline: ProjectScriptPreviewWaitBaseline;
}

/**
 * Completes the ProjectScript auto-preview contract without navigating a
 * localhost tab before its server is browser-ready. Waiting is renderer-local
 * and bounded; durable tabs and navigation remain owned by PreviewManager.
 */
export function useProjectScriptAutoPreview<E>(input: {
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly canFocusPreview?: () => boolean;
}): (script: ProjectScript, launchThreadRef: ScopedThreadRef) => Promise<void> {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const [pending, setPending] = useState<PendingProjectScriptPreview | null>(null);
  const pendingRef = useRef<PendingProjectScriptPreview | null>(null);
  const nextRequestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const activeThreadRefRef = useRef(input.activeThreadRef);
  const canFocusPreviewRef = useRef(input.canFocusPreview);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the active-thread and can-focus refs current for async launch guards
  useLayoutEffect(() => {
    activeThreadRefRef.current = input.activeThreadRef;
    canFocusPreviewRef.current = input.canFocusPreview;
  });
  const discovered = useDiscoveredPortsState(
    pending?.threadRef.environmentId ?? null,
    pending ? [pending.request.requestedUrl] : undefined,
  );
  // Only a pending wait follows the tabs, so browser activity does not re-render the chat.
  const { sessions: pendingSessions } = useThreadPreviewState(pending?.threadRef);
  const activePendingSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, pending?.threadRef),
  );

  const clearPending = useStableCallback((expectedId?: number): boolean => {
    const current = pendingRef.current;
    if (current === null || (expectedId !== undefined && current.id !== expectedId)) return false;
    pendingRef.current = null;
    setPending(null);
    return true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mounted state and drops pending launch state on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingRef.current = null;
    };
  }, []);

  const openRequest = async (
    threadRef: ScopedThreadRef,
    request: ProjectScriptPreviewRequest,
    requestId: number,
  ): Promise<void> => {
    const selectedSurface = () =>
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef)?.id ??
      null;
    const surfaceAtOpen = selectedSurface();
    const isCurrent = () =>
      mountedRef.current &&
      nextRequestIdRef.current === requestId &&
      isCurrentProjectScriptPreviewLaunch(activeThreadRefRef.current, threadRef) &&
      selectedSurface() === surfaceAtOpen &&
      canFocusPreviewRef.current?.() !== false;
    const attempt = await settlePromise(() =>
      openProjectScriptPreview({
        threadRef,
        request,
        openPreview: input.openPreview,
        assertCurrent: () => {
          if (!isCurrent()) throw new Error("The preview launch was superseded.");
        },
      }),
    );
    const result = attempt._tag === "Failure" ? attempt : attempt.value;
    if (!isCurrent() || result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: m(msg("Unable to open preview")),
      description: error instanceof Error ? error.message : m(msg("An error occurred.")),
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the pending preview wait when the active thread no longer matches it
  useEffect(() => {
    if (pending === null) return;
    if (
      input.activeThreadRef === null ||
      scopedThreadKey(input.activeThreadRef) !== scopedThreadKey(pending.threadRef)
    ) {
      clearPending(pending.id);
    }
  }, [clearPending, input.activeThreadRef, pending]);

  const activePendingPreviewTabId =
    activePendingSurface?.kind === "preview" ? activePendingSurface.resourceId : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the pending preview wait when sessions and tab selection show the user moved on
  useEffect(() => {
    if (
      pending === null ||
      !shouldCancelProjectScriptPreviewWait({
        baseline: pending.baseline,
        sessions: pendingSessions,
        activePreviewTabId: activePendingPreviewTabId,
      })
    ) {
      return;
    }
    // User intent is represented by the panel/surface selection, tab set, and
    // visible navigation—not unrelated Browser runtime timestamps.
    clearPending(pending.id);
  }, [activePendingPreviewTabId, clearPending, pending, pendingSessions]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the preview once the discovered-ports state reports the dev server ready
  useEffect(() => {
    if (
      pending === null ||
      !isProjectScriptPreviewServerReady(pending.request, discovered.servers)
    ) {
      return;
    }
    if (!clearPending(pending.id)) return;
    void openRequest(pending.threadRef, pending.request, pending.id);
  }, [clearPending, discovered.servers, openRequest, pending]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer that turns a long preview start into an informational toast
  useEffect(() => {
    if (pending === null) return;
    const timeout = window.setTimeout(() => {
      if (!clearPending(pending.id)) return;
      toastManager.add({
        type: "info",
        title: readMessages()(msg("Preview is still starting")),
        description: readMessages()(
          msg("It will appear under Local previews when the server is ready."),
        ),
      });
    }, PROJECT_SCRIPT_PREVIEW_START_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [clearPending, pending]);

  return async (script: ProjectScript, launchThreadRef: ScopedThreadRef): Promise<void> => {
    if (
      !mountedRef.current ||
      !isCurrentProjectScriptPreviewLaunch(activeThreadRefRef.current, launchThreadRef) ||
      canFocusPreviewRef.current?.() === false
    ) {
      return;
    }
    const threadRef = launchThreadRef;
    const { activeTabId, sessions } = readThreadPreviewState(threadRef);
    let plan;
    try {
      plan = planProjectScriptAutoPreview({
        script,
        // A web client previews through the server's browser too.
        previewSupported: isPreviewAvailableFor(threadRef.environmentId),
        sessions,
        resolveRequest: () => resolveProjectScriptPreviewRequest(threadRef, script.previewUrl!),
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: m(msg("Unable to open preview")),
        description: error instanceof Error ? error.message : m(msg("The preview URL is invalid.")),
      });
      return;
    }

    if (plan.kind === "ignore") return;
    // All accepted launches supersede earlier acknowledgements, not only readiness waits.
    const requestId = ++nextRequestIdRef.current;
    if (plan.kind === "focus") {
      clearPending();
      useRightPanelStore.getState().openBrowser(threadRef, plan.tabId);
      return;
    }
    if (plan.kind === "open") {
      clearPending();
      await openRequest(threadRef, plan.request, requestId);
      return;
    }

    const baseline = captureProjectScriptPreviewWaitBaseline(sessions, activeTabId);
    const nextPending: PendingProjectScriptPreview = {
      id: requestId,
      threadRef,
      request: plan.request,
      baseline,
    };
    pendingRef.current = nextPending;
    setPending(nextPending);
    useRightPanelStore.getState().openBrowser(threadRef, baseline.visibleTabId);
  };
}
