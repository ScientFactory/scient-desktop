import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type ComposerThreadTarget,
  composerTargetKey,
  DraftId,
  readComposerDraftPrompt,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";
import {
  DictationRecovery,
  type DictationRecoveryDraft,
  deliverDictationRecoveries,
  settleDictationRecovery,
} from "./dictationRecovery";

function draft(
  text: string,
  selection: { readonly start: number; readonly end: number },
  options: { readonly environmentId?: string; readonly accepts?: () => boolean } = {},
) {
  const state = { text };
  const value: DictationRecoveryDraft = {
    ownerKey: "draft",
    readContext: () => ({ environmentId: options.environmentId ?? "environment" }) as never,
    readDraft: () => ({ text: state.text, selection }),
    commitDraft: (next) => {
      state.text = next;
    },
    ...(options.accepts ? { accepts: options.accepts } : {}),
  };
  return { state, value };
}

function recovery(target: DictationRecoveryDraft, heard = "one two") {
  const release = vi.fn();
  return {
    release,
    recovery: new DictationRecovery(target, "en", { heard: () => heard, release }),
  };
}

describe("a failed dictation's recovery", () => {
  it("keeps the heard text once, however often it is settled, and releases its audio once", () => {
    const { state, value } = draft("", { start: 0, end: 0 });
    const { release, recovery: failed } = recovery(value);

    expect(settleDictationRecovery(failed, "kept")).toBe("one two");
    expect(settleDictationRecovery(failed, "kept")).toBeNull();
    expect(settleDictationRecovery(failed, "retried")).toBeNull();

    expect(state.text).toBe("one two");
    expect(release).toHaveBeenCalledOnce();
    expect(failed.open).toBe(false);
  });

  it("adds nothing once a Retry's transcript reached the draft", () => {
    const { state, value } = draft("Retried text", { start: 12, end: 12 });
    const { release, recovery: failed } = recovery(value);

    expect(settleDictationRecovery(failed, "retried")).toBeNull();
    settleDictationRecovery(failed, "kept");

    expect(state.text).toBe("Retried text");
    expect(release).toHaveBeenCalledOnce();
  });

  it("lands after the selection, never replacing what the person selected", () => {
    const { state, value } = draft("Keep this.", { start: 0, end: 4 });
    settleDictationRecovery(recovery(value).recovery, "kept");

    expect(state.text).toBe("Keep one two this.");
  });

  it("waits for an editor that shows the same draft on the same environment", () => {
    let accepts = false;
    const original = draft("", { start: 0, end: 0 }, { accepts: () => accepts });
    settleDictationRecovery(recovery(original.value).recovery, "kept");
    expect(original.state.text).toBe("");

    const elsewhere = draft("", { start: 0, end: 0 }, { environmentId: "another" });
    deliverDictationRecoveries(elsewhere.value);
    expect(elsewhere.state.text).toBe("");

    accepts = true;
    deliverDictationRecoveries(original.value);
    deliverDictationRecoveries(original.value);
    expect(original.state.text).toBe("one two");
  });
});

describe("a draft kept in storage", () => {
  const ENVIRONMENT = EnvironmentId.make("environment-local");
  const draftId = DraftId.make("draft-dictation-recovery");
  const thread = scopeThreadRef(ENVIRONMENT, ThreadId.make("thread-dictation-recovery"));
  const store = () => useComposerDraftStore.getState();

  afterEach(() => {
    store().clearDraftThread(draftId);
    store().clearDraftThread(thread);
    useComposerDraftStore.setState({ promotedDraftRedirects: {} });
  });

  /** A new chat's draft, as ChatComposer stores it. */
  function storedDraft(prompt: string) {
    store().setProjectDraftThreadId(
      scopeProjectRef(ENVIRONMENT, ProjectId.make("project-dictation")),
      draftId,
      { threadId: thread.threadId },
    );
    store().setPrompt(draftId, prompt);
  }

  /** ChatComposer's target while its editor shows the draft but is disabled. */
  function disabledComposer(target: ComposerThreadTarget): DictationRecoveryDraft {
    const read = () => readComposerDraftPrompt(target);
    return {
      ownerKey: composerTargetKey(target),
      readContext: () => ({ environmentId: ENVIRONMENT }) as never,
      readDraft: () => ({ text: read() ?? "", selection: { start: 0, end: 0 } }),
      commitDraft: () => {},
      accepts: () => false,
      stored: {
        read,
        commit: (text) => {
          const live = resolveLiveComposerDraftTarget(target);
          if (live !== null) store().setPrompt(live, text);
        },
      },
    };
  }

  /** An editor for that draft that can take text again. */
  function editorFor(target: ComposerThreadTarget) {
    const shown = draft("", { start: 0, end: 0 }, { environmentId: ENVIRONMENT });
    return { ...shown, value: { ...shown.value, ownerKey: composerTargetKey(target) } };
  }

  it("takes the text while its editor cannot, so the draft saves it and nothing waits in memory", () => {
    storedDraft("Before");
    settleDictationRecovery(recovery(disabledComposer(draftId)).recovery, "kept");

    expect(readComposerDraftPrompt(draftId)).toBe("Before one two");
    const editor = editorFor(draftId);
    deliverDictationRecoveries(editor.value);
    expect(editor.state.text).toBe("");
  });

  it("puts the text in the thread a sent draft became", () => {
    storedDraft("Before");
    store().markDraftThreadPromoting(draftId, thread);
    store().finalizePromotedDraftThread(draftId);

    settleDictationRecovery(recovery(disabledComposer(draftId)).recovery, "kept");

    expect(readComposerDraftPrompt(thread)).toBe("Before one two");
  });

  it("drops the text of a deleted draft instead of keeping it for an editor that never comes", () => {
    storedDraft("Before");
    const failed = recovery(disabledComposer(draftId)).recovery;
    store().clearDraftThread(draftId);

    settleDictationRecovery(failed, "kept");

    expect(readComposerDraftPrompt(draftId)).toBeNull();
    const editor = editorFor(draftId);
    deliverDictationRecoveries(editor.value);
    expect(editor.state.text).toBe("");
  });
});
