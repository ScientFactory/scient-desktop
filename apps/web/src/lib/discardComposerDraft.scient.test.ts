import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useThreadUndoNotice } from "../hooks/showThreadUndoNotice";
import { previewEnvironment } from "../state/preview";
import { discardComposerDraft } from "./discardComposerDraft";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

// regression: browser tabs outlive a restart, so a discarded draft's stayed open for good.
it("closes a discarded draft's browser tabs once Undo has passed", async () => {
  using close = vi.spyOn(previewEnvironment.close, "run").mockReturnValue(Effect.void);
  const environmentId = EnvironmentId.make("environment-local");
  const draftId = DraftId.make("draft-with-tabs");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(environmentId, ProjectId.make("project-1")),
    draftId,
  );
  const { threadId } = store.getDraftSession(draftId)!;

  discardComposerDraft(draftId);
  await useThreadUndoNotice.getState().notice!.undo();
  vi.runAllTimers();
  expect(close).not.toHaveBeenCalled();

  discardComposerDraft(draftId);
  vi.runAllTimers();
  expect(close).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    environmentId,
    input: { threadId },
  });
});
