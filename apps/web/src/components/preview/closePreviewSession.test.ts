import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewCloseInput, PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  __testing,
  applyPreviewServerSnapshot,
  clearThreadPreviewState,
  readThreadPreviewState,
  resetPreviewStateForTests,
} from "~/previewStateStore";

import { useClosedViewStore } from "~/closedViewStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { startAgentOpenedPreviews } from "./agentOpenedPreviews";
import { closePreviewSession } from "./closePreviewSession";

vi.mock("~/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/env")>()),
  isElectron: true,
}));
vi.mock("~/state/primaryEnvironment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/primaryEnvironment")>()),
  primaryEnvironmentIdAtom: Atom.make<EnvironmentId | null>(null),
}));

const threadRef = {
  environmentId: "local" as ScopedThreadRef["environmentId"],
  threadId: "thread-1" as ScopedThreadRef["threadId"],
};

const snapshot: PreviewSessionSnapshot = {
  threadId: threadRef.threadId,
  tabId: "tab-1",
  navStatus: {
    _tag: "Success",
    url: "http://localhost:3000/",
    title: "Local app",
  },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-06-18T19:00:00.000Z",
};

const setPrimaryEnvironment = (environmentId: EnvironmentId | null) => {
  if (!Atom.isWritable<EnvironmentId | null, EnvironmentId | null>(primaryEnvironmentIdAtom)) {
    throw new Error("primaryEnvironmentIdAtom is not writable");
  }
  appAtomRegistry.set(primaryEnvironmentIdAtom, environmentId);
};

beforeEach(() => {
  resetPreviewStateForTests();
  setPrimaryEnvironment(null);
  useClosedViewStore.setState({ entries: [] });
});

describe("closePreviewSession", () => {
  it("suppresses stale server snapshots while the close is in flight", async () => {
    applyPreviewServerSnapshot(threadRef, snapshot);
    let finishClose: (() => void) | undefined;
    const closePreview = vi.fn(
      (_input: PreviewCloseInput) =>
        new Promise<ReturnType<typeof AsyncResult.success<void>>>((resolve) => {
          finishClose = () => resolve(AsyncResult.success(undefined));
        }),
    );

    const closing = closePreviewSession({
      closePreview: ({ input }) => closePreview(input),
      snapshot,
      tabId: snapshot.tabId,
      threadRef,
    });

    expect(useClosedViewStore.getState().entries).toEqual([]);
    expect(readThreadPreviewState(threadRef).sessions).toEqual({});
    applyPreviewServerSnapshot(threadRef, snapshot);
    expect(readThreadPreviewState(threadRef).sessions).toEqual({});

    finishClose?.();
    await closing;
    expect(useClosedViewStore.getState().entries).toMatchObject([
      { kind: "browser", threadRef, snapshot },
    ]);
    expect(closePreview).toHaveBeenCalledWith({ threadId: "thread-1", tabId: "tab-1" });
  });

  it("keeps a desktop tab closed while the server close is in flight", async () => {
    setPrimaryEnvironment(threadRef.environmentId);
    useRightPanelStore.setState({ byThreadKey: {} });
    const stopFollowing = startAgentOpenedPreviews();
    const serverTab = (tabId: string): PreviewSessionSnapshot => ({
      ...snapshot,
      tabId,
      runtime: "server",
    });
    const browserTabs = () =>
      useRightPanelStore
        .getState()
        .byThreadKey[scopedThreadKey(threadRef)]?.surfaces.map((surface) => surface.id);
    try {
      applyPreviewServerSnapshot(threadRef, serverTab("tab-1"));
      applyPreviewServerSnapshot(threadRef, serverTab("tab-2"));
      expect(browserTabs()).toEqual(["browser:tab-1", "browser:tab-2"]);

      let finishClose: (() => void) | undefined;
      useRightPanelStore.getState().closeSurfaces(threadRef, ["browser:tab-1"]);
      const closing = closePreviewSession({
        closePreview: () =>
          new Promise<ReturnType<typeof AsyncResult.success<void>>>((resolve) => {
            finishClose = () => resolve(AsyncResult.success(undefined));
          }),
        snapshot: serverTab("tab-1"),
        tabId: "tab-1",
        threadRef,
      });
      expect(browserTabs()).toEqual(["browser:tab-2"]);

      // Another tab finishes loading before the server confirms the close.
      applyPreviewServerSnapshot(threadRef, {
        ...serverTab("tab-2"),
        updatedAt: "2026-06-18T19:00:01.000Z",
      });
      expect(browserTabs()).toEqual(["browser:tab-2"]);

      finishClose?.();
      await closing;
      expect(browserTabs()).toEqual(["browser:tab-2"]);
    } finally {
      stopFollowing();
    }
  });

  // SCIENT-FORK:START — a close can outlive its thread.
  it.each([true, false])(
    "forgets a close confirmed after its thread is deleted, native %s",
    async (native) => {
      if (native) setPrimaryEnvironment(threadRef.environmentId);
      const closing: PreviewSessionSnapshot = { ...snapshot, runtime: "server" };
      applyPreviewServerSnapshot(threadRef, closing);
      await closePreviewSession({
        closePreview: async () => {
          expect(readThreadPreviewState(threadRef).closingTabIds.has(snapshot.tabId)).toBe(native);
          clearThreadPreviewState(threadRef);
          return AsyncResult.success(undefined);
        },
        snapshot: closing,
        tabId: snapshot.tabId,
        threadRef,
      });
      expect(readThreadPreviewState(threadRef)).toBe(__testing.EMPTY_THREAD_PREVIEW_STATE);
      expect(useClosedViewStore.getState().entries).toEqual([]);
    },
  );

  it.each([true, false])(
    "keeps a stale snapshot from reopening a tab closed before its thread was listed, native %s",
    async (native) => {
      if (native) setPrimaryEnvironment(threadRef.environmentId);
      const closing: PreviewSessionSnapshot = { ...snapshot, runtime: "server" };
      await closePreviewSession({
        closePreview: async () => AsyncResult.success(undefined),
        snapshot: closing,
        tabId: snapshot.tabId,
        threadRef,
      });
      applyPreviewServerSnapshot(threadRef, closing);
      expect(readThreadPreviewState(threadRef).sessions).toEqual({});
      expect(useClosedViewStore.getState().entries).toHaveLength(1);
    },
  );
  // SCIENT-FORK:END
});
