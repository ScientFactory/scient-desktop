import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  sharedLocalStorage,
  stubGlobals,
  type SharedLocalStorage,
} from "../../../test/scientAppWindows";
import {
  ENVIRONMENT_ID,
  openDraftWindow,
  threadRef,
  threadKey,
  type StoredDrafts,
  laggingView,
  readStored,
  storedPrompts,
  savePhoto,
  expectPhoto,
} from "../../../test/scientDraftWindows";
import { COMPOSER_DRAFT_STORAGE_KEY, DraftId } from "../../composerDraftStore";
import { parseStoredState } from "./crossWindowMerge";

// The envelope version the previous build saves; its windows read only that version.
const PREVIOUS_BUILD_VERSION = 9;

/** Adds a draft the way the previous build's window does, keeping every draft already saved. */
function saveAsPreviousBuild(storage: SharedLocalStorage, thread: string, prompt: string): void {
  const raw = storage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
  const stored = parseStoredState(raw, PREVIOUS_BUILD_VERSION) as StoredDrafts["state"] | null;
  const state = stored ?? {
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  };
  state.draftsByThreadKey[threadKey(thread)] = { prompt };
  storage.setItem(
    COMPOSER_DRAFT_STORAGE_KEY,
    JSON.stringify({ version: PREVIOUS_BUILD_VERSION, state }),
  );
}

