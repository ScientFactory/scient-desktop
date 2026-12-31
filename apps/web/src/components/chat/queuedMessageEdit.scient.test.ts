import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  composerTargetKey,
  type DraftId,
  queuedRunEditDraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { releaseComposerDraftUploads } from "../../lib/composerDraftUploads";
import {
  readFailedVoiceRecording,
  resetVoiceProcessingForTests,
  startVoiceJob,
} from "../../scient/voice/voiceProcessing";
import { discardQueuedEditDraft, recoverQueuedMessageEdit } from "./queuedMessageEdit";

const threadTarget = scopeThreadRef(
  EnvironmentId.make("remote-environment"),
  ThreadId.make("thread:edit"),
);

describe("dictation into a queued message edit", () => {
  const edit = queuedRunEditDraftId(threadTarget, "run:1");
  const dictate = (
    transcribe: () => Promise<{ text: string }>,
    base64 = "synthetic",
    target: DraftId | typeof threadTarget = edit,
  ) => {
    const deliver = vi.fn();
    const { done } = startVoiceJob({
      ownerKey: `draft:${composerTargetKey(target)}`,
      clip: Promise.resolve({
        wavBytes: new Uint8Array(),
        base64,
        durationMs: 3000,
        sampleRateHz: 24_000,
      }),
      send: false,
      voiceBridge: { transcribe },
      engineClass: "chatgpt",
      correction: null,
      language: undefined,
      recordAnalytics: vi.fn(),
      messages: ((message: string) => message) as never,
      deliver,
      fail: vi.fn(),
    });
    return { deliver, done };
  };
  const fails = () => Promise.reject(new Error("engine failed"));
  const kept = (target: DraftId | typeof threadTarget) =>
    readFailedVoiceRecording(`draft:${composerTargetKey(target)}`) !== null;
  beforeEach(() => {
    resetVoiceProcessingForTests();
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  });

  it("stops when the edit is cancelled, so reopening it does not receive the text", async () => {
    let finish!: (transcript: { text: string }) => void;
    const { deliver, done } = dictate(() => new Promise((resolve) => (finish = resolve)));
    await vi.waitFor(() => expect(finish).toBeDefined());
    discardQueuedEditDraft(edit);
    finish({ text: "too late" });
    await done;
    expect(deliver).not.toHaveBeenCalled();
  });

  it("offers a failed recording in the thread once the queued message has left", async () => {
    await dictate(fails).done;
    useComposerDraftStore.getState().setPrompt(edit, "Edited message");
    expect(
      recoverQueuedMessageEdit({
        editTarget: edit,
        threadTarget,
        originalText: "Original message",
        originalReplyTo: null,
      }),
    ).toBe("kept");
    expect([kept(edit), kept(threadTarget)]).toEqual([false, true]);
  });

  it.each(["before", "after"])(
    "keeps the thread's own failed recording when the edit's fails %s the message leaves",
    async (when) => {
      await dictate(fails, "threads-own", threadTarget).done;
      let fail!: (error: Error) => void;
      const { done } = dictate(() => new Promise((_resolve, reject) => (fail = reject)), "edits");
      await vi.waitFor(() => expect(fail).toBeDefined());
      const leave = () =>
        recoverQueuedMessageEdit({
          editTarget: edit,
          threadTarget,
          originalText: "Original message",
          originalReplyTo: null,
        });
      if (when === "after") leave();
      fail(new Error("engine failed"));
      await done;
      if (when === "before") leave();
      const own = readFailedVoiceRecording(`draft:${composerTargetKey(threadTarget)}`);
      const sent: string[] = [];
      await own?.pieces.transcribe(
        {
          concurrency: 1,
          transcribe: async ({ base64 }) => {
            sent.push(base64);
            return "again";
          },
        },
        new AbortController().signal,
      );
      expect(sent).toEqual(["threads-own"]);
      expect(kept(edit)).toBe(false);
    },
  );

  it("drops a failed recording when its own thread is deleted", async () => {
    await dictate(fails).done;
    // Thread ids contain colons, so one can begin with another.
    releaseComposerDraftUploads(
      scopeThreadRef(threadTarget.environmentId, ThreadId.make("thread")),
    );
    expect(kept(edit)).toBe(true);
    releaseComposerDraftUploads(threadTarget);
    expect(kept(edit)).toBe(false);
  });
});
