import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { sharedLocalStorage, type SharedLocalStorage } from "../../../test/scientAppWindows";
import {
  ENVIRONMENT_ID,
  openDraftWindow,
  threadRef,
  threadKey,
  type StoredDrafts,
  readStored,
  storedPrompts,
  photo,
} from "../../../test/scientDraftWindows";
import { COMPOSER_DRAFT_STORAGE_KEY, DraftId } from "../../composerDraftStore";

function editStored(storage: SharedLocalStorage, edit: (stored: StoredDrafts) => void): void {
  const stored = readStored(storage);
  edit(stored);
  storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, JSON.stringify(stored));
}

describe("composer drafts across app windows", () => {
  const scratch = scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("scratch"));
  const draftId = DraftId.make("unsent");
  const reserved = threadRef("reserved");

  it("does not leave an unreachable message after removing a project draft with a model pick", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const state = first.store.getState();
    state.setProjectDraftThreadId(scratch, draftId, { threadId: reserved.threadId });
    state.setModelSelection(
      draftId,
      createModelSelection(ProviderInstanceId.make("codex"), "gpt-5"),
    );
    first.flush();
    using second = await openDraftWindow(storage);
    second.store.getState().setPrompt(draftId, "newer");
    second.flush();
    state.clearProjectDraftThreadId(scratch);
    first.flush();
    using reopened = await openDraftWindow(storage);
    expect(reopened.store.getState().getDraftSession(draftId)).toBeNull();
    expect(readStored(storage).state.draftsByThreadKey[draftId]).toBeUndefined();
  });
  function startDraft(first: Awaited<ReturnType<typeof openDraftWindow>>) {
    const state = first.store.getState();
    state.setProjectDraftThreadId(scratch, draftId, { threadId: reserved.threadId });
    state.setPrompt(draftId, "Original");
    first.flush();
  }

  it.each(["before", "after"])(
    "keeps an edited draft reachable when the discard event arrives %s the editor saves",
    async (delivery) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      using editor = await openDraftWindow(storage);
      const session = editor.store.getState().getDraftSession(draftId);
      expect(session?.threadId).toBe(reserved.threadId);

      first.store.getState().clearDraftThread(draftId);
      const replacement = DraftId.make("replacement");
      first.store.getState().setProjectDraftThreadId(scratch, replacement);
      first.flush();
      expect(readStored(storage).state.draftThreadsByThreadKey[draftId]).toBeUndefined();
      editor.store.getState().setPrompt(draftId, "Original New text");
      if (delivery === "before") editor.receiveStorageEvent();
      expect(editor.store.getState().getDraftSession(draftId)).toEqual(session);
      editor.flush();
      if (delivery === "after") editor.receiveStorageEvent();
      first.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [editor, first, reopened]) {
        const state = store.getState();
        expect(state.getComposerDraft(draftId)?.prompt).toBe("Original New text");
        expect(state.getDraftSession(draftId)).toEqual(session);
        expect(state.getDraftIdByRef(reserved)).toBe(draftId);
        expect(state.getDraftSessionByProjectRef(scratch)?.draftId).toBe(replacement);
      }
    },
  );

  const uploadedFile = {
    type: "file",
    id: "file-1",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 4,
    file: null,
    uploadedAttachmentId: "discarded",
    uploadEnvironmentId: ENVIRONMENT_ID,
  } as const;

  function startWithUpload(first: Awaited<ReturnType<typeof openDraftWindow>>) {
    startDraft(first);
    first.store.getState().addFiles(draftId, [uploadedFile], { appendReference: true });
    first.flush();
  }

  function discard(first: Awaited<ReturnType<typeof openDraftWindow>>) {
    first.store.getState().clearDraftThread(draftId);
    first.flush();
  }

  function changeAccess(
    editor: Awaited<ReturnType<typeof openDraftWindow>>,
    runtimeMode: RuntimeMode = "approval-required",
  ) {
    editor.store.getState().setRuntimeMode(draftId, runtimeMode);
    editor.store.getState().setDraftThreadContext(draftId, { runtimeMode });
  }

  it.each([false, true])(
    "drops the discarded upload and its reference on a text edit (access change: %s)",
    async (access) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startWithUpload(first);
      using editor = await openDraftWindow(storage);
      const initial = editor.store.getState().getComposerDraft(draftId)!;
      expect(initial.prompt).toContain("notes.txt");
      expect(initial.files[0]?.uploadedAttachmentId).toBe("discarded");
      discard(first);
      if (access) changeAccess(editor);
      editor.store.getState().setPrompt(draftId, initial.prompt.trimEnd() + " New text");
      editor.receiveStorageEvent();
      editor.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [editor, reopened]) {
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          prompt: "Original New text",
          runtimeMode: access ? "approval-required" : null,
          files: [],
        });
        expect(store.getState().getDraftIdByRef(reserved)).toBe(draftId);
      }
      expect(readStored(storage).state.logicalProjectDraftThreadKeyByLogicalProjectKey).toEqual({});
    },
  );

  function pendingFile() {
    const file = new File(["data"], "notes.txt", { type: "text/plain" });
    return {
      type: "file" as const,
      id: "pending",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    };
  }

  it.each(["type", "change mode", "finish first", "finish last"])(
    "handles a file still uploading when another window discards the draft (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      using editor = await openDraftWindow(storage);
      const state = editor.store.getState();
      const pending = pendingFile();
      state.addFiles(draftId, [pending], { appendReference: true });
      editor.flush();
      first.receiveStorageEvent();
      first.store.getState().clearDraftThread(draftId);
      if (action !== "finish first") first.flush();
      const prompt = state.getComposerDraft(draftId)!.prompt + "more";
      if (action === "type") state.setPrompt(draftId, prompt);
      else if (action === "change mode") changeAccess(editor);
      else state.setFileUpload(draftId, "pending", ENVIRONMENT_ID, "finished");
      editor.flush();
      if (action === "finish first") first.flush();
      await Promise.resolve();
      if (action !== "type") {
        editor.receiveStorageEvent();
        expect(state.getDraftSession(draftId)).toBeNull();
        expect(readStored(storage).state.draftsByThreadKey).toEqual({});
        return;
      }
      expect(state.getComposerDraft(draftId)?.files[0]?.file).toBe(pending.file);
      state.setFileUpload(draftId, "pending", ENVIRONMENT_ID, "finished");
      editor.flush();
      using reopened = await openDraftWindow(storage);
      expect(reopened.store.getState().getComposerDraft(draftId)).toMatchObject({
        prompt,
        files: [{ uploadedAttachmentId: "finished" }],
      });
    },
  );

  it.each(["empty", "with upload"])(
    "keeps an edit saved before the discard flush until explicitly discarded again (%s)",
    async (initial) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      if (initial === "empty") {
        first.store
          .getState()
          .setProjectDraftThreadId(scratch, draftId, { threadId: reserved.threadId });
        first.flush();
      } else startWithUpload(first);
      using editor = await openDraftWindow(storage);
      first.store.getState().clearDraftThread(draftId);
      const state = editor.store.getState();
      state.setPrompt(draftId, (state.getComposerDraft(draftId)?.prompt ?? "") + "New text");
      editor.flush();
      first.receiveStorageEvent();
      first.setPrompt("other", "Unrelated");
      first.flush();
      await Promise.resolve();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [first, editor, reopened]) {
        expect(store.getState().getDraftIdByRef(reserved)).toBe(draftId);
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          prompt: initial === "empty" ? "New text" : "Original New text",
          files: [],
        });
      }
      discard(first);
      editor.receiveStorageEvent();
      expect(state.getDraftSession(draftId)).toBeNull();
      expect(storedPrompts(storage)).toEqual({ [threadKey("other")]: "Unrelated" });
    },
  );

  it("cleans released references even if typing continues before the editor refresh", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startWithUpload(first);
    using editor = await openDraftWindow(storage);
    discard(first);
    const state = editor.store.getState();
    state.setPrompt(draftId, state.getComposerDraft(draftId)!.prompt + "New");
    editor.flush();
    state.setPrompt(draftId, state.getComposerDraft(draftId)!.prompt + "er");
    await Promise.resolve();
    editor.flush();
    await Promise.resolve();
    using reopened = await openDraftWindow(storage);
    for (const { store } of [editor, reopened]) {
      expect(store.getState().getComposerDraft(draftId)).toMatchObject({
        prompt: "Original Newer",
        files: [],
      });
    }
  });

  it("keeps the other project's new selection when the moved session is gone", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startDraft(first);
    using editor = await openDraftWindow(storage);
    const other = scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("other"));
    const replacement = DraftId.make("replacement");
    first.store.getState().setProjectDraftThreadId(other, replacement);
    const newScratch = DraftId.make("new-scratch");
    first.store.getState().setProjectDraftThreadId(scratch, newScratch);
    discard(first);
    editor.store.getState().setProjectDraftThreadId(other, draftId);
    editor.flush();
    await Promise.resolve();
    using reopened = await openDraftWindow(storage);
    for (const { store } of [editor, reopened]) {
      expect(store.getState().getDraftSessionByProjectRef(other)?.draftId).toBe(replacement);
      expect(store.getState().getDraftSessionByProjectRef(scratch)?.draftId).toBe(newScratch);
      expect(store.getState().getDraftSession(draftId)).toBeNull();
    }
  });

  it.each([false, true])(
    "keeps a project move only with a recovered session (edit: %s)",
    async (edit) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      using editor = await openDraftWindow(storage);
      discard(first);
      const other = scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("other"));
      editor.store
        .getState()
        .setProjectDraftThreadId(other, draftId, { threadId: reserved.threadId });
      if (edit) editor.store.getState().setPrompt(draftId, "Moved draft");
      editor.flush();
      await Promise.resolve();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      expect(
        Object.values(readStored(storage).state.logicalProjectDraftThreadKeyByLogicalProjectKey),
      ).toEqual(edit ? [draftId] : []);
      for (const { store } of [editor, reopened]) {
        expect(store.getState().getDraftSessionByProjectRef(other)?.threadId).toBe(
          edit ? reserved.threadId : undefined,
        );
        expect(store.getState().getDraftSession(draftId)?.threadId).toBe(
          edit ? reserved.threadId : undefined,
        );
      }
    },
  );

  it.each(["discard", "finalize"])(
    "removes a mapping saved by another window before a stale %s",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      using editor = await openDraftWindow(storage);
      if (action === "finalize") {
        first.store.getState().clearComposerContent(draftId);
        first.store.getState().markDraftThreadPromoting(draftId, reserved);
        first.flush();
      }
      const other = scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("other"));
      editor.store
        .getState()
        .setProjectDraftThreadId(other, draftId, { threadId: reserved.threadId });
      editor.flush();
      if (action === "finalize") first.finalizePromotion(reserved);
      else first.store.getState().clearDraftThread(draftId);
      first.flush();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      expect(readStored(storage).state.logicalProjectDraftThreadKeyByLogicalProjectKey).toEqual({});
      for (const { store } of [editor, reopened]) {
        expect(store.getState().getDraftSession(draftId)).toBeNull();
        expect(store.getState().getDraftSessionByProjectRef(other)).toBeNull();
      }
    },
  );

  function expectSeparateDrafts(app: Awaited<ReturnType<typeof openDraftWindow>>) {
    const state = app.store.getState();
    expect(state.getComposerDraft(reserved)?.prompt).toBe("Follow-up");
    expect(state.getDraftIdByRef(reserved)).toBeNull();
    expect(state.getPromotedDraftRedirect(draftId)).toBeNull();
    const recovered = state.getDraftSession(draftId)!;
    expect(recovered).toMatchObject({ projectId: scratch.projectId, promotedTo: null });
    expect(recovered.threadId).not.toBe(reserved.threadId);
    const ref = scopeThreadRef(recovered.environmentId, recovered.threadId);
    expect(state.getDraftIdByRef(ref)).toBe(draftId);
    expect(state.getComposerDraft(ref)?.prompt).toBe("Late edit");
    return recovered.threadId;
  }

  function startPromotion(
    first: Awaited<ReturnType<typeof openDraftWindow>>,
    prompt = "",
    delayed = false,
  ) {
    startDraft(first);
    const state = first.store.getState();
    state.clearComposerContent(draftId);
    if (!delayed) state.markDraftThreadPromoting(draftId, reserved);
    if (prompt) state.setPrompt(draftId, prompt);
    first.flush();
  }

  it.each(["before", "after"])(
    "does not restore a sent follow-up if only the model was saved %s sending",
    async (order) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, "Next");
      using editor = await openDraftWindow(storage);
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
      editor.store.getState().setModelSelection(draftId, model);
      if (order === "before") editor.flush();
      first.finalizePromotion(reserved);
      if (order === "after") first.flush();
      first.store.getState().clearComposerContent(reserved, { sent: true });
      first.flush();
      if (order === "after") editor.flush();
      await Promise.resolve();
      first.receiveStorageEvent();
      first.finalizePromotion(reserved);
      first.flush();
      using reopened = await openDraftWindow(storage);
      expect(reopened.store.getState().getDraftSession(draftId)).toBeNull();
      expect(reopened.prompt("reserved") || "").toBe("");
      expect(storedPrompts(storage)[draftId]).toBeUndefined();
    },
  );

  it.each(["text", "leading whitespace", "another blank line", "picture arriving"])(
    "keeps the thread's newer access and model on a second promotion (%s)",
    async (content) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const prompt = content === "text" ? "Next" : content === "another blank line" ? "\n" : "";
      const typing = content === "leading whitespace" || content === "another blank line";
      startPromotion(first, prompt);
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
      const newer = createModelSelection(model.instanceId, "gpt-5.1");
      first.store.getState().setRuntimeMode(draftId, "full-access");
      first.store.getState().setModelSelection(draftId, model, { explicit: true });
      first.flush();
      using second = await openDraftWindow(storage);
      if (content === "picture arriving") {
        attachPhoto(second);
        await second.store.getState().syncPersistedAttachments(draftId, [original]);
      }
      second.finalizePromotion(reserved);
      second.flush();
      second.store.getState().setRuntimeMode(reserved, "approval-required");
      second.store.getState().setModelSelection(reserved, newer, { explicit: true });
      second.flush();
      const imageKey =
        readStored(storage).state.draftsByThreadKey[threadKey("reserved")]?.attachments?.[0]
          ?.dataUrl;
      if (content === "picture arriving") {
        expect(imageKey).toBeDefined();
        storage.removeItem(imageKey!);
      }
      if (typing) first.store.getState().setPrompt(draftId, "\n\n");
      first.finalizePromotion(reserved);
      first.flush();
      await Promise.resolve();
      if (imageKey) {
        storage.setItem(imageKey, original.dataUrl);
        first.receiveStorageEvent(imageKey);
      }
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
          prompt: typing ? "\n\n" : prompt,
          persistedAttachments: content === "picture arriving" ? [original] : [],
          runtimeMode: "approval-required",
          modelSelectionByProvider: { codex: newer },
        });
      }
    },
  );

  it.each([
    { setting: "access", event: "before" },
    { setting: "access", event: "after" },
    { setting: "model", event: "before" },
    { setting: "model", event: "after" },
    { setting: "model without text", event: "before" },
    { setting: "model without text", event: "after" },
  ])(
    "keeps the draft's unsaved $setting and the thread follow-up (storage event $event finalizing)",
    async ({ setting, event }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const settingsOnly = setting === "model without text";
      startPromotion(first, settingsOnly ? "" : "Next");
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
      const newer = createModelSelection(model.instanceId, "gpt-5.1");
      const state = first.store.getState();
      state.setRuntimeMode(draftId, "full-access");
      state.setModelSelection(draftId, model, { explicit: true });
      first.flush();
      using second = await openDraftWindow(storage);
      if (setting === "access") state.setRuntimeMode(draftId, "approval-required");
      else state.setModelSelection(draftId, newer, { explicit: true });
      second.finalizePromotion(reserved);
      if (settingsOnly) {
        second.setPrompt("reserved", "Next");
        second.store.getState().setRuntimeMode(reserved, "approval-required");
        second.store.getState().setInteractionMode(reserved, "plan");
      }
      second.flush();
      if (event === "before") first.receiveStorageEvent();
      first.finalizePromotion(reserved);
      if (event === "after") first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
          prompt: "Next",
          runtimeMode: setting === "model" ? "full-access" : "approval-required",
          interactionMode: settingsOnly ? "plan" : null,
          modelSelectionByProvider: { codex: setting === "access" ? model : newer },
          modelSelectionExplicit: true,
        });
      }
      expect(storedPrompts(storage)[draftId]).toBeUndefined();
    },
  );

  it.each([
    { prompt: "Next", event: "before", marker: "saved" },
    { prompt: "Next", event: "after", marker: "saved" },
    { prompt: "", event: "before", marker: "saved" },
    { prompt: "", event: "after", marker: "saved" },
    { prompt: "", event: "after", marker: "saved", noSettings: true },
    { prompt: "Next", event: "after", marker: "local" },
    { prompt: "Next", event: "before", marker: "absent" },
    { prompt: "", event: "after", marker: "absent" },
  ])(
    "saves access before local finalization (%j)",
    async ({ prompt, event, marker, noSettings }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      const state = first.store.getState();
      state.clearComposerContent(draftId, { sent: true });
      if (marker === "saved") state.markDraftThreadPromoting(draftId, reserved);
      if (!noSettings) state.setRuntimeMode(draftId, "full-access");
      if (prompt) state.setPrompt(draftId, prompt);
      first.flush();
      using second = await openDraftWindow(storage);
      if (marker === "local") state.markDraftThreadPromoting(draftId, reserved);
      if (marker !== "saved") second.store.getState().markDraftThreadPromoting(draftId, reserved);
      state.setRuntimeMode(draftId, "approval-required");
      second.finalizePromotion(reserved);
      second.flush();
      if (event === "before") first.receiveStorageEvent();
      first.flush();
      const expected = { prompt, runtimeMode: "approval-required" };
      expect(readStored(storage).state.draftsByThreadKey).toEqual({
        [threadKey("reserved")]: expect.objectContaining(expected),
      });
      await Promise.resolve();
      expect(state.getComposerDraft(reserved)).toMatchObject(expected);
      if (event === "after") first.receiveStorageEvent();
      first.finalizePromotion(reserved);
      first.flush();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        expect(app.store.getState().getComposerDraft(reserved)).toMatchObject(expected);
      }
    },
  );

  it.each([
    { prompt: "Next", delayed: false },
    { prompt: "", delayed: false },
    { prompt: "Next", delayed: true },
  ])(
    "keeps a saved plan when another window finalizes with unsaved access ('$prompt', delayed marker: $delayed)",
    async ({ prompt, delayed }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, prompt, delayed);
      const state = first.store.getState();
      if (prompt) state.setRuntimeMode(draftId, "full-access");
      first.flush();
      using second = await openDraftWindow(storage);
      second.store.getState().setRuntimeMode(draftId, "approval-required");
      if (delayed) state.markDraftThreadPromoting(draftId, reserved);
      state.setInteractionMode(draftId, "plan");
      first.flush();
      second.finalizePromotion(reserved);
      second.flush();

      const expected = { prompt, runtimeMode: "approval-required", interactionMode: "plan" };
      expect(readStored(storage).state.draftsByThreadKey).toEqual({
        [threadKey("reserved")]: expect.objectContaining(expected),
      });
      await Promise.resolve();
      first.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        expect(app.store.getState().getComposerDraft(reserved)).toMatchObject(expected);
      }
    },
  );

  it.each([
    { saved: "Next" },
    { saved: "Nex", event: true },
    { saved: "Next", remote: "Updated" },
    { saved: "Next", reply: "New reply", event: true },
    { saved: "Next", noSettings: true },
    { saved: "Next", onDraft: true },
  ])(
    "clears a follow-up sent before the first thread save and keeps newer edits (%j)",
    async ({ saved, event, remote, reply, noSettings, onDraft }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, saved);
      const state = first.store.getState();
      if (!noSettings) state.setRuntimeMode(draftId, "full-access");
      first.flush();
      using second = await openDraftWindow(storage);
      const sender = second.store.getState();
      if (saved !== "Next") sender.setPrompt(draftId, "Next");
      second.finalizePromotion(reserved);
      if (remote) state.setPrompt(draftId, remote);
      if (!onDraft) first.finalizePromotion(reserved);
      first.flush();
      const upload = Promise.withResolvers<void>();
      sender.clearComposerContent(reserved, { sent: true, keepSavedUntil: upload.promise });
      upload.resolve();
      await upload.promise;
      if (reply) {
        first.setPrompt("reserved", reply);
        first.flush();
      }
      if (event) second.receiveStorageEvent();
      second.flush();
      await Promise.resolve();
      first.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      const expected = { prompt: reply ?? remote ?? "", runtimeMode: "full-access" };
      expect(readStored(storage).state.draftsByThreadKey).toEqual(
        noSettings ? {} : { [threadKey("reserved")]: expect.objectContaining(expected) },
      );
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        const draft = app.store.getState().getComposerDraft(reserved);
        if (noSettings) expect(draft).toBeNull();
        else expect(draft).toMatchObject(expected);
      }
    },
  );

  it.each([
    { prompt: "", target: "draft" },
    { prompt: "Next", target: "thread" },
    { prompt: "Next", target: "thread", senderPick: "access" },
    { prompt: "Next", target: "thread", senderPick: "access", cleared: "sent" },
    { prompt: "Next", target: "thread", senderPick: "access", cleared: "erased", reverse: true },
    { prompt: "Next", target: "thread", senderPick: "access", edited: "Next!" },
    { prompt: "Next", target: "thread", senderPick: "access", edited: "Next!", reply: "Next" },
    { prompt: "Next", target: "thread", senderPick: "plan" },
    { prompt: "Next", target: "draft", senderPick: "access" },
    { prompt: "Next", target: "draft", senderPick: "plan" },
  ])(
    "keeps both windows' settings when finalizing a follow-up (%j)",
    async ({ prompt, target, senderPick, edited, reply, cleared, reverse }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, prompt);
      const state = first.store.getState();
      if (prompt) state.setRuntimeMode(draftId, reverse ? "approval-required" : "full-access");
      first.flush();
      using second = await openDraftWindow(storage);
      const sender = second.store.getState();
      const runtimeMode = reverse ? "full-access" : "approval-required";
      if (senderPick === "access") sender.setRuntimeMode(draftId, runtimeMode);
      if (senderPick === "plan") sender.setInteractionMode(draftId, "plan");
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.1");
      if (cleared) {
        first.finalizePromotion(reserved);
        state.setModelSelection(reserved, createModelSelection(model.instanceId, "gpt-5"), {
          explicit: true,
        });
        first.flush();
        second.receiveStorageEvent();
      }
      second.finalizePromotion(reserved);
      if (cleared) {
        state.setInteractionMode(reserved, "plan");
        state.setModelSelection(reserved, model, { explicit: true });
        if (cleared === "sent") state.clearComposerContent(reserved, { sent: true });
        else first.setPrompt("reserved", "");
      } else {
        if (senderPick === "access") state.setInteractionMode(draftId, "plan");
        else state.setRuntimeMode(draftId, "approval-required");
        if (target === "thread") first.finalizePromotion(reserved);
      }
      first.flush();
      if (edited) sender.setPrompt(reserved, edited);
      const upload = senderPick ? Promise.withResolvers<void>() : null;
      if (upload)
        sender.clearComposerContent(reserved, { sent: true, keepSavedUntil: upload.promise });
      second.flush();
      await Promise.resolve();
      const expected = {
        runtimeMode,
        ...(upload && { interactionMode: "plan" }),
        ...(cleared && {
          modelSelectionByProvider: { codex: model },
          modelSelectionExplicit: true,
        }),
      };
      expect(readStored(storage).state.draftsByThreadKey).toEqual({
        [threadKey("reserved")]: expect.objectContaining({
          ...expected,
          prompt: cleared ? "" : (edited ?? prompt),
        }),
      });
      const live = { ...expected, prompt: upload ? "" : prompt };
      expect(sender.getComposerDraft(reserved)).toMatchObject(live);
      if (!upload) return;
      if (reply) {
        first.receiveStorageEvent();
        expect(first.prompt("reserved")).toBe(edited);
        first.setPrompt("reserved", reply);
        first.flush();
      }
      upload.resolve();
      await upload.promise;
      second.flush();
      await Promise.resolve();
      first.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
          ...live,
          prompt: reply ?? live.prompt,
        });
      }
    },
  );

  it.each(["", "Next"])(
    "keeps the access picked after seeing the finalized thread (remaining reply: '%s')",
    async (remaining) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, "Next");
      const state = first.store.getState();
      state.setRuntimeMode(draftId, "approval-required");
      first.flush();
      using second = await openDraftWindow(storage);
      state.setRuntimeMode(draftId, "full-access");
      first.finalizePromotion(reserved);
      if (!remaining) state.clearComposerContent(reserved, { sent: true });
      first.flush();
      second.finalizePromotion(reserved);
      const editor = second.store.getState();
      expect(editor.getComposerDraft(reserved)?.runtimeMode).toBe("full-access");
      editor.setRuntimeMode(reserved, "approval-required");
      second.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      for (const app of [second, reopened]) {
        expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
          prompt: remaining,
          runtimeMode: "approval-required",
        });
      }
    },
  );

  it("keeps the saved explicit model and last access choice without restoring a sent follow-up", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startPromotion(first, "Next");
    const state = first.store.getState();
    state.setInteractionMode(draftId, "plan");
    first.flush();
    using second = await openDraftWindow(storage);
    const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
    const editor = second.store.getState();
    editor.setRuntimeMode(draftId, "approval-required");
    editor.setModelSelection(draftId, createModelSelection(model.instanceId, "gpt-5.1"));
    state.setInteractionMode(draftId, null);
    state.setRuntimeMode(draftId, "full-access");
    state.setModelSelection(draftId, model, { explicit: true });
    first.flush();
    second.finalizePromotion(reserved);
    editor.clearComposerContent(reserved, { sent: true });
    second.flush();
    await Promise.resolve();
    first.receiveStorageEvent();
    using reopened = await openDraftWindow(storage);
    for (const app of [first, second, reopened]) {
      expect(app.store.getState().getDraftSession(draftId)).toBeNull();
      expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
        prompt: "",
        runtimeMode: "approval-required",
        interactionMode: null,
        modelSelectionByProvider: { codex: model },
        modelSelectionExplicit: true,
      });
    }
  });

  it.each([
    { target: "draft", replacement: "" },
    { target: "thread", replacement: "" },
    { target: "draft", replacement: "New reply" },
    { target: "draft", replacement: "Next", sent: true },
    { target: "thread", replacement: "\n\n" },
  ])(
    "keeps only the local edit '$replacement' and access after a send clears the $target and plan",
    async ({ target, replacement, sent }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, "Next");
      const state = first.store.getState();
      state.setInteractionMode(draftId, "plan");
      first.flush();
      using second = await openDraftWindow(storage);
      second.store.getState().setRuntimeMode(draftId, "approval-required");
      second.finalizePromotion(reserved);
      if (sent) second.store.getState().clearComposerContent(reserved, { sent: true });
      if (replacement) second.setPrompt("reserved", replacement);
      if (target === "thread") first.finalizePromotion(reserved);
      const key = target === "thread" ? reserved : draftId;
      state.clearComposerContent(key, { sent: true });
      state.setInteractionMode(key, null);
      first.flush();
      second.flush();
      await Promise.resolve();
      first.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
          prompt: replacement,
          runtimeMode: "approval-required",
          interactionMode: null,
        });
      }
    },
  );

  it.each(["pending file", "pending picture", "send fallback"])(
    "keeps the %s when another window sends the same follow-up and saves a plan",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, "Next");
      const state = first.store.getState();
      const pending = pendingFile();
      if (action === "pending file") state.addFiles(draftId, [pending]);
      if (action === "pending picture") attachPhoto(first);
      state.setRuntimeMode(draftId, "full-access");
      first.flush();
      using second = await openDraftWindow(storage);
      second.store.getState().clearComposerContent(draftId, { sent: true });
      second.store.getState().setInteractionMode(draftId, "plan");
      second.flush();
      first.finalizePromotion(reserved);
      const upload = Promise.withResolvers<void>();
      if (action === "send fallback") {
        state.clearComposerContent(reserved, { sent: true, keepSavedUntil: upload.promise });
      }
      first.flush();
      await Promise.resolve();
      expect(readStored(storage).state.draftsByThreadKey[threadKey("reserved")]).toMatchObject({
        prompt: "Next",
        interactionMode: "plan",
      });
      const draft = state.getComposerDraft(reserved);
      expect(draft?.interactionMode).toBe("plan");
      if (action === "pending file") {
        expect(draft?.files[0]?.file).toBe(pending.file);
      } else if (action === "pending picture") {
        expect(draft?.images[0]?.id).toBe(photo.id);
      } else {
        expect(first.prompt("reserved")).toBe("");
        upload.resolve();
        await upload.promise;
        first.flush();
        expect(first.prompt("reserved")).toBe("");
        expect(storedPrompts(storage)).toEqual({ [threadKey("reserved")]: "" });
      }
    },
  );

  it("saves a pending plan choice alongside the promoted thread's newer access and model", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startPromotion(first);
    const state = first.store.getState();
    state.setRuntimeMode(draftId, "full-access");
    first.flush();
    using second = await openDraftWindow(storage);
    state.setInteractionMode(draftId, "plan");
    second.finalizePromotion(reserved);
    const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
    second.store.getState().setModelSelection(reserved, model, { explicit: true });
    second.store.getState().setRuntimeMode(reserved, "approval-required");
    second.setPrompt("reserved", "New reply");
    second.flush();
    first.flush();
    await Promise.resolve();
    second.receiveStorageEvent();
    using reopened = await openDraftWindow(storage);
    for (const app of [first, second, reopened]) {
      expect(app.store.getState().getDraftSession(draftId)).toBeNull();
      expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
        prompt: "New reply",
        runtimeMode: "approval-required",
        interactionMode: "plan",
        modelSelectionByProvider: { codex: model },
        modelSelectionExplicit: true,
      });
    }
  });

  it.each([
    { action: "finalize", event: null },
    { action: "save settings", event: null },
    { action: "save settings", event: "before" },
    { action: "save settings", event: "after", reuploaded: true },
    { action: "finalize with unsaved access", event: "before" },
    { action: "finalize with unsaved access", event: "after" },
  ])(
    "recognizes the same uploaded follow-up with local file bytes on $action (event: $event)",
    async ({ action, event, reuploaded }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, "Next");
      const state = first.store.getState();
      const file = new File(["text"], "notes.txt", { type: "text/plain" });
      state.addFiles(
        draftId,
        [
          {
            type: "file",
            id: "notes",
            name: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
            file,
          },
        ],
        { appendReference: true },
      );
      state.setFileUpload(draftId, "notes", ENVIRONMENT_ID, "upload-1");
      first.flush();
      using editor = await openDraftWindow(storage);
      editor.finalizePromotion(reserved);
      if (reuploaded) {
        editor.store.getState().setFileUpload(reserved, "notes", ENVIRONMENT_ID, "upload-2");
      }
      editor.flush();
      if (action !== "finalize") state.setRuntimeMode(draftId, "approval-required");
      if (event === "before") first.receiveStorageEvent();
      if (action !== "save settings") {
        first.finalizePromotion(reserved);
        if (event === "after") first.receiveStorageEvent();
      }
      first.flush();
      await Promise.resolve();
      first.receiveStorageEvent();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      expect(state.getPromotedDraftRedirect(draftId)).toEqual(reserved);
      expect(state.getComposerDraft(reserved)?.files[0]?.file).toBe(reuploaded ? null : file);
      for (const app of [first, editor, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        if (action !== "finalize") {
          expect(app.store.getState().getComposerDraft(reserved)?.runtimeMode).toBe(
            "approval-required",
          );
        }
        expect(app.store.getState().getComposerDraft(reserved)?.files).toMatchObject([
          { uploadedAttachmentId: reuploaded ? "upload-2" : "upload-1" },
        ]);
      }
      expect(storedPrompts(storage)[draftId]).toBeUndefined();
    },
  );

  it("keeps the sent message cleared when access changes before promotion", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startDraft(first);
    using editor = await openDraftWindow(storage);
    first.store.getState().clearComposerContent(draftId);
    first.flush();
    changeAccess(editor);
    editor.flush();
    expect(storedPrompts(storage)[draftId] ?? "").toBe("");
    first.finalizePromotion(reserved);
    first.flush();
    using reopened = await openDraftWindow(storage);
    expect(reopened.store.getState().getDraftSession(draftId)).toBeNull();
    expect(reopened.prompt("reserved") ?? "").toBe("");
  });

  it.each([
    { order: "before", followUp: "" },
    { order: "before marking", followUp: "Follow-up" },
    { order: "after", followUp: "" },
    { order: "before", followUp: "Follow-up" },
    { order: "after", followUp: "Follow-up" },
    { order: "after", followUp: "Late edit" },
    { order: "before", followUp: "Late edit" },
  ])(
    "keeps a lagging editor's work saved $order the promotion flush (thread text: '$followUp')",
    async ({ order, followUp }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      if (order === "before marking") {
        startDraft(first);
        first.store.getState().clearComposerContent(draftId);
        first.flush();
      } else startPromotion(first);
      using editor = await openDraftWindow(storage);
      if (order === "before marking")
        first.store.getState().markDraftThreadPromoting(draftId, reserved);
      first.finalizePromotion(reserved);
      if (followUp) first.store.getState().setPrompt(reserved, followUp);
      if (order === "after") first.flush();
      editor.store.getState().setPrompt(draftId, "Late edit");
      editor.flush();
      first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();

      // Only the first window has the server shell, even after the editor saves.
      first.finalizePromotion(reserved);
      first.flush();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      if (followUp === "Follow-up") {
        const recovered = expectSeparateDrafts(first);
        expect(expectSeparateDrafts(editor)).toBe(recovered);
        expect(expectSeparateDrafts(reopened)).toBe(recovered);
        return;
      }
      expect(storedPrompts(storage)[draftId]).toBeUndefined();
      expect(editor.store.getState().getPromotedDraftRedirect(draftId)).toEqual(reserved);
      for (const app of [first, editor, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        expect(app.prompt("reserved")).toBe("Late edit");
      }
    },
  );

  it.each(["unchanged", "suffix", "agent only", "replacement", "missing bytes"])(
    "finalizes a shared follow-up once and keeps distinct edits (%s)",
    async (edit) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startPromotion(first, "Next");
      attachPhoto(first);
      const original = { ...photo, dataUrl: "data:image/png;base64,eA==" };
      await first.store.getState().syncPersistedAttachments(draftId, [original]);
      first.flush();
      const imageKey =
        readStored(storage).state.draftsByThreadKey[draftId]!.attachments![0]!.dataUrl;
      if (edit === "missing bytes") storage.removeItem(imageKey);
      using editor = await openDraftWindow(storage);
      const state = editor.store.getState();
      if (edit === "suffix") state.setPrompt(draftId, "Next more");
      if (edit === "agent only") state.setAgentOnly(draftId, true);
      if (edit === "replacement") {
        state.replaceImageFile(
          draftId,
          photo.id,
          new File(["y"], photo.name, { type: photo.mimeType }),
        );
      }
      first.finalizePromotion(reserved);
      first.flush();
      editor.finalizePromotion(reserved);
      editor.flush();
      await Promise.resolve();
      if (edit === "unchanged") {
        expect(state.getPromotedDraftRedirect(draftId)).toEqual(reserved);
        expect(state.getDraftSession(draftId)).toBeNull();
        expect(storedPrompts(storage)).toEqual({ [threadKey("reserved")]: "Next" });
        return;
      }
      const recovered = state.getDraftSession(draftId);
      expect(recovered).toMatchObject({ promotedTo: null });
      expect(recovered?.threadId).not.toBe(reserved.threadId);
      let expected = [original];
      if (edit === "replacement") {
        expect(await state.getComposerDraft(draftId)?.images[0]?.file.text()).toBe("y");
        expected = [{ ...photo, dataUrl: "data:image/png;base64,eQ==" }];
        await state.syncPersistedAttachments(draftId, expected);
        editor.flush();
      }
      if (edit === "missing bytes") {
        storage.setItem(imageKey, original.dataUrl);
        expected = [];
      }
      using reopened = await openDraftWindow(storage);
      expect(reopened.store.getState().getDraftSession(draftId)?.threadId).toBe(
        recovered?.threadId,
      );
      expect(reopened.store.getState().getComposerDraft(draftId)).toMatchObject({
        prompt: edit === "suffix" ? "Next more" : "Next",
        agentOnly: edit === "agent only",
        persistedAttachments: expected,
      });
      expect(reopened.store.getState().getComposerDraft(reserved)).toMatchObject({
        prompt: "Next",
        agentOnly: false,
        persistedAttachments: [original],
      });
    },
  );

  it("keeps an unsaved follow-up when a late edit triggers automatic promotion again", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startDraft(first);
    using editor = await openDraftWindow(storage);
    first.store.getState().clearComposerContent(draftId);
    first.finalizePromotion(reserved);
    first.flush();
    expect(first.store.getState().getPromotedDraftRedirect(draftId)).toEqual(reserved);

    const registry = AtomRegistry.make();
    onTestFinished(() => registry.dispose());
    const shell = Atom.make({ latestRun: null, latestUserMessageAt: "2026-12-26T00:00:00.000Z" });
    onTestFinished(
      first.subscribePromotion({
        registry,
        threadRefsAtom: Atom.make([reserved]),
        threadShellAtom: () => shell,
      }),
    );
    editor.store.getState().setPrompt(draftId, "Late edit");
    first.store.getState().setPrompt(reserved, "Follow-up");
    editor.flush();
    expect(storedPrompts(storage)).toEqual({ [draftId]: "Late edit" });
    first.receiveStorageEvent();
    expect(first.store.getState().getDraftIdByRef(reserved)).toBe(draftId);
    await vi.waitFor(() => expect(first.store.getState().getDraftIdByRef(reserved)).toBeNull());
    const recovered = expectSeparateDrafts(first);
    first.flush();
    using reopened = await openDraftWindow(storage);
    expect(expectSeparateDrafts(reopened)).toBe(recovered);
  });

  it.each(["before the edit", "after the edit", "after reopening"])(
    "keeps both drafts through fresh-window promotion when the follow-up saves %s",
    async (when) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      using editor = await openDraftWindow(storage);
      first.store.getState().clearComposerContent(draftId);
      first.finalizePromotion(reserved);
      first.flush();
      first.store.getState().setPrompt(reserved, "Follow-up");
      editor.store.getState().setPrompt(draftId, "Late edit");
      if (when === "before the edit") first.flush();
      editor.flush();
      if (when === "after the edit") first.flush();

      using fresh = await openDraftWindow(storage);
      if (when === "before the edit") expectSeparateDrafts(fresh);
      if (when === "after reopening") first.flush();
      fresh.finalizePromotion(reserved);
      fresh.flush();
      const recovered = expectSeparateDrafts(fresh);
      first.receiveStorageEvent();
      editor.receiveStorageEvent();
      first.finalizePromotion(reserved);
      first.flush();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, editor, reopened]) {
        expect(expectSeparateDrafts(app)).toBe(recovered);
      }
    },
  );

  it.each(["before upload", "while promoting", "after flush"])(
    "keeps a send reachable until dispatch when discarded %s",
    async (when) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      if (when === "before upload") startDraft(first);
      else startWithUpload(first);
      using sender = await openDraftWindow(storage);
      if (when !== "after flush") discard(first);
      const upload = Promise.withResolvers<void>();
      const state = sender.store.getState();
      state.clearComposerContent(draftId, { keepSavedUntil: upload.promise, sent: true });
      if (when === "while promoting") {
        state.markDraftThreadPromoting(draftId, reserved);
        sender.receiveStorageEvent();
      }
      sender.flush();
      if (when === "after flush") discard(first);
      await Promise.resolve();
      sender.receiveStorageEvent();
      expect(state.getDraftIdByRef(reserved)).toBe(draftId);
      expect(state.getComposerDraft(draftId)).toBeNull();
      using during = await openDraftWindow(storage);
      expect(during.store.getState().getDraftIdByRef(reserved)).toBe(draftId);
      expect(during.store.getState().getComposerDraft(draftId)).toMatchObject({
        prompt: "Original",
        files: [],
      });
      upload.resolve();
      await upload.promise;
      if (when !== "after flush") sender.finalizePromotion(reserved);
      sender.flush();
      if (when !== "after flush") {
        expect(state.getPromotedDraftRedirect(draftId)).toEqual(reserved);
      }
      expect(state.getComposerDraft(draftId)).toBeNull();
      expect(storedPrompts(storage)).toEqual({});
      using reopened = await openDraftWindow(storage);
      expect(reopened.store.getState().getDraftSession(draftId)).toBeNull();
    },
  );

  it.each(["no flush", "discard first", "upload first", "discard twice", "with picture"])(
    "restores a failed send without the released upload (%s)",
    async (order) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startWithUpload(first);
      const picture = { ...photo, dataUrl: "data:image/png;base64,AQ==" };
      if (order === "with picture") {
        attachPhoto(first);
        await first.store.getState().syncPersistedAttachments(draftId, [picture]);
        first.flush();
      }
      using editor = await openDraftWindow(storage);
      if (order !== "upload first") discard(first);
      const state = editor.store.getState();
      const snapshot = state.getComposerDraft(draftId)!;
      const upload = Promise.withResolvers<void>();
      state.clearComposerContent(draftId, { keepSavedUntil: upload.promise, sent: true });
      if (order !== "no flush") editor.flush();
      if (order === "discard twice") {
        first.receiveStorageEvent();
        expect(first.store.getState().getDraftSession(draftId)).not.toBeNull();
        discard(first);
      }
      if (order === "upload first") {
        discard(first);
        editor.receiveStorageEvent();
        await Promise.resolve();
        expect(state.getComposerDraft(draftId)).toBeNull();
        expect(state.getDraftIdByRef(reserved)).toBe(draftId);
      }
      expect(editor.canRestore(draftId)).toBe(true);
      state.setPrompt(draftId, snapshot.prompt);
      state.addFiles(draftId, snapshot.files);
      if (order === "with picture") attachPhoto(editor);
      upload.resolve();
      await upload.promise;
      if (order === "with picture") await state.syncPersistedAttachments(draftId, [picture]);
      editor.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [editor, reopened]) {
        expect(store.getState().getDraftIdByRef(reserved)).toBe(draftId);
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          prompt: "Original",
          files: [],
          persistedAttachments: order === "with picture" ? [picture] : [],
        });
      }
    },
  );

  it.each([false, true])(
    "never refills a sending composer after discard (live follow-up: %s)",
    async (followUp) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startWithUpload(first);
      using editor = await openDraftWindow(storage);
      discard(first);
      const current = editor.store.getState();
      current.setPrompt(draftId, current.getComposerDraft(draftId)!.prompt + "New text");
      const upload = Promise.withResolvers<void>();
      current.clearComposerContent(draftId, { keepSavedUntil: upload.promise, sent: true });
      if (followUp) current.setPrompt(draftId, "Next message");
      editor.flush();
      await Promise.resolve();
      // The write already saw the discard, even if its storage event is still in transit.
      expect(editor.store.getState().logicalProjectDraftThreadKeyByLogicalProjectKey).toEqual({});
      editor.receiveStorageEvent();
      const live = () => editor.store.getState().getComposerDraft(draftId)?.prompt;
      expect(live()).toBe(followUp ? "Next message" : undefined);
      expect(storedPrompts(storage)[draftId]).toBe(followUp ? "Next message" : "Original New text");
      expect(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain("notes.txt");
      if (!followUp) {
        changeAccess(editor);
        editor.flush();
        editor.receiveStorageEvent();
        expect(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain("notes.txt");
        expect(live() ?? "").toBe("");
      }
      upload.resolve();
      await upload.promise;
      editor.flush();
      editor.receiveStorageEvent();
      expect(live() ?? "").toBe(followUp ? "Next message" : "");
      using reopened = await openDraftWindow(storage);
      expect(reopened.store.getState().getComposerDraft(draftId)?.prompt ?? "").toBe(live() ?? "");
      if (followUp) expect(reopened.store.getState().getDraftIdByRef(reserved)).toBe(draftId);
    },
  );

  it("keeps the reload copy clean if a follow-up is typed and erased during upload", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startWithUpload(first);
    using editor = await openDraftWindow(storage);
    discard(first);
    const upload = Promise.withResolvers<void>();
    const state = editor.store.getState();
    state.clearComposerContent(draftId, { keepSavedUntil: upload.promise, sent: true });
    state.setPrompt(draftId, "Next message");
    editor.flush();
    state.setPrompt(draftId, "");
    editor.flush();
    editor.receiveStorageEvent();
    expect(storedPrompts(storage)[draftId]).toBe("Original");
    expect(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain("notes.txt");
    expect(state.getComposerDraft(draftId)?.prompt ?? "").toBe("");
    upload.resolve();
    await upload.promise;
    editor.flush();
    expect(storedPrompts(storage)).toEqual({});
  });

  const reference = formatComposerContextReference({
    kind: "image",
    contextId: toKindScopedComposerContextId("image", photo.id),
    label: photo.name,
  });
  function attachPhoto(editor: Awaited<ReturnType<typeof openDraftWindow>>, picture = photo) {
    editor.store.getState().addImages(draftId, [
      {
        ...picture,
        type: "image",
        file: new File(["x"], picture.name, { type: picture.mimeType }),
        previewUrl: "blob:" + picture.id,
      },
    ]);
  }

  const newer = DraftId.make("newer");
  function startOlderDraft(first: Awaited<ReturnType<typeof openDraftWindow>>) {
    startDraft(first);
    const state = first.store.getState();
    state.setProjectDraftThreadId(scratch, newer);
    return state;
  }

  const original = { ...photo, dataUrl: "data:image/png;base64,AA==" };
  const incoming = { ...photo, id: "incoming", name: "incoming.png" };
  const saved = { ...incoming, dataUrl: "data:image/png;base64,AQ==" };
  async function saveIncomingPhoto(
    second: Awaited<ReturnType<typeof openDraftWindow>>,
    storage: SharedLocalStorage,
    keepOriginal = false,
  ) {
    const remote = second.store.getState();
    remote.setPrompt(draftId, "");
    attachPhoto(second, incoming);
    await remote.syncPersistedAttachments(draftId, keepOriginal ? [original, saved] : [saved]);
    second.flush();
    return readStored(storage).state.draftsByThreadKey[draftId]!.attachments!.at(-1)!.dataUrl;
  }

  it.each(["save before event", "save after event", "change access", "send"])(
    "keeps the older session when another window replaces a missing picture (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const state = startOlderDraft(first);
      if (action === "save after event" || action === "send") {
        state.setRuntimeMode(draftId, "approval-required");
      }
      first.flush();
      using second = await openDraftWindow(storage);
      const remote = second.store.getState();
      storage.removeItem(await saveIncomingPhoto(second, storage));
      first.receiveStorageEvent();
      expect(state.getComposerDraft(draftId)?.images ?? []).toEqual([]);

      if (action === "change access") {
        state.setRuntimeMode(draftId, "approval-required");
        first.flush();
        await Promise.resolve();
        second.receiveStorageEvent();
      }
      if (action === "send") {
        const upload = Promise.withResolvers<void>();
        remote.clearComposerContent(draftId, { sent: true, keepSavedUntil: upload.promise });
        remote.markDraftThreadPromoting(draftId, reserved);
        second.flush();
        first.receiveStorageEvent();
        upload.resolve();
        await upload.promise;
      } else {
        remote.removeImage(draftId, incoming.id);
        remote.setPrompt(draftId, "important");
      }
      second.flush();
      if (action !== "save before event") first.receiveStorageEvent();
      state.setPrompt(newer, "New message");
      first.flush();
      if (action === "save before event") first.receiveStorageEvent();

      using reopened = await openDraftWindow(storage);
      for (const { store } of [first, reopened]) {
        expect(store.getState().getDraftIdByRef(reserved)).toBe(draftId);
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          prompt: action === "send" ? "" : "important",
          runtimeMode: action === "save before event" ? null : "approval-required",
          images: [],
        });
      }
    },
  );

  it.each(["access", "type and erase", "send"])(
    "refreshes an edited older session after another window replaces or sends its missing picture (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const state = startOlderDraft(first);
      state.setRuntimeMode(draftId, "approval-required");
      first.flush();
      using second = await openDraftWindow(storage);
      const remote = second.store.getState();
      storage.removeItem(await saveIncomingPhoto(second, storage));
      first.receiveStorageEvent();
      expect(state.getComposerDraft(draftId)?.images).toEqual([]);

      if (action === "type and erase") {
        state.setPrompt(draftId, "temporary");
        state.setPrompt(draftId, "");
      } else {
        state.setRuntimeMode(draftId, "auto-accept-edits");
      }
      if (action === "send") {
        remote.clearComposerContent(draftId, { sent: true });
        remote.markDraftThreadPromoting(draftId, reserved);
      } else {
        remote.removeImage(draftId, incoming.id);
        remote.setPrompt(draftId, "important");
        remote.setDraftThreadContext(draftId, { branch: "new-branch" });
      }
      second.flush();
      if (action === "type and erase") first.receiveStorageEvent();
      first.flush();
      if (action !== "access") await Promise.resolve();
      state.setPrompt(newer, "New message");
      first.flush();
      await Promise.resolve();

      using reopened = await openDraftWindow(storage);
      for (const { store } of [first, reopened]) {
        const session = store.getState().getDraftSession(draftId);
        if (action === "send") expect(session?.promotedTo).toEqual(reserved);
        else expect(session?.branch).toBe("new-branch");
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          prompt: action === "send" ? "" : "important",
          runtimeMode: action === "type and erase" ? "approval-required" : "auto-accept-edits",
          images: [],
        });
      }
    },
  );

  function emptyWhileTyping(
    storage: SharedLocalStorage,
    first: Awaited<ReturnType<typeof openDraftWindow>>,
    second: Awaited<ReturnType<typeof openDraftWindow>>,
  ) {
    second.store.getState().setPrompt(draftId, "typing");
    const state = first.store.getState();
    state.setPrompt(draftId, "");
    first.flush();
    expect(readStored(storage).state.draftThreadsByThreadKey[draftId]).toBeUndefined();
    expect(state.getDraftIdByRef(reserved)).toBe(draftId);
    second.receiveStorageEvent();
  }

  const localBranch = {
    branch: "local",
    worktreePath: null,
    envMode: "local",
    environmentSelection: "manual",
    projectRef: scratch,
  } as const;
  const featureWorktree = {
    branch: "feature",
    worktreePath: "/worktrees/feature",
    envMode: "worktree",
    environmentSelection: "manual",
    projectRef: scratch,
  } as const;

  it.each(["ready", "delayed", "change access", "change branch"])(
    "adopts the other window's edits to an emptied older session (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const state = startOlderDraft(first);
      changeAccess(first);
      first.flush();
      using second = await openDraftWindow(storage);
      emptyWhileTyping(storage, first, second);
      const remote = second.store.getState();

      remote.setDraftThreadContext(draftId, { ...localBranch, branch: "new-branch" });
      changeAccess(second, "full-access");
      const key = await saveIncomingPhoto(second, storage);
      if (action === "change access" || action === "change branch") {
        if (action === "change access") changeAccess(first, "auto-accept-edits");
        else state.setDraftThreadContext(draftId, localBranch);
        first.flush();
        await Promise.resolve();
      }
      if (action === "delayed") storage.removeItem(key);
      first.receiveStorageEvent();
      if (action === "delayed") {
        storage.setItem(key, saved.dataUrl);
        first.receiveStorageEvent(key);
      }
      state.setPrompt(newer, "New message");
      first.flush();

      using reopened = await openDraftWindow(storage);
      for (const { store } of [first, reopened]) {
        expect(store.getState().getDraftSession(draftId)?.branch).toBe(
          action === "change branch" ? "local" : "new-branch",
        );
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          runtimeMode: action === "change access" ? "auto-accept-edits" : "full-access",
          persistedAttachments: [saved],
        });
      }
    },
  );

  const machine = EnvironmentId.make("other-machine");
  const balanced = {
    projectRef: scopeProjectRef(machine, ProjectId.make("remote-project")),
    environmentSelection: "auto",
    loadBalancedEnvironmentId: machine,
  } as const;
  it.each([
    { choice: "a local branch", update: localBranch, refill: featureWorktree },
    { choice: "a local branch after a machine move", update: localBranch, refill: balanced },
    {
      choice: "another project",
      refill: featureWorktree,
      update: {
        projectRef: scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("other-project")),
        environmentSelection: "manual",
      },
    },
    { choice: "automatic routing", update: balanced, refill: featureWorktree },
    { choice: "an access change", update: null, refill: balanced },
  ] as const)(
    "keeps one complete workspace when a refilled draft races with $choice",
    async ({ update, refill }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const state = startOlderDraft(first);
      first.flush();
      using second = await openDraftWindow(storage);
      emptyWhileTyping(storage, first, second);
      const remote = second.store.getState();
      remote.setDraftThreadContext(draftId, refill);
      changeAccess(second, "full-access");
      remote.setInteractionMode(draftId, "plan");
      remote.setDraftThreadContext(draftId, { interactionMode: "plan" });
      remote.setPrompt(draftId, "important");
      second.flush();

      if (update) state.setDraftThreadContext(draftId, update);
      else changeAccess(first, "auto-accept-edits");
      const chosen = (update ? state : remote).getDraftSession(draftId)!;
      const runtimeMode = update ? "full-access" : "auto-accept-edits";
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [first, second, reopened]) {
        const live = store.getState();
        expect(live.getDraftSession(draftId)).toEqual({
          ...chosen,
          runtimeMode,
          interactionMode: "plan",
        });
        expect(live.getDraftIdByRef(scopeThreadRef(chosen.environmentId, reserved.threadId))).toBe(
          draftId,
        );
        expect(live.getComposerDraft(draftId)).toMatchObject({
          prompt: "important",
          runtimeMode,
          interactionMode: "plan",
        });
      }
    },
  );

  it.each(["change access", "change access after send", "discard", "type"])(
    "preserves concurrent edits to a refilled older session (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const state = startOlderDraft(first);
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
      state.setModelSelection(draftId, model);
      if (action !== "type") changeAccess(first);
      first.flush();
      using second = await openDraftWindow(storage);
      emptyWhileTyping(storage, first, second);
      const remote = second.store.getState();

      const sent = action === "change access after send";
      remote.setDraftThreadContext(draftId, { ...featureWorktree, workspaceExplicit: true });
      const { projectRef, ...workspace } = featureWorktree;
      changeAccess(second, "full-access");
      remote.setInteractionMode(draftId, "plan");
      if (sent) {
        remote.clearComposerContent(draftId, { sent: true });
        remote.markDraftThreadPromoting(draftId, reserved);
      }
      remote.setPrompt(draftId, "important");
      second.flush();

      if (action === "discard") state.clearDraftThread(draftId);
      else if (action === "type") state.setPrompt(draftId, "mine");
      else changeAccess(first, "auto-accept-edits");
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      const runtimeMode =
        action === "discard" || action === "type" ? "full-access" : "auto-accept-edits";
      for (const { store } of [first, second, reopened]) {
        expect(store.getState().getDraftSession(draftId)).toMatchObject({
          ...workspace,
          ...projectRef,
          workspaceExplicit: true,
          runtimeMode,
          promotedTo: sent ? reserved : null,
        });
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          prompt: action === "type" ? "mine" : "important",
          runtimeMode,
          interactionMode: "plan",
          modelSelectionByProvider: { codex: model },
        });
      }
      if (sent) {
        reopened.finalizePromotion(reserved);
        reopened.flush();
        expect(storedPrompts(storage)[draftId]).toBeUndefined();
        expect(storedPrompts(storage)[threadKey("reserved")]).toBe("important");
      }
    },
  );

  it.each([
    { failed: true, event: true },
    { failed: false, event: true },
    { failed: true, event: false },
    { failed: false, event: false },
    { failed: false, event: false, older: true },
    { failed: false, event: true, eraseFirst: true },
  ])(
    "keeps newly chosen access when adopting text after picture removal %j",
    async ({ failed, event, older, eraseFirst }) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      if (older) startOlderDraft(sender);
      else startDraft(sender);
      const state = sender.store.getState();
      state.setPrompt(draftId, "Caption " + reference);
      state.setInteractionMode(draftId, "default");
      attachPhoto(sender);
      await state.syncPersistedAttachments(draftId, [original]);
      sender.flush();

      using editor = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      state.clearComposerContent(draftId, { sent: true, keepSavedUntil: upload.promise });
      sender.flush();
      const remote = editor.store.getState();
      remote.removeImage(draftId, photo.id);
      remote.setInteractionMode(draftId, "plan");
      editor.flush();
      if (event) sender.receiveStorageEvent();
      expect(state.getComposerDraft(draftId)?.prompt).toBe("");
      changeAccess(sender);
      sender.flush();
      if (event) editor.receiveStorageEvent();

      if (eraseFirst) {
        remote.setPrompt(draftId, "");
        editor.flush();
        sender.receiveStorageEvent();
      }
      if (failed) expect(sender.canRestore(draftId)).toBe(false);
      else {
        remote.setPrompt(draftId, "Reply");
        editor.flush();
        if (event) sender.receiveStorageEvent();
      }
      upload.resolve();
      await upload.promise;
      sender.flush();
      await Promise.resolve();

      const expected = {
        prompt: failed ? "Caption" : "Reply",
        runtimeMode: "approval-required",
        interactionMode: "plan",
      };
      expect(state.getComposerDraft(draftId)).toMatchObject({ ...expected, images: [] });
      expect(readStored(storage).state.draftsByThreadKey[draftId]).toMatchObject({
        ...expected,
        attachments: [],
      });
      expect(state.getDraftSession(draftId)?.runtimeMode).toBe("approval-required");
    },
  );

  it.each([
    { full: true, outcome: "sent" },
    { full: true, outcome: "restore" },
    { full: false, outcome: "sent" },
    { full: false, outcome: "restore" },
    { full: false, outcome: "check recovery" },
  ])(
    "keeps the sender's access after the caption is erased during upload %j",
    async ({ full, outcome }) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      startDraft(sender);
      const state = sender.store.getState();
      if (full) state.setRuntimeMode(draftId, "full-access");
      const caption = "Caption " + reference;
      state.setPrompt(draftId, caption);
      attachPhoto(sender);
      await state.syncPersistedAttachments(draftId, [original]);
      sender.flush();
      // Load recovery against the sender's store before opening a fresh module graph.
      const { restoreComposerDraft } = await import("../../components/chat/chatViewSend");
      const { snapshotComposerSend } = await import("../../components/ChatView.logic");
      const snapshot = snapshotComposerSend({
        ...state.getComposerDraft(draftId)!,
        sendableTerminalContexts: [],
      });

      using editor = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      state.clearComposerContent(draftId, { sent: true, keepSavedUntil: upload.promise });
      sender.flush();
      editor.receiveStorageEvent();
      const remote = editor.store.getState();
      remote.removeImage(draftId, photo.id);
      editor.flush();
      sender.receiveStorageEvent();
      changeAccess(sender);
      sender.flush();
      editor.receiveStorageEvent();
      remote.setPrompt(draftId, "");
      editor.flush();
      sender.receiveStorageEvent();

      const sent = outcome === "sent";
      const restore = outcome === "restore";
      if (sent) state.markDraftThreadPromoting(draftId, reserved);
      else {
        expect(sender.canRestore(draftId)).toBe(true);
        expect(state.getComposerDraft(draftId)?.runtimeMode).toBe("approval-required");
        if (restore) restoreComposerDraft(draftId, snapshot);
      }
      upload.resolve();
      await upload.promise;
      if (restore) await state.syncPersistedAttachments(draftId, [original]);
      sender.flush();
      await Promise.resolve();
      if (sent) {
        sender.finalizePromotion(reserved);
        sender.flush();
      }
      using reopened = await openDraftWindow(storage);
      for (const { store } of [sender, reopened]) {
        expect(store.getState().getComposerDraft(sent ? reserved : draftId)).toMatchObject({
          prompt: restore ? caption : "",
          runtimeMode: "approval-required",
          images: restore ? [{ id: photo.id }] : [],
          persistedAttachments: restore ? [original] : [],
        });
        const session = store.getState().getDraftSession(draftId);
        if (sent) expect(session).toBeNull();
        else
          expect(session).toMatchObject({
            threadId: reserved.threadId,
            runtimeMode: "approval-required",
          });
      }
    },
  );

  it.each(["before seeing the caption", "during upload", "before a failed send"])(
    "keeps only unsent text when another window removes the picture %s",
    async (when) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      const state = startOlderDraft(sender);
      const seen = when !== "before seeing the caption";
      const caption = "Caption " + reference;
      state.setPrompt(draftId, seen ? caption : reference);
      attachPhoto(sender);
      await state.syncPersistedAttachments(draftId, [original]);
      sender.flush();

      using editor = await openDraftWindow(storage);
      if (!seen) {
        editor.store.getState().removeImage(draftId, photo.id);
        state.setPrompt(draftId, caption);
      }
      const upload = Promise.withResolvers<void>();
      state.clearComposerContent(draftId, { sent: true, keepSavedUntil: upload.promise });
      sender.flush();
      if (seen) editor.store.getState().removeImage(draftId, photo.id);
      editor.flush();
      expect(storedPrompts(storage)[draftId]).toBe("Caption");
      if (seen) sender.receiveStorageEvent();

      const failed = when === "before a failed send";
      if (failed) expect(sender.canRestore(draftId)).toBe(false);
      else state.markDraftThreadPromoting(draftId, reserved);
      upload.resolve();
      await upload.promise;
      sender.flush();
      await Promise.resolve();
      if (failed) {
        expect(state.getComposerDraft(draftId)?.prompt).toBe("Caption");
        expect(storedPrompts(storage)[draftId]).toBe("Caption");
        return;
      }
      sender.finalizePromotion(reserved);
      sender.flush();
      using reopened = await openDraftWindow(storage);
      expect(reopened.store.getState().getDraftSession(draftId)).toBeNull();
      expect(reopened.prompt("reserved") ?? "").toBe("");
    },
  );

  it.each([
    { delivery: "before", originalPrompt: reference, newPrompt: "Newer text " + reference },
    { delivery: "after", originalPrompt: "", newPrompt: "Newer text" },
    { delivery: "before", originalPrompt: "", newPrompt: null },
  ])(
    "keeps concurrent edits when removing the last picture %j",
    async ({ delivery, originalPrompt, newPrompt }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const state = startOlderDraft(first);
      state.setPrompt(draftId, originalPrompt);
      attachPhoto(first);
      await state.syncPersistedAttachments(draftId, [original]);
      first.flush();

      using second = await openDraftWindow(storage);
      state.removeImage(draftId, photo.id);
      const editor = delivery === "after" ? state : second.store.getState();
      editor.setRuntimeMode(draftId, "approval-required");
      editor.setDraftThreadContext(draftId, { branch: "analysis" });
      if (newPrompt === null) second.store.getState().addFiles(draftId, [uploadedFile]);
      else second.store.getState().setPrompt(draftId, newPrompt);
      second.flush();
      if (delivery === "after") first.receiveStorageEvent();
      first.flush();

      const expected =
        newPrompt === null ? { files: [{ id: uploadedFile.id }] } : { prompt: "Newer text" };
      expect(readStored(storage).state.draftsByThreadKey[draftId]).toMatchObject({
        ...expected,
        attachments: [],
      });
      await Promise.resolve();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [first, second, reopened]) {
        expect(store.getState().getDraftSession(draftId)?.branch).toBe("analysis");
        expect(store.getState().getDraftIdByRef(reserved)).toBe(draftId);
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          ...expected,
          images: [],
          runtimeMode: "approval-required",
        });
      }
    },
  );

  it.each([
    { action: "last picture", caption: "", expected: "new text" },
    { action: "extend caption", caption: "Original ", expected: "Original new text" },
    { action: "two pictures", caption: "", expected: "new text" },
    { action: "change access", caption: "", expected: "new text" },
    { action: "erase here", caption: "Original ", expected: null },
    { action: "erase elsewhere", caption: "Original ", expected: null },
    { action: "clear", caption: "", expected: null },
    { action: "clear elsewhere", caption: "Original ", expected: null },
    { action: "pending replacement", caption: "Original ", expected: "Original" },
    { action: "clear then retype", caption: "Original ", expected: "Original" },
  ])(
    "merges a picture removal with a concurrent project draft edit ($action)",
    async ({ action, caption, expected }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      const state = first.store.getState();
      state.setPrompt(draftId, caption ? caption + reference : "");
      attachPhoto(first);
      const keep = action === "two pictures" ? [saved] : [];
      if (keep.length) attachPhoto(first, incoming);
      await state.syncPersistedAttachments(draftId, [original, ...keep]);
      first.flush();

      using second = await openDraftWindow(storage);
      if (action === "clear" || action === "clear then retype") {
        state.clearComposerContent(draftId);
        if (action === "clear then retype") state.setPrompt(draftId, "Original");
      } else {
        state.removeImage(draftId, photo.id);
      }
      const replacing = action === "pending replacement";
      if (replacing) attachPhoto(first, incoming);
      if (action === "erase here") state.setPrompt(draftId, "");
      if (action === "change access") state.setRuntimeMode(draftId, "approval-required");
      const remote = second.store.getState();
      if (action === "clear elsewhere" || replacing) remote.clearComposerContent(draftId);
      else if (action === "erase elsewhere") remote.setPrompt(draftId, "");
      else remote.setPrompt(draftId, caption + "new text " + reference);
      second.flush();
      first.flush();

      if (replacing) {
        // Let the post-save refresh run before the replacement finishes encoding.
        await Promise.resolve();
        expect(state.getComposerDraft(draftId)).toMatchObject({
          prompt: expected,
          images: [{ id: incoming.id }],
          persistedAttachments: [],
        });
        await state.syncPersistedAttachments(draftId, [saved]);
        first.flush();
      }
      const pictures = replacing ? [saved] : keep;
      using reopened = await openDraftWindow(storage);
      for (const { store } of [first, reopened]) {
        const draft = store.getState().getComposerDraft(draftId);
        if (expected === null) {
          expect(draft).toBeNull();
        } else {
          expect(draft).toMatchObject({
            prompt: expected,
            images: pictures.map(({ id }) => ({ id })),
            persistedAttachments: pictures,
            runtimeMode: action === "change access" ? "approval-required" : null,
          });
        }
      }
    },
  );

  it.each(["mode", "other draft", "remove visible", "remove only", "clear", "remote discard"])(
    "retains an older draft session only while pictures remain (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const state = startOlderDraft(first);
      const visible = action === "remove visible" || action === "remove only" || action === "clear";
      if (visible) {
        state.setPrompt(draftId, "");
        attachPhoto(first);
        await state.syncPersistedAttachments(draftId, [original]);
      }
      first.flush();

      using second = await openDraftWindow(storage);
      if (action !== "remove only") {
        const key = await saveIncomingPhoto(second, storage, visible);
        storage.removeItem(key);
        first.receiveStorageEvent();
        expect(state.getComposerDraft(draftId)?.images.map(({ id }) => id) ?? []).toEqual(
          visible ? [photo.id] : [],
        );
        if (action === "other draft") {
          state.setPrompt(newer, "New message");
          first.flush();
          storage.setItem(key, saved.dataUrl);
          first.receiveStorageEvent(key);
          expect(state.getComposerDraft(draftId)?.persistedAttachments).toEqual([saved]);
        }
      }
      if (action === "mode") state.setRuntimeMode(draftId, "approval-required");
      if (action === "remove visible" || action === "remove only")
        state.removeImage(draftId, photo.id);
      if (action === "clear") state.clearComposerContent(draftId);
      if (action === "remote discard") {
        discard(second);
        first.receiveStorageEvent();
        expect(state.getDraftSession(draftId)).toBeNull();
      }
      first.flush();

      const stored = readStored(storage).state;
      expect(Object.values(stored.logicalProjectDraftThreadKeyByLogicalProjectKey)).toEqual([
        newer,
      ]);
      if (action === "mode" || action === "remove visible" || action === "other draft") {
        expect(stored.draftsByThreadKey[draftId]?.attachments).toMatchObject([{ id: "incoming" }]);
        expect(stored.draftThreadsByThreadKey[draftId]).toMatchObject({
          threadId: reserved.threadId,
        });
      } else {
        expect(stored.draftThreadsByThreadKey[draftId]).toBeUndefined();
        expect(stored.draftsByThreadKey[draftId]).toBeUndefined();
      }
      if (action === "mode") {
        expect(stored.draftsByThreadKey[draftId]).toMatchObject({
          runtimeMode: "approval-required",
        });
      }
    },
  );

  it("keeps remote follow-up text when an image finishes during a recovered send", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startWithUpload(first);
    using sender = await openDraftWindow(storage);
    discard(first);
    const upload = Promise.withResolvers<void>();
    const state = sender.store.getState();
    state.clearComposerContent(draftId, { keepSavedUntil: upload.promise, sent: true });
    state.setPrompt(draftId, "Next");
    sender.flush();
    await Promise.resolve();
    first.receiveStorageEvent();
    first.store.getState().setPrompt(draftId, "Next edited in first");
    attachPhoto(sender);
    first.flush();
    const encoded = { ...photo, dataUrl: "data:image/png;base64,AQ==" };
    await state.appendPersistedAttachments(draftId, state.getComposerDraft(draftId)!.images, [
      encoded,
    ]);
    sender.flush();
    await Promise.resolve();
    upload.resolve();
    await upload.promise;
    sender.flush();
    using reopened = await openDraftWindow(storage);
    for (const { store } of [sender, reopened]) {
      expect(store.getState().getComposerDraft(draftId)).toMatchObject({
        prompt: "Next edited in first",
        persistedAttachments: [encoded],
        files: [],
      });
    }
  });

  it("keeps both pictures across a discard and another window's save between encodings", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startWithUpload(first);
    using editor = await openDraftWindow(storage);
    discard(first);
    const second = { ...photo, id: "second", name: "second.png" };
    attachPhoto(editor);
    attachPhoto(editor, second);
    const state = editor.store.getState();
    const pictures = state.getComposerDraft(draftId)!.images;
    const encoded = [
      { ...photo, dataUrl: "data:image/png;base64,AQ==" },
      { ...second, dataUrl: "data:image/png;base64,Ag==" },
    ];
    await state.appendPersistedAttachments(draftId, [pictures[0]!], [encoded[0]!]);
    editor.flush();
    await Promise.resolve();
    first.receiveStorageEvent();
    first.setPrompt("other", "Unrelated");
    first.flush();
    editor.receiveStorageEvent();
    expect(state.getComposerDraft(draftId)?.images[1]).toBe(pictures[1]);
    await state.appendPersistedAttachments(draftId, [pictures[1]!], [encoded[1]!]);
    editor.flush();
    using reopened = await openDraftWindow(storage);
    for (const { store } of [editor, reopened]) {
      expect(store.getState().getComposerDraft(draftId)).toMatchObject({
        prompt: "Original",
        files: [],
        persistedAttachments: encoded,
      });
      expect(store.getState().getDraftIdByRef(reserved)).toBe(draftId);
    }
  });

  it.each([false, true])(
    "keeps a pending picture when cleanup leaves no other content (access change: %s)",
    async (access) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startWithUpload(first);
      const state = first.store.getState();
      if (access) changeAccess(first);
      state.setPrompt(draftId, state.getComposerDraft(draftId)!.prompt.slice("Original ".length));
      first.flush();
      using editor = await openDraftWindow(storage);
      discard(first);
      attachPhoto(editor);
      editor.flush();
      await Promise.resolve();
      editor.receiveStorageEvent();
      const live = editor.store.getState();
      expect(live.getDraftIdByRef(reserved)).toBe(draftId);
      expect(live.getComposerDraft(draftId)).toMatchObject({
        prompt: "",
        files: [],
        images: [{ id: photo.id }],
      });
    },
  );

  it.each(["edited", "edited while encoding", "new while encoding"])(
    "keeps the %s image and its reference after discard",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startWithUpload(first);
      const replacing = action !== "new while encoding";
      if (replacing) {
        attachPhoto(first);
        const state = first.store.getState();
        state.setPrompt(draftId, state.getComposerDraft(draftId)!.prompt + reference);
        await state.syncPersistedAttachments(draftId, [
          { ...photo, dataUrl: "data:image/png;base64,AA==" },
        ]);
        first.flush();
      }
      using editor = await openDraftWindow(storage);
      discard(first);
      const state = editor.store.getState();
      if (replacing) {
        expect(
          state.replaceImageFile(
            draftId,
            photo.id,
            new File(["y"], photo.name, { type: photo.mimeType }),
          ),
        ).toBe(true);
      } else {
        attachPhoto(editor);
      }
      const picture = state.getComposerDraft(draftId)!.images[0]!;
      if (action !== "edited") {
        editor.flush();
        await Promise.resolve();
        editor.receiveStorageEvent();
        expect(state.getComposerDraft(draftId)?.images[0]).toBe(picture);
        expect(state.getComposerDraft(draftId)?.files).toEqual([]);
        if (!replacing) state.setPrompt(draftId, "Original " + reference);
      }
      const encoded = { ...photo, dataUrl: "data:image/png;base64,AQ==" };
      await state.appendPersistedAttachments(draftId, [picture], [encoded]);
      editor.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [editor, reopened]) {
        expect(store.getState().getDraftIdByRef(reserved)).toBe(draftId);
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          prompt: "Original " + reference,
          persistedAttachments: [encoded],
          files: [],
        });
      }
    },
  );

  it.each(["before promotion", "after promotion", "both", "not yet"])(
    "keeps a saved picture through promotion (draft event: %s)",
    async (delivery) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      attachPhoto(first);
      const original = { ...photo, dataUrl: "data:image/png;base64,AA==" };
      await first.store.getState().syncPersistedAttachments(draftId, [original]);
      first.flush();

      using editor = await openDraftWindow(storage);
      for (const app of [first, editor]) {
        app.store
          .getState()
          .replaceImageFile(
            draftId,
            photo.id,
            new File(["y"], photo.name, { type: photo.mimeType }),
          );
      }
      first.flush();
      const saved = { ...photo, dataUrl: "data:image/png;base64,AQ==" };
      await editor.store.getState().syncPersistedAttachments(draftId, [saved]);
      editor.flush();

      const key = readStored(storage).state.draftsByThreadKey[draftId]!.attachments![0]!.dataUrl;
      expect(storage.getItem(key)).toBe(saved.dataUrl);
      storage.removeItem(key);
      if (delivery === "before promotion" || delivery === "both") first.receiveStorageEvent();
      first.finalizePromotion(reserved);
      if (delivery === "after promotion" || delivery === "both") first.receiveStorageEvent();
      if (delivery !== "not yet") {
        storage.setItem(key, saved.dataUrl);
        first.receiveStorageEvent(key);
      }
      first.flush();

      using reopened = await openDraftWindow(storage);
      expect(reopened.store.getState().getDraftSession(draftId)).toBeNull();
      expect(reopened.store.getState().getComposerDraft(reserved)?.persistedAttachments).toEqual([
        delivery === "not yet" ? original : saved,
      ]);
    },
  );

  it("keeps a restored draft's picture separate from the promoted thread's fallback", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startDraft(first);
    attachPhoto(first);
    const state = first.store.getState();
    await state.syncPersistedAttachments(draftId, [
      { ...photo, dataUrl: "data:image/png;base64,AA==" },
    ]);
    first.flush();
    using editor = await openDraftWindow(storage);
    first.finalizePromotion(reserved);
    first.flush();
    const file = (value: string) => new File([value], photo.name, { type: photo.mimeType });
    const inThread = { ...photo, dataUrl: "data:image/png;base64,Yw==" };
    const inDraft = { ...photo, dataUrl: "data:image/png;base64,Yg==" };
    state.replaceImageFile(reserved, photo.id, file("c"));
    await state.syncPersistedAttachments(reserved, [inThread]);
    first.flush();
    editor.store.getState().replaceImageFile(draftId, photo.id, file("b"));
    await editor.store.getState().syncPersistedAttachments(draftId, [inDraft]);
    editor.flush();
    state.replaceImageFile(reserved, photo.id, file("d"));
    first.receiveStorageEvent();
    first.flush();
    using reopened = await openDraftWindow(storage);
    const after = reopened.store.getState();
    expect(after.getComposerDraft(draftId)?.persistedAttachments).toEqual([inDraft]);
    expect(after.getComposerDraft(reserved)?.persistedAttachments).toEqual([inThread]);
  });

  it("moves the edit to the reserved thread when its server promotion arrives after the save", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    startDraft(first);
    using editor = await openDraftWindow(storage);
    first.store.getState().clearComposerContent(draftId);
    first.finalizePromotion(reserved);
    first.flush();
    editor.store.getState().setPrompt(draftId, "Follow-up");
    editor.receiveStorageEvent();
    editor.flush();

    // The server shell identifies the draft by its reserved thread, independently of storage.
    using fresh = await openDraftWindow(storage);
    fresh.finalizePromotion(reserved);
    fresh.flush();
    first.receiveStorageEvent();
    editor.receiveStorageEvent();
    using reopened = await openDraftWindow(storage);
    for (const { store } of [first, editor, fresh, reopened]) {
      expect(store.getState().getDraftSession(draftId)).toBeNull();
      expect(store.getState().getComposerDraft(draftId)).toBeNull();
      expect(store.getState().getComposerDraft(reserved)?.prompt).toBe("Follow-up");
    }
  });

  it.each([
    { initial: "model", notifySender: true },
    { initial: "full-access" },
    { initial: "full-access", prompt: "Original more" },
    { initial: "full-access", prompt: "Original more", savedPick: "access" },
    {
      initial: "full-access",
      prompt: "Original more",
      savedPick: "access",
      firstToFinalize: "editor",
    },
    { initial: "full-access", prompt: "Original more", savedPick: "plan" },
    { initial: "plan", prompt: "Original more" },
    { initial: "approval-required", prompt: "Original more", editorEvent: "early" },
    { initial: "approval-required", prompt: "Original more", editorEvent: "delayed" },
    { initial: "full-access", prompt: "Original more", editorEvent: "early" },
    { initial: "full-access", prompt: "Original more", editorEvent: "delayed", senderPlan: true },
    { initial: "full-access", firstToFinalize: "editor" },
    { initial: "none" },
    { initial: "none", firstToFinalize: "editor" },
  ])(
    "keeps a promotion in progress and both windows' settings (%j)",
    async ({
      initial,
      firstToFinalize = "sender",
      notifySender,
      prompt = "",
      editorEvent,
      senderPlan,
      savedPick,
    }) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      startDraft(sender);
      const state = sender.store.getState();
      if (initial === "model") {
        state.setModelSelection(
          draftId,
          createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4"),
        );
      }
      const initialAccess =
        initial === "full-access" || initial === "approval-required" ? initial : undefined;
      if (initialAccess) changeAccess(sender, initialAccess);
      if (initial === "plan") state.setInteractionMode(draftId, "plan");
      sender.flush();
      using editor = await openDraftWindow(storage);
      state.clearComposerContent(draftId, { sent: true });
      state.markDraftThreadPromoting(draftId, reserved);
      const firstPick = initial === "approval-required" ? "full-access" : "approval-required";
      if (savedPick === "access") changeAccess(sender, firstPick);
      if (savedPick === "plan") state.setInteractionMode(draftId, "plan");
      sender.flush();
      if (initial !== "none") expect(storedPrompts(storage)[draftId]).toBe("");
      if (savedPick !== "access") changeAccess(editor, firstPick);
      if (prompt) editor.store.getState().setPrompt(draftId, prompt);
      editor.flush();
      await Promise.resolve();
      if (notifySender) sender.receiveStorageEvent();
      expect(editor.store.getState().getDraftSession(draftId)?.promotedTo).toEqual(reserved);
      expect(state.getDraftSession(draftId)?.promotedTo).toEqual(reserved);
      if (senderPlan) state.setInteractionMode(draftId, "plan");
      const lastPick = editorEvent && initialAccess ? initialAccess : firstPick;
      for (const app of firstToFinalize === "editor" ? [editor, sender] : [sender, editor]) {
        app.finalizePromotion(reserved);
        app.flush();
        await Promise.resolve();
        if (app === sender && editorEvent) {
          expect(state.getComposerDraft(reserved)?.runtimeMode).toBe(firstPick);
          if (editorEvent === "early") editor.receiveStorageEvent();
          changeAccess(editor, lastPick);
          editor.flush();
          await Promise.resolve();
          expect(editor.store.getState().getComposerDraft(reserved)).toMatchObject({
            prompt,
            runtimeMode: lastPick,
          });
        }
      }
      expect(storedPrompts(storage)).toEqual({ [threadKey("reserved")]: prompt });
      sender.receiveStorageEvent();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [sender, editor, reopened]) {
        expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
          prompt,
          runtimeMode: lastPick,
          ...(senderPlan || savedPick === "plan" ? { interactionMode: "plan" } : {}),
        });
      }
    },
  );

  it.each(["idle", "reverted", "branch", "mode", "sent"])(
    "keeps the draft removed after discard or send (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      if (action === "mode") startWithUpload(first);
      else startDraft(first);
      using second = await openDraftWindow(storage);
      if (action === "sent") {
        first.store.getState().clearComposerContent(draftId);
        first.finalizePromotion(reserved);
      } else {
        first.store.getState().clearDraftThread(draftId);
      }
      first.flush();
      if (action === "sent" || action === "mode") {
        changeAccess(second);
      } else if (action === "branch") {
        second.store.getState().setDraftThreadContext(draftId, { branch: "feature" });
      } else if (action === "reverted") {
        second.store.getState().setPrompt(draftId, "temporary");
        second.store.getState().setPrompt(draftId, "Original");
      }
      second.flush();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [second, reopened]) {
        expect(store.getState().getDraftSession(draftId)).toBeNull();
        expect(store.getState().getComposerDraft(draftId)).toBeNull();
        expect(store.getState().getComposerDraft(reserved)).toBeNull();
      }
    },
  );

  it.each([
    { editedElsewhere: false, expected: undefined, readFails: false },
    { editedElsewhere: true, expected: "feature", readFails: false },
    { editedElsewhere: true, expected: "feature", readFails: true },
  ])(
    "deletes a draft session hydration dropped unless another window edits it first (edited elsewhere: $editedElsewhere, read fails: $readFails)",
    async ({ editedElsewhere, expected, readFails }) => {
      const storage = sharedLocalStorage();
      const draftId = DraftId.make("draft-without-project");
      {
        using writer = await openDraftWindow(storage);
        writer.store
          .getState()
          .setProjectDraftThreadId(
            scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("project-1")),
            draftId,
          );
        writer.flush();
      }
      editStored(storage, (stored) => {
        stored.state.draftThreadsByThreadKey[draftId]!.projectId = null;
        stored.state.logicalProjectDraftThreadKeyByLogicalProjectKey = {};
      });
      using appWindow = await openDraftWindow(storage);
      expect(appWindow.store.getState().draftThreadsByThreadKey[draftId]).toBeUndefined();

      if (editedElsewhere) {
        editStored(storage, (stored) => {
          stored.state.draftThreadsByThreadKey[draftId]!.branch = "feature";
        });
        if (readFails) {
          vi.spyOn(storage, "getItem").mockImplementationOnce(() => {
            throw new Error("Storage temporarily unavailable");
          });
        }
        appWindow.receiveStorageEvent();
      }
      appWindow.setPrompt("thread-b", "written in this window");
      appWindow.flush();

      expect(readStored(storage).state.draftThreadsByThreadKey[draftId]?.branch).toBe(expected);
    },
  );
});