it("queues scheduled saves across windows and skips superseded writes", async () => {
  const storage = sharedLocalStorage();
  using app = await openDraftWindow(storage);
  const release = Promise.withResolvers<void>();
  const request = vi.fn(async (_name: string, commit: () => boolean) => {
    await release.promise;
    return commit();
  });
  using _globals = stubGlobals({ navigator: { locks: { request } } });
  vi.useFakeTimers();
  try {
    app.setPrompt("shared", "first");
    await vi.advanceTimersByTimeAsync(300);
    expect(request).toHaveBeenCalledOnce();
    expect(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toBeNull();
    app.setPrompt("shared", "second");
    release.resolve();
    await Promise.resolve();
    expect(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect(storedPrompts(storage)).toEqual({ [threadKey("shared")]: "second" });
  } finally {
    vi.useRealTimers();
  }
});

describe("composer drafts across app builds", () => {
  it("keeps drafts the previous build saves around this build's staggered writes", async () => {
    const storage = sharedLocalStorage();
    saveAsPreviousBuild(storage, "previous-a", "saved by the previous build");
    using appWindow = await openDraftWindow(storage);

    saveAsPreviousBuild(storage, "previous-b", "saved while the current build was open");
    appWindow.setPrompt("current-a", "written by this build");
    appWindow.flush();
    saveAsPreviousBuild(storage, "previous-c", "saved after the current build flushed");

    expect(storedPrompts(storage)).toEqual({
      [threadKey("previous-a")]: "saved by the previous build",
      [threadKey("previous-b")]: "saved while the current build was open",
      [threadKey("current-a")]: "written by this build",
      [threadKey("previous-c")]: "saved after the current build flushed",
    });
  });
});

describe("composer drafts across app windows", () => {
  it("does not delete saved drafts when the hydration read fails", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    first.setPrompt("saved", "another window's draft");
    first.flush();

    const read = storage.getItem;
    let failed = false;
    vi.spyOn(storage, "getItem").mockImplementation((key) => {
      if (key === COMPOSER_DRAFT_STORAGE_KEY && !failed) {
        failed = true;
        throw new Error("Storage temporarily unavailable");
      }
      return read(key);
    });
    using second = await openDraftWindow(storage);
    expect(second.prompt("saved")).toBeUndefined();
    second.setPrompt("local", "new draft");
    second.flush();

    expect(storedPrompts(storage)).toEqual({
      [threadKey("saved")]: "another window's draft",
      [threadKey("local")]: "new draft",
    });
    second.receiveStorageEvent();
    expect(second.prompt("saved")).toBe("another window's draft");
  });

  it("keeps drafts another window wrote, including when this window deletes its own", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    using second = await openDraftWindow(storage);

    first.setPrompt("thread-a", "written in the first window");
    first.flush();
    second.setPrompt("thread-b", "written in the second window");
    second.flush();
    expect(storedPrompts(storage)).toEqual({
      [threadKey("thread-a")]: "written in the first window",
      [threadKey("thread-b")]: "written in the second window",
    });

    first.setPrompt("thread-a", "");
    first.flush();
    expect(storedPrompts(storage)).toEqual({
      [threadKey("thread-b")]: "written in the second window",
    });
  });

  it("applies another window's drafts except one this window has not yet saved", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    using second = await openDraftWindow(storage);

    second.setPrompt("shared", "unsaved in the second window");
    first.setPrompt("other", "from the first window");
    first.setPrompt("shared", "from the first window");
    first.flush();
    second.receiveStorageEvent();
    expect(second.prompt("other")).toBe("from the first window");
    expect(second.prompt("shared")).toBe("unsaved in the second window");

    second.flush();
    first.receiveStorageEvent();
    expect(first.prompt("shared")).toBe("from the first window\nunsaved in the second window");
    expect(storedPrompts(storage)).toEqual({
      [threadKey("other")]: "from the first window",
      [threadKey("shared")]: "from the first window\nunsaved in the second window",
    });
  });

  it.each(["B", ""])("picks up a skipped remote edit to %j after a local undo", async (prompt) => {
    const storage = sharedLocalStorage();
    using sender = await openDraftWindow(storage);
    sender.setPrompt("shared", "A");
    sender.flush();
    using receiver = await openDraftWindow(storage);
    receiver.setPrompt("shared", "temporary");
    sender.setPrompt("shared", prompt);
    sender.flush();
    receiver.receiveStorageEvent();
    expect(receiver.prompt("shared")).toBe("temporary");

    receiver.setPrompt("shared", "A");
    receiver.flush();
    await Promise.resolve();
    expect(receiver.prompt("shared")).toBe(prompt || undefined);
    receiver.setPrompt("shared", (receiver.prompt("shared") ?? "") + "!");
    receiver.flush();
    expect(storedPrompts(storage)[threadKey("shared")]).toBe(prompt + "!");
  });

  it("rechecks only the undone draft and respects edits made before the refresh", async () => {
    const storage = sharedLocalStorage();
    using sender = await openDraftWindow(storage);
    using receiver = await openDraftWindow(storage);
    for (const thread of ["undone", "editing"]) {
      receiver.setPrompt(thread, "temporary");
      receiver.setPrompt(thread, "");
      sender.setPrompt(thread, "B");
    }
    sender.flush();
    receiver.flush();
    receiver.setPrompt("editing", "new edit");
    sender.setPrompt("undone", "C");
    sender.setPrompt("unrelated", "wait for the event");
    sender.flush();
    await Promise.resolve();

    expect(receiver.prompt("undone")).toBe("C");
    expect(receiver.prompt("editing")).toBe("new edit");
    expect(receiver.prompt("unrelated")).toBeUndefined();
    receiver.receiveStorageEvent();
    expect(receiver.prompt("unrelated")).toBe("wait for the event");
  });

  it("keeps a remote branch change when saving a prompt in the same session", async () => {
    const storage = sharedLocalStorage();
    const id = DraftId.make("shared-draft");
    using sender = await openDraftWindow(storage);
    sender.store
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("project")), id, {
        branch: "main",
      });
    sender.flush();
    using receiver = await openDraftWindow(storage);
    receiver.store.getState().setPrompt(id, "local edit");
    sender.store.getState().setDraftThreadContext(id, { branch: "feature" });
    sender.flush();
    receiver.receiveStorageEvent();
    receiver.flush();
    await Promise.resolve();

    expect(receiver.store.getState().draftThreadsByThreadKey[id]?.branch).toBe("feature");
    receiver.store.getState().setPrompt(id, "next edit");
    receiver.flush();
    expect(readStored(storage).state.draftThreadsByThreadKey[id]?.branch).toBe("feature");
    expect(storedPrompts(storage)[id]).toBe("next edit");
  });

  it("does not write an undone edit while the sender's save is still in transit", async () => {
    const storage = sharedLocalStorage();
    using sender = await openDraftWindow(storage);
    sender.setPrompt("shared", "A");
    sender.flush();
    const view = laggingView(storage);
    using receiver = await openDraftWindow(view);
    const writes = vi.spyOn(view, "setItem");
    receiver.setPrompt("shared", "temporary");
    view.pause();
    sender.setPrompt("shared", "B");
    sender.flush();
    receiver.setPrompt("shared", "A");
    receiver.flush();

    expect(storedPrompts(storage)[threadKey("shared")]).toBe("B");
    expect(writes).not.toHaveBeenCalled();
  });

  it.each(["cleared", "sending"])(
    "shows the newer save once a %s composer is available after an unrelated undo",
    async (status) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      sender.setPrompt("shared", "A");
      if (status === "sending") sender.setPrompt("sent", "uploading");
      sender.flush();
      using receiver = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      receiver.setPrompt("shared", "temporary");
      receiver.setPrompt("sent", "uploading");
      receiver.store
        .getState()
        .clearComposerContent(
          threadRef("sent"),
          status === "sending" ? { keepSavedUntil: upload.promise } : undefined,
        );
      sender.setPrompt("shared", "B");
      sender.setPrompt("sent", "other window");
      sender.flush();
      receiver.receiveStorageEvent();
      receiver.setPrompt("shared", "A");
      receiver.flush();
      await Promise.resolve();

      expect(receiver.prompt("sent")).toBe(status === "sending" ? undefined : "other window");
      expect(storedPrompts(storage)[threadKey("sent")]).toBe("other window");
      expect(receiver.prompt("shared")).toBe("B");
      if (status === "sending") {
        receiver.receiveStorageEvent();
        expect(receiver.prompt("sent")).toBeUndefined();
      }
      upload.resolve();
      await upload.promise;
      receiver.flush();
      await Promise.resolve();
      sender.receiveStorageEvent();
      expect(storedPrompts(storage)[threadKey("sent")]).toBe("other window");
      expect(sender.prompt("sent")).toBe("other window");
      expect(receiver.prompt("sent")).toBe("other window");
      receiver.setPrompt("sent", receiver.prompt("sent") + " edited");
      receiver.flush();
      expect(storedPrompts(storage)[threadKey("sent")]).toBe("other window edited");
    },
  );

  it("does not save drafts it only took from another window, which could undo that window's newer save", async () => {
    const storage = sharedLocalStorage();
    const secondView = laggingView(storage);
    using first = await openDraftWindow(storage);
    using second = await openDraftWindow(secondView);

    first.setPrompt("shared", "first draft");
    first.flush();
    second.receiveStorageEvent();
    expect(second.prompt("shared")).toBe("first draft");
    secondView.pause();
    first.setPrompt("shared", "first draft, revised");
    first.flush();
    second.flush();

    expect(storedPrompts(storage)).toEqual({ [threadKey("shared")]: "first draft, revised" });
  });

  it.each([
    { event: "before", model: false },
    { event: "after", model: false },
    { event: "after", model: true },
    { event: "before", model: true },
    { event: "before", model: false, earlyRelease: true },
  ])(
    "keeps another window's message during an upload %j",
    async ({ event, model, earlyRelease }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      first.setPrompt("shared", "uploading");
      if (model) {
        first.store
          .getState()
          .setModelSelection(ref, createModelSelection(ProviderInstanceId.make("codex"), "gpt-5"));
      }
      first.flush();
      using second = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      first.store.getState().clearComposerContent(ref, { keepSavedUntil: upload.promise });
      if (event === "after") first.flush();
      const { saved } = await savePhoto(second, "typed in B");
      first.receiveStorageEvent();
      if (!earlyRelease) {
        first.flush();
        await Promise.resolve();
        if (event === "before") expect(first.prompt("shared")).toBe(model ? "" : undefined);
        expectPhoto(storage, event === "after" ? [first, second] : [second], "typed in B", saved);
      }

      upload.resolve();
      await upload.promise;
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      expectPhoto(storage, [first, second], "typed in B", saved);
      first.setPrompt("shared", first.prompt("shared") + "!");
      first.flush();
      second.receiveStorageEvent();
      expectPhoto(storage, [first, second], "typed in B!", saved);
    },
  );

  it.each([
    { fallback: "unsaved", save: "before" },
    { fallback: "unsaved", save: "after" },
    { fallback: "saved", save: "before" },
    { fallback: "saved", save: "after" },
    { fallback: "saved", save: "after", event: true },
    { fallback: "pending", save: "before" },
  ])(
    "yields to a newer save $save release with a $fallback fallback (event: $event)",
    async ({ fallback, save, event }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      using second = await openDraftWindow(storage);
      const ref = threadRef("shared");
      first.setPrompt("shared", "sending before debounce");
      const sent = Promise.withResolvers<void>();
      first.store
        .getState()
        .clearComposerContent(ref, { sent: true, keepSavedUntil: sent.promise });
      if (fallback === "saved") first.flush();
      second.setPrompt("shared", "newer message");
      if (save === "before") second.flush();
      if (fallback === "pending") first.flush();
      sent.resolve();
      await sent.promise;
      if (save === "after") second.flush();
      if (event) first.receiveStorageEvent();
      const writes = vi.spyOn(storage, "setItem");
      first.flush();
      await Promise.resolve();

      expect(writes).not.toHaveBeenCalled();
      expect(storedPrompts(storage)[threadKey("shared")]).toBe("newer message");
      expect(first.prompt("shared")).toBe("newer message");
      first.setPrompt("shared", first.prompt("shared") + "!");
      first.flush();
      expect(storedPrompts(storage)[threadKey("shared")]).toBe("newer message!");
    },
  );

  it.each([
    { action: "clear", edit: true },
    { action: "send", edit: false },
    { action: "upload", edit: true },
    { action: "typing during upload", edit: true },
    { action: "erase reply", edit: true },
    { action: "send reply", edit: true },
    { action: "stale file", edit: true },
    { action: "failed send", edit: true },
    { action: "second edit", edit: true },
    { action: "late permission", edit: true },
  ])(
    "keeps only the newer reply and settings on a delayed $action (edit: $edit)",
    async ({ action, edit }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref } = await savePhoto(first, "Original");
      if (action !== "send") {
        const file = new File(["text"], "notes.txt", { type: "text/plain" });
        first.store.getState().addFiles(ref, [
          {
            type: "file",
            id: "notes",
            name: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
            file,
          },
        ]);
        first.flush();
      }
      using second = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      if (action === "stale file") {
        first.store.getState().setFileUpload(ref, "notes", ENVIRONMENT_ID, "uploaded");
        first.flush();
      }
      const typing = action === "typing during upload";
      const uploading = action !== "clear" && action !== "send";
      first.store.getState().clearComposerContent(ref, {
        sent: action !== "clear",
        ...(uploading && { keepSavedUntil: upload.promise }),
      });
      if (uploading) first.flush();
      if (edit) second.setPrompt("shared", "Original late");
      if (!typing && action !== "late permission")
        second.store.getState().setRuntimeMode(ref, "approval-required");
      second.flush();
      if (action === "failed send") expect(first.canRestore(ref)).toBe(false);
      let expected = edit ? "Original late" : "";
      if (action === "second edit" || action === "late permission") {
        first.receiveStorageEvent();
        if (action === "second edit") {
          expected = "Original later";
          second.setPrompt("shared", expected);
        } else second.store.getState().setRuntimeMode(ref, "approval-required");
        second.flush();
        if (action === "second edit") first.receiveStorageEvent();
        first.flush();
      }
      if (action === "erase reply" || action === "send reply") {
        first.receiveStorageEvent();
        expect(first.prompt("shared")).toBe(expected);
        expected = "";
        if (action === "erase reply") first.setPrompt("shared", "");
        else {
          const sent = Promise.withResolvers<void>();
          first.store
            .getState()
            .clearComposerContent(ref, { sent: true, keepSavedUntil: sent.promise });
          first.flush();
          sent.resolve();
          await sent.promise;
        }
      }
      if (typing) {
        first.receiveStorageEvent();
        const reply = first.store.getState().getComposerDraft(ref);
        expect(reply).toMatchObject({ prompt: "Original late", images: [] });
        expected += " addition";
        first.setPrompt("shared", reply!.prompt + " addition");
        second.store.getState().setRuntimeMode(ref, "approval-required");
        second.flush();
        first.flush();
      }
      upload.resolve();
      await upload.promise;
      first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
          prompt: expected,
          images: [],
          files: [],
          runtimeMode: "approval-required",
        });
      }
    },
  );

  it.each(["send", "erase and type", "undo and erase", "undo after another reply"])(
    "distinguishes a second send from editing the reply during cleanup (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      const { ref, saved, other, changed } = await savePhoto(sender, "Original");
      using editor = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      const state = sender.store.getState();
      state.clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
      sender.flush();
      editor.setPrompt("shared", "Original late");
      editor.flush();
      sender.receiveStorageEvent();
      expect(sender.prompt("shared")).toBe("Original late");
      if (action === "undo after another reply") {
        sender.setPrompt("shared", "");
        editor.setPrompt("shared", "Original late 2");
        editor.flush();
        upload.resolve();
        await upload.promise;
        await Promise.resolve();
        sender.receiveStorageEvent();
        expect(sender.prompt("shared")).toBe("Original late 2");
      }
      if (action.startsWith("undo")) {
        editor.setPrompt("shared", "Original");
        editor.flush();
        sender.setPrompt("shared", "");
        sender.receiveStorageEvent();
      } else {
        if (action === "send") state.clearComposerContent(ref, { sent: true });
        else sender.setPrompt("shared", "");
        const remote = editor.store.getState();
        remote.addImage(ref, {
          ...other,
          type: "image",
          file: new File(["x"], other.name, { type: other.mimeType }),
          previewUrl: "blob:other",
        });
        await remote.syncPersistedAttachments(ref, [saved, { ...other, dataUrl: changed.dataUrl }]);
        editor.flush();
        sender.setPrompt("shared", "Next");
      }
      if (action !== "undo after another reply") upload.resolve();
      await upload.promise;
      sender.flush();
      await Promise.resolve();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [sender, editor, reopened]) {
        const draft = app.store.getState().getComposerDraft(ref);
        if (action.startsWith("undo")) expect(draft).toBeNull();
        else
          expect(draft).toMatchObject({
            prompt: "Next",
            images: [{ id: other.id }],
            persistedAttachments: [{ id: other.id, dataUrl: changed.dataUrl }],
          });
      }
    },
  );

  it.each([false, true])(
    "keeps an incoming reply picture during sent picture cleanup (typing: %s)",
    async (typing) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref, saved, changed, other } = await savePhoto(first, "Original");
      using second = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      first.store
        .getState()
        .clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
      first.flush();
      second.setPrompt("shared", "New reply");
      const state = second.store.getState();
      state.addImage(ref, {
        ...other,
        type: "image",
        file: new File(["x"], other.name, { type: other.mimeType }),
        previewUrl: "blob:other",
      });
      const fresh = { ...other, dataUrl: changed.dataUrl };
      await state.syncPersistedAttachments(ref, [saved, fresh]);
      second.flush();
      const key =
        readStored(storage).state.draftsByThreadKey[threadKey("shared")]!.attachments![1]!.dataUrl;
      const read = storage.getItem;
      const hide = vi
        .spyOn(storage, "getItem")
        .mockImplementation((k) => (k === key ? null : read(k)));
      first.receiveStorageEvent();
      const expected = typing ? "New reply edited" : "New reply";
      if (typing) first.setPrompt("shared", expected);
      else first.flush();
      hide.mockRestore();
      first.receiveStorageEvent(key);
      upload.resolve();
      await upload.promise;
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      expectPhoto(storage, [first, second, reopened], expected, fresh);
    },
  );

  it.each([false, true])("removes only the sent content on release (model: %s)", async (model) => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const ref = threadRef("shared");
    first.setPrompt("shared", "uploading");
    if (model)
      first.store
        .getState()
        .setModelSelection(ref, createModelSelection(ProviderInstanceId.make("codex"), "gpt-5"));
    const sent = Promise.withResolvers<void>();
    first.store.getState().clearComposerContent(ref, { sent: true, keepSavedUntil: sent.promise });
    first.flush();
    expect(storedPrompts(storage)[threadKey("shared")]).toBe("uploading");
    sent.resolve();
    await sent.promise;
    first.flush();
    await Promise.resolve();
    using reopened = await openDraftWindow(storage);
    expect(reopened.prompt("shared")).toBe(model ? "" : undefined);
    expect(first.prompt("shared")).toBe(reopened.prompt("shared"));
  });

  it.each([
    { reply: "", failed: true },
    { reply: "Next", failed: true },
    { reply: "", failed: false },
    { reply: "Next", failed: true, beforeSave: "send" },
    { reply: "Next", failed: false, beforeSave: "send" },
    { reply: "Next", failed: true, beforeSave: "replace photo" },
    { reply: "Next", failed: false, beforeSave: "attach while typing" },
  ])(
    "keeps the sender's access choice across a remote edit during upload %j",
    async ({ reply, failed, beforeSave }) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      const { ref, image, saved, changed, other, addOther } = await savePhoto(sender, "Original");
      const state = sender.store.getState();
      const snapshot = state.getComposerDraft(ref)!;
      using editor = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      state.clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
      sender.flush();
      if (!reply) editor.store.getState().removeImage(ref, image.id);
      editor.setPrompt("shared", reply);
      editor.flush();

      if (!failed && !beforeSave) sender.receiveStorageEvent();
      state.setRuntimeMode(ref, "approval-required");
      const restore = failed && !reply;
      if (failed) {
        // Recovery reads storage before the sender hears about the edit.
        expect(sender.canRestore(ref)).toBe(restore);
        if (restore) {
          state.setPrompt(ref, snapshot.prompt);
          state.addImages(ref, snapshot.images);
        }
      } else if (!beforeSave) {
        sender.flush();
        expect(storedPrompts(storage)[threadKey("shared")]).toBe("");
      }
      upload.resolve();
      await upload.promise;
      if (restore) await state.syncPersistedAttachments(ref, [saved]);
      if (failed || beforeSave) sender.receiveStorageEvent();
      if (beforeSave) {
        expect(state.getComposerDraft(ref)).toMatchObject({
          prompt: reply,
          images: [],
          runtimeMode: "approval-required",
        });
      }
      let prompt = restore ? snapshot.prompt : reply;
      const photos = restore ? [saved] : [];
      if (beforeSave === "replace photo") {
        await editor.store.getState().syncPersistedAttachments(ref, [changed]);
        editor.flush();
        photos.push(changed);
      } else if (beforeSave === "attach while typing") {
        prompt += " with edits";
        editor.setPrompt("shared", prompt);
        editor.flush();
        addOther();
        photos.push({ ...other, dataUrl: changed.dataUrl });
        await state.syncPersistedAttachments(ref, photos);
      } else if (beforeSave === "send") {
        prompt = "";
        // Send the adopted reply before the pending permissions save.
        const next = Promise.withResolvers<void>();
        state.clearComposerContent(ref, { sent: true, keepSavedUntil: next.promise });
        sender.flush();
        await Promise.resolve();
        next.resolve();
        await next.promise;
      }
      sender.flush();
      await Promise.resolve();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [sender, editor, reopened]) {
        expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
          prompt,
          persistedAttachments: photos,
          runtimeMode: "approval-required",
        });
      }
    },
  );

  it.each(["during upload", "after release", "after flush"])(
    "keeps only the new settings when the storage event arrives %s",
    async (event) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref } = await savePhoto(first, "sent");
      using second = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      first.store
        .getState()
        .clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
      first.flush();
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
      second.store.getState().setModelSelection(ref, model);
      second.store.getState().setRuntimeMode(ref, "approval-required");
      second.flush();
      if (event === "during upload") {
        first.receiveStorageEvent();
        expect(first.prompt("shared") ?? "").toBe("");
        first.flush();
        expect(storedPrompts(storage)[threadKey("shared")]).toBe("sent");
      }
      upload.resolve();
      await upload.promise;
      if (event === "after release") first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();
      if (event === "after flush") first.receiveStorageEvent();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
          prompt: "",
          images: [],
          runtimeMode: "approval-required",
          modelSelectionByProvider: { codex: model },
        });
      }
    },
  );

  it.each([false, true])(
    "saves the latest unsent edit with remote settings until upload release (saved draft: %s)",
    async (saved) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      if (saved) {
        first.setPrompt("shared", "original");
        first.flush();
      }
      using second = await openDraftWindow(storage);
      first.setPrompt("shared", "sending edited text");
      second.store.getState().setRuntimeMode(ref, "approval-required");
      second.flush();
      first.receiveStorageEvent();
      const upload = Promise.withResolvers<void>();
      first.store
        .getState()
        .clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
      first.flush();
      await Promise.resolve();
      expect(readStored(storage).state.draftsByThreadKey[threadKey("shared")]).toMatchObject({
        prompt: "sending edited text",
        runtimeMode: "approval-required",
      });
      expect(first.prompt("shared") ?? "").toBe("");
      upload.resolve();
      await upload.promise;
      first.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      expect(reopened.store.getState().getComposerDraft(ref)).toMatchObject({
        prompt: "",
        runtimeMode: "approval-required",
      });
    },
  );

  it.each([
    { change: "edit", original: "original", prompt: "edited" },
    { change: "erase", original: "original", prompt: "" },
    { change: "erase while typing", original: "original", prompt: "" },
    { change: "release", original: "original", prompt: "edited" },
    { change: "release after pick", original: "original", prompt: "edited" },
    { change: "default", original: "", prompt: "edited" },
    { change: "default", original: "", prompt: " " },
  ])(
    "keeps another window's settings on $change with prompt '$prompt'",
    async ({ change, original, prompt }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
      const newer = createModelSelection(model.instanceId, "gpt-5.1");
      const store = first.store.getState();
      const release = change === "release" || change === "release after pick";
      if (original) first.setPrompt("shared", original);
      if (release) store.setModelSelection(ref, model, { explicit: true });
      first.flush();
      using second = await openDraftWindow(storage);
      first.setPrompt("shared", prompt);
      if (release) {
        store.releaseModelSelection(
          ref,
          store.getComposerDraft(ref)!.modelSelectionByProvider[model.instanceId]!,
        );
      }
      if (change === "erase while typing") second.setPrompt("shared", "other");
      if (change === "default") store.setModelSelection(ref, model);
      if (change === "release after pick")
        second.store.getState().setModelSelection(ref, newer, { explicit: true });
      second.store.getState().setRuntimeMode(ref, "approval-required");
      second.flush();
      first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      const expected =
        change === "release after pick" ? newer : change === "default" ? model : null;
      for (const app of [first, reopened]) {
        const draft = app.store.getState().getComposerDraft(ref);
        expect(draft).toMatchObject({
          prompt: change === "erase while typing" ? "other" : prompt,
          runtimeMode: "approval-required",
          activeProvider: expected?.instanceId ?? null,
        });
        expect(draft?.modelSelectionByProvider).toEqual(expected ? { codex: expected } : {});
      }
    },
  );

  it("does not revive a sent reply when saving just an access change", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const ref = threadRef("shared");
    first.setPrompt("shared", "sent");
    first.flush();
    using second = await openDraftWindow(storage);
    first.store.getState().setRuntimeMode(ref, "approval-required");
    second.store.getState().clearComposerContent(ref, { sent: true });
    second.flush();
    first.receiveStorageEvent();
    first.flush();
    await Promise.resolve();
    using reopened = await openDraftWindow(storage);
    for (const app of [first, reopened]) {
      expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
        prompt: "",
        runtimeMode: "approval-required",
      });
    }
  });

  it.each(["local", "remote"])(
    "keeps a space entered in the %s window across model release",
    async (source) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
      first.store.getState().setModelSelection(ref, model, { explicit: true });
      first.flush();
      using second = await openDraftWindow(storage);
      const [writer, picker] = source === "local" ? [first, second] : [second, first];
      writer.setPrompt("shared", " ");
      const store = picker.store.getState();
      store.releaseModelSelection(
        ref,
        store.getComposerDraft(ref)!.modelSelectionByProvider[model.instanceId]!,
      );
      second.flush();
      first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, reopened]) {
        expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
          prompt: " ",
          activeProvider: null,
        });
      }
    },
  );

  it.each([
    { change: "access mode", initial: "" },
    { change: "inherited model default", initial: "original" },
    { change: "model release", initial: "" },
    { change: "release after a new pick", initial: "original" },
    { change: "access mode", initial: "sent" },
    { change: "model release", initial: "sent" },
  ])("keeps newer text on late $change ($initial)", async ({ change, initial }) => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const ref = threadRef("shared");
    const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
    const store = first.store.getState();
    if (initial) first.setPrompt("shared", initial);
    const release = change === "model release" || change === "release after a new pick";
    if (release) store.setModelSelection(ref, model, { explicit: true });
    first.flush();
    using second = await openDraftWindow(storage);
    second.setPrompt("shared", "newer");
    const newer = createModelSelection(model.instanceId, "gpt-5.1");
    const remote = second.store.getState();
    remote.setInteractionMode(ref, "plan");
    if (change !== "access mode") remote.setRuntimeMode(ref, "approval-required");
    if (change !== "model release") {
      remote.setModelSelection(ref, newer, { explicit: true });
    }
    if (initial === "sent") {
      const upload = Promise.withResolvers<void>();
      store.clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
      first.flush();
      second.flush();
      upload.resolve();
      await upload.promise;
    }
    if (change === "inherited model default") {
      store.setModelSelection(ref, model);
    } else if (release) {
      const pick = store.getComposerDraft(ref)!.modelSelectionByProvider[model.instanceId]!;
      store.releaseModelSelection(ref, pick);
    } else {
      store.setRuntimeMode(ref, "approval-required");
    }
    const { saved } = await savePhoto(second, "newer");
    first.receiveStorageEvent();
    first.flush();
    await Promise.resolve();
    second.receiveStorageEvent();

    using reopened = await openDraftWindow(storage);
    const windows = [first, second, reopened];
    expectPhoto(storage, windows, "newer", saved);
    for (const app of windows) {
      const draft = app.store.getState().getComposerDraft(ref);
      const expected = change === "model release" ? null : newer;
      expect(draft?.runtimeMode).toBe("approval-required");
      expect(draft?.interactionMode).toBe("plan");
      expect(draft?.activeProvider).toBe(expected?.instanceId ?? null);
      expect(draft?.modelSelectionByProvider).toEqual(expected ? { codex: expected } : {});
    }
  });

  it("catches up after a clear is undone before saving", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    first.setPrompt("shared", "initial");
    first.flush();
    using second = await openDraftWindow(storage);
    first.store.getState().clearComposerContent(threadRef("shared"));
    second.setPrompt("shared", "newer");
    second.flush();
    first.receiveStorageEvent();
    first.setPrompt("shared", "initial");
    first.flush();
    await Promise.resolve();
    expect(first.prompt("shared")).toBe("newer");
  });

  it.each([false, true])(
    "adopts a remapped draft and its session after undo (event: %s)",
    async (event) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const project = scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("project"));
      const original = DraftId.make("original");
      const newer = DraftId.make("newer");
      first.store.getState().setLogicalProjectDraftThreadId("project", project, original);
      first.flush();
      using second = await openDraftWindow(storage);
      first.store
        .getState()
        .setLogicalProjectDraftThreadId("project", project, DraftId.make("temporary"), {
          preservePreviousDraft: true,
        });
      second.store.getState().setLogicalProjectDraftThreadId("project", project, newer);
      second.store.getState().setPrompt(newer, "remote");
      second.flush();
      if (event) first.receiveStorageEvent();
      first.store.getState().setLogicalProjectDraftThreadId("project", project, original);
      first.flush();
      await Promise.resolve();
      expect(first.store.getState().getDraftSessionByLogicalProjectKey("project")?.draftId).toBe(
        newer,
      );
      expect(first.store.getState().getComposerDraft(newer)?.prompt).toBe("remote");
    },
  );

  it.each([false, true])(
    "does not bring back the uploaded draft when the other window undoes its edit (after cleanup: %s)",
    async (cleanup) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref } = await savePhoto(first, "uploading");
      using second = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      first.store.getState().clearComposerContent(ref, { keepSavedUntil: upload.promise });
      if (!cleanup) first.flush();
      second.setPrompt("shared", "temporary");
      second.flush();
      first.receiveStorageEvent();
      if (cleanup) first.flush();
      second.setPrompt("shared", "uploading");
      second.flush();
      upload.resolve();
      await upload.promise;
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      expect(readStored(storage).state.draftsByThreadKey[threadKey("shared")]).toBeUndefined();
      expect(first.store.getState().getComposerDraft(ref)).toBeNull();
      expect(second.store.getState().getComposerDraft(ref)).toBeNull();
    },
  );

  it("leaves a follow-up alone when a send with a skipped event finishes", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    first.setPrompt("shared", "uploading");
    first.flush();
    using second = await openDraftWindow(storage);
    const upload = Promise.withResolvers<void>();
    first.store
      .getState()
      .clearComposerContent(threadRef("shared"), { keepSavedUntil: upload.promise });
    const { ref } = await savePhoto(second, "typed in B");
    first.receiveStorageEvent();
    first.flush();
    first.setPrompt("shared", "follow-up");
    upload.resolve();
    await upload.promise;
    first.flush();
    second.receiveStorageEvent();
    expect(readStored(storage).state.draftsByThreadKey[threadKey("shared")]).toMatchObject({
      prompt: "follow-up",
      attachments: [],
    });
    for (const appWindow of [first, second]) {
      expect(appWindow.store.getState().getComposerDraft(ref)).toMatchObject({
        prompt: "follow-up",
        images: [],
      });
    }
  });

  it("keeps sticky model choices another window saved while this one writes drafts", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    using second = await openDraftWindow(storage);
    const instanceId = ProviderInstanceId.make("codex");

    first.store.getState().setStickyModelSelection(createModelSelection(instanceId, "gpt-5"));
    first.flush();
    second.setPrompt("thread-b", "written in the second window");
    second.flush();
    expect(readStored(storage).state.stickyActiveProvider).toBe(instanceId);

    second.receiveStorageEvent();
    expect(second.store.getState().stickyActiveProvider).toBe(instanceId);
  });

  it("writes every draft this window holds when storage was cleared", async () => {
    const storage = sharedLocalStorage();
    using appWindow = await openDraftWindow(storage);

    appWindow.setPrompt("thread-a", "saved before the clear");
    appWindow.flush();
    storage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
    appWindow.setPrompt("thread-b", "written after the clear");
    appWindow.flush();

    expect(storedPrompts(storage)).toEqual({
      [threadKey("thread-a")]: "saved before the clear",
      [threadKey("thread-b")]: "written after the clear",
    });
  });

  it.each([
    [
      "Check the results",
      "Please check the results",
      "Check the results today",
      "Please check the results today",
    ],
    ["Original", "New reply", "", "New reply"],
    ["Original", "", "New reply", "New reply"],
    ["Original", "One", "Two", "One\nTwo"],
    ["Original", "Same", "Same", "Same"],
    ["בדוק תוצאות", "בדוק תוצאות היום", "נא לבדוק תוצאות", "נא לבדוק תוצאות היום"],
  ])("merges unsaved edits to %j (%j then %j)", async (original, first, second, expected) => {
    const storage = sharedLocalStorage();
    using a = await openDraftWindow(storage);
    a.setPrompt("shared", original);
    a.flush();
    using b = await openDraftWindow(storage);
    a.setPrompt("shared", first);
    b.setPrompt("shared", second);
    a.flush();
    b.receiveStorageEvent();
    b.flush();
    await Promise.resolve();
    a.receiveStorageEvent();
    using reopened = await openDraftWindow(storage);
    for (const app of [a, b, reopened]) expect(app.prompt("shared")).toBe(expected);
  });
});
