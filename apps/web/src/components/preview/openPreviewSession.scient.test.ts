import {
  DEFAULT_CLIENT_SETTINGS,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { readThreadPreviewState, resetPreviewStateForTests } from "~/previewStateStore";

import { openPreviewSession } from "./openPreviewSession";

const threadRef = {
  environmentId: "local" as ScopedThreadRef["environmentId"],
  threadId: "thread-1" as ScopedThreadRef["threadId"],
};

const snapshot: PreviewSessionSnapshot = {
  threadId: threadRef.threadId,
  tabId: "tab-1",
  navStatus: { _tag: "Loading", url: "https://example.com/", title: "" },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-06-11T23:00:00.000Z",
};

beforeEach(() => {
  resetPreviewStateForTests();
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
});

describe("openPreviewSession", () => {
  it("does not publish a late tab acknowledgement over a superseding launch", async () => {
    const entered = Promise.withResolvers<void>();
    const receipt =
      Promise.withResolvers<ReturnType<typeof AsyncResult.success<PreviewSessionSnapshot>>>();
    let current = true;
    const opening = openPreviewSession({
      threadRef,
      openPreview: () => {
        entered.resolve();
        return receipt.promise;
      },
      assertCurrent: () => {
        if (!current) throw new Error("Superseded launch");
      },
    });
    await entered.promise;
    current = false;
    receipt.resolve(AsyncResult.success(snapshot));
    await expect(opening).rejects.toThrow("Superseded launch");
    expect(readThreadPreviewState(threadRef).snapshot).toBeNull();
    expect(readThreadPreviewState(threadRef).recentlySeenUrls).toEqual([]);
  });
});
