import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  openAppWindow,
  sharedLocalStorage,
  stubGlobals,
  type SharedLocalStorage,
} from "../../../test/scientAppWindows";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  DraftId,
  type ComposerFileAttachment,
} from "../../composerDraftStore";
import { serializeComposerImages } from "../../components/chat/composerImagePersistence";
import { parseStoredState } from "./crossWindowMerge";

// Reuse immutable schemas to keep store reloads fast. The shared window helper
// also runs in Chromium, where mocking an already loaded module fails.
const schemas = vi.hoisted(() => ({
  orchestration: undefined as
    | Promise<typeof import("@t3tools/contracts/orchestrationV2")>
    | undefined,
  settings: undefined as Promise<typeof import("@t3tools/contracts/settings")> | undefined,
}));
vi.mock(import("@t3tools/contracts/orchestrationV2"), (load) => (schemas.orchestration ??= load()));
vi.mock(import("@t3tools/contracts/settings"), (load) => (schemas.settings ??= load()));

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");

async function openDraftWindow(storage: SharedLocalStorage) {
  const appWindow = await openAppWindow(storage, () => import("../../composerDraftStore"));
  const store = appWindow.module.useComposerDraftStore;
  return {
    store,
    setPrompt: (thread: string, prompt: string) =>
      store.getState().setPrompt(threadRef(thread), prompt),
    prompt: (thread: string) => store.getState().draftsByThreadKey[threadKey(thread)]?.prompt,
    flush: appWindow.module.flushComposerDraftPersistence,
    finalizePromotion: appWindow.module.finalizePromotedDraftThreadByRef,
    subscribePromotion: appWindow.module.subscribeDraftThreadPromotion,
    canRestore: appWindow.module.canRestoreFailedComposerDraft,
    receiveStorageEvent: (key = COMPOSER_DRAFT_STORAGE_KEY) => appWindow.receiveStorageEvent(key),
    [Symbol.dispose]: appWindow[Symbol.dispose],
  };
}

function threadRef(thread: string) {
  return scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(thread));
}

function threadKey(thread: string): string {
  return scopedThreadKey(threadRef(thread));
}

interface StoredDrafts {
  state: {
    draftsByThreadKey: Record<string, { prompt: string; attachments?: { dataUrl: string }[] }>;
    draftThreadsByThreadKey: Record<string, { projectId: string | null; branch: string | null }>;
    logicalProjectDraftThreadKeyByLogicalProjectKey: Record<string, string>;
    stickyActiveProvider?: string | null;
  };
  version: number;
}

/** A window's view of `storage`; while paused, other windows' saves have not reached it yet. */
function laggingView(storage: SharedLocalStorage) {
  let seen: string | null | undefined;
  return {
    getItem: (key: string) =>
      seen !== undefined && key === COMPOSER_DRAFT_STORAGE_KEY ? seen : storage.getItem(key),
    setItem: (key: string, value: string) => {
      storage.setItem(key, value);
      if (seen !== undefined && key === COMPOSER_DRAFT_STORAGE_KEY) seen = value;
    },
    removeItem: (key: string) => storage.removeItem(key),
    pause: () => {
      seen = storage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
    },
  };
}

function readStored(storage: SharedLocalStorage): StoredDrafts {
  return JSON.parse(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY) ?? "null") as StoredDrafts;
}

function editStored(storage: SharedLocalStorage, edit: (stored: StoredDrafts) => void): void {
  const stored = readStored(storage);
  edit(stored);
  storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, JSON.stringify(stored));
}

function storedPrompts(storage: SharedLocalStorage): Record<string, string> {
  return Object.fromEntries(
    Object.entries(readStored(storage)?.state.draftsByThreadKey ?? {}).map(([key, draft]) => [
      key,
      draft.prompt,
    ]),
  );
}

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
    expect(first.prompt("shared")).toBe("unsaved in the second window");
    expect(storedPrompts(storage)).toEqual({
      [threadKey("other")]: "from the first window",
      [threadKey("shared")]: "unsaved in the second window",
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

  async function savePhoto(first: Awaited<ReturnType<typeof openDraftWindow>>, prompt = "initial") {
    const ref = threadRef("shared");
    const image = { id: "photo", name: "photo.png", mimeType: "image/png", sizeBytes: 1 };
    const saved = { ...image, dataUrl: "data:image/png;base64,AA==" };
    const changed = { ...image, dataUrl: "data:image/png;base64,AQ==" };
    if (prompt) first.setPrompt("shared", prompt);
    first.store.getState().addImages(ref, [
      {
        ...image,
        type: "image",
        file: new File([Uint8Array.of(0)], image.name, { type: image.mimeType }),
        previewUrl: "blob:photo",
      },
    ]);
    await first.store.getState().syncPersistedAttachments(ref, [saved]);
    first.flush();
    const other = { ...image, id: "other", name: "other.png" };
    const addOther = () =>
      first.store.getState().addImage(ref, {
        ...other,
        type: "image",
        previewUrl: "blob:other",
        file: new File(["x"], other.name, { type: other.mimeType }),
      });
    return { ref, image, saved, changed, other, addOther };
  }

  function expectPhoto(
    storage: SharedLocalStorage,
    windows: Awaited<ReturnType<typeof openDraftWindow>>[],
    prompt: string,
    photo: Awaited<ReturnType<typeof savePhoto>>["saved"],
  ) {
    const stored = readStored(storage).state.draftsByThreadKey[threadKey("shared")];
    expect(stored?.prompt).toBe(prompt);
    expect(stored?.attachments).toHaveLength(1);
    expect(storage.getItem(stored!.attachments![0]!.dataUrl)).toBe(photo.dataUrl);
    for (const appWindow of windows) {
      const draft = appWindow.store.getState().getComposerDraft(threadRef("shared"));
      expect(draft?.prompt).toBe(prompt);
      expect(draft?.images.map(({ id }) => id)).toEqual([photo.id]);
      expect(draft?.persistedAttachments).toEqual([photo]);
    }
  }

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

  it.each(["send", "flush before send", "undo and erase"])(
    "keeps a second clear separate from the reply waiting for cleanup (%s)",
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
      if (action === "undo and erase") {
        editor.setPrompt("shared", "Original");
        editor.flush();
        sender.receiveStorageEvent();
        sender.setPrompt("shared", "");
      } else {
        if (action === "flush before send") sender.flush();
        state.clearComposerContent(ref, { sent: true });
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
      upload.resolve();
      await upload.promise;
      sender.flush();
      await Promise.resolve();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [sender, editor, reopened]) {
        const draft = app.store.getState().getComposerDraft(ref);
        if (action === "undo and erase") expect(draft).toBeNull();
        else expect(draft).toMatchObject({ prompt: "Next", images: [], persistedAttachments: [] });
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
          prompt,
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

  it.each([
    { mode: true, encode: false },
    { mode: true, encode: true },
    { mode: false, encode: true },
  ])("keeps a local picture while another picture is arriving %j", async ({ mode, encode }) => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    using second = await openDraftWindow(storage);
    const ref = threadRef("shared");
    const state = first.store.getState();
    const file = new File(["x"], photo.name, { type: photo.mimeType });
    state.addImage(ref, { ...photo, type: "image", file, previewUrl: "blob:local" });
    if (mode) state.setRuntimeMode(ref, "approval-required");
    const { saved } = await savePhoto(second, "");
    const key =
      readStored(storage).state.draftsByThreadKey[threadKey("shared")]!.attachments![0]!.dataUrl;
    storage.removeItem(key);
    first.receiveStorageEvent();
    first.flush();
    await Promise.resolve();
    expect(state.getComposerDraft(ref)?.images[0]?.file).toBe(file);
    const local = { ...photo, dataUrl: "data:image/png;base64,eA==" };
    if (encode) {
      await state.syncPersistedAttachments(ref, [local]);
      first.flush();
    }
    storage.setItem(key, saved.dataUrl);
    first.receiveStorageEvent(key);
    expect(state.getComposerDraft(ref)).toMatchObject({
      images: [{ id: saved.id }, { id: photo.id }],
      runtimeMode: mode ? "approval-required" : null,
    });
    using reopened = await openDraftWindow(storage);
    expect(reopened.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual(
      encode ? [saved, local] : [saved],
    );
  });

  it.each(["picture only", "newer message", "remove visible picture"])(
    "keeps an unseen picture when changing permissions (%s)",
    async (edit) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      using receiver = await openDraftWindow(storage);
      const newer = edit === "newer message";
      const { ref, saved, other, changed, addOther } = await savePhoto(
        sender,
        newer ? "initial" : "",
      );
      const key =
        readStored(storage).state.draftsByThreadKey[threadKey("shared")]!.attachments![0]!.dataUrl;
      storage.removeItem(key);
      const added = { ...changed, ...other };
      const addPicture = async () => {
        addOther();
        await sender.store.getState().syncPersistedAttachments(ref, [saved, added]);
        sender.flush();
      };
      if (edit === "remove visible picture") await addPicture();
      receiver.receiveStorageEvent();
      const state = receiver.store.getState();
      expect(state.getComposerDraft(ref)?.persistedAttachments ?? []).toEqual(
        edit === "remove visible picture" ? [added] : [],
      );
      if (edit === "remove visible picture") state.removeImage(ref, other.id);
      state.setRuntimeMode(ref, "approval-required");
      if (newer) {
        sender.setPrompt("shared", "revised");
        await addPicture();
      }
      receiver.flush();
      await Promise.resolve();
      storage.setItem(key, saved.dataUrl);
      receiver.receiveStorageEvent(key);
      using reopened = await openDraftWindow(storage);
      for (const app of [receiver, reopened]) {
        expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
          prompt: newer ? "revised" : "",
          persistedAttachments: newer ? [saved, added] : [saved],
          runtimeMode: "approval-required",
        });
      }
    },
  );

  it.each(["type", "erase", "encode", "encode from empty", "restore"])(
    "keeps a concurrent picture and access choice on %s",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      const state = first.store.getState();
      const prior = action === "restore" ? await savePhoto(first, "one") : null;
      const encode = action.startsWith("encode");
      if (action !== "type" && action !== "encode from empty") first.setPrompt("shared", "one");
      first.flush();
      using second = await openDraftWindow(storage);
      const before = state.getComposerDraft(ref);
      if (prior) state.clearComposerContent(ref);
      if (action === "type") first.setPrompt("shared", "edited");
      if (action === "erase") first.setPrompt("shared", "");
      const local = { ...photo, dataUrl: "data:image/png;base64,eA==" };
      if (encode) {
        state.addImage(ref, {
          ...photo,
          type: "image",
          file: new File(["x"], photo.name, { type: photo.mimeType }),
          previewUrl: "blob:local",
        });
        second.setPrompt("shared", "two");
      }
      const remote = second.store.getState();
      remote.setRuntimeMode(ref, "approval-required");
      if (prior) remote.removeImage(ref, prior.image.id);
      const saved = prior ? null : (await savePhoto(second, "")).saved;
      second.flush();
      if (prior) {
        first.setPrompt("shared", "edited");
        state.addImages(ref, before!.images);
        await state.syncPersistedAttachments(ref, [prior.saved]);
      }
      if (encode) await state.syncPersistedAttachments(ref, [local]);
      first.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      const expected = encode ? [saved, local] : saved ? [saved] : [];
      for (const app of [first, reopened]) {
        const draft = app.store.getState().getComposerDraft(ref);
        expect(draft?.prompt).toBe(action === "erase" ? "" : encode ? "two" : "edited");
        expect(draft?.persistedAttachments).toEqual(expected);
        expect(draft?.runtimeMode).toBe("approval-required");
      }
    },
  );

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

  async function failImageSave(
    storage: SharedLocalStorage,
    app: Awaited<ReturnType<typeof openDraftWindow>>,
    attempt: Awaited<ReturnType<typeof savePhoto>>["changed"],
  ) {
    const ref = threadRef("shared");
    const put = storage.setItem;
    using writes = vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (value === attempt.dataUrl) throw new Error("QuotaExceededError");
      put(key, value);
    });
    await app.store.getState().syncPersistedAttachments(ref, [attempt]);
    expect(writes).toHaveBeenCalledWith(expect.any(String), attempt.dataUrl);
    expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
      nonPersistedImageIds: [attempt.id],
      persistedAttachments: [],
    });
  }

  it.each([false, true])(
    "verifies the other window's replacement before its storage event (editing: %s)",
    async (editing) => {
      using _reader = stubGlobals({
        FileReader: class extends EventTarget {
          result = "";
          async readAsDataURL(file: File) {
            this.result = `data:${file.type};base64,${btoa(String.fromCharCode(...(await file.bytes())))}`;
            this.dispatchEvent(new Event("load"));
          }
        },
      });
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref, image, saved, changed } = await savePhoto(first);
      using second = await openDraftWindow(storage);
      const draft = () => first.store.getState().getComposerDraft(ref)!;
      expect(await serializeComposerImages(draft().images, [])).toEqual([saved]);
      const persist = async () => {
        const { images, persistedAttachments } = draft();
        const serialized = await serializeComposerImages(images, persistedAttachments);
        await first.store.getState().syncPersistedAttachments(ref, serialized);
      };
      if (editing) first.setPrompt("shared", "revised");
      second.store
        .getState()
        .replaceImageFile(
          ref,
          image.id,
          new File([Uint8Array.of(1)], image.name, { type: image.mimeType }),
        );
      await second.store.getState().syncPersistedAttachments(ref, [changed]);
      second.flush();
      await persist();
      first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();
      await persist();
      first.flush();
      using reopened = await openDraftWindow(storage);
      expectPhoto(storage, [first, reopened], editing ? "revised" : "initial", changed);
      expect(await serializeComposerImages(draft().images, [])).toEqual([changed]);
      expect(draft().nonPersistedImageIds).toEqual([]);
    },
  );

  it("drops a pending replacement when only settings remain after a remote send", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const { ref, image } = await savePhoto(first);
    first.store.getState().setRuntimeMode(ref, "approval-required");
    first.flush();
    using second = await openDraftWindow(storage);
    first.store
      .getState()
      .replaceImageFile(ref, image.id, new File(["y"], image.name, { type: image.mimeType }));
    first.flush();
    second.store.getState().clearComposerContent(ref, { sent: true });
    second.flush();
    first.receiveStorageEvent();
    expect(first.store.getState().getComposerDraft(ref)).toMatchObject({
      prompt: "",
      runtimeMode: "approval-required",
      images: [],
      persistedAttachments: [],
      nonPersistedImageIds: [],
    });
  });

  it.each(["before flush", "after flush", "after quota failure"])(
    "keeps the local replacement and a remote prompt arriving %s",
    async (event) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      const { ref, image, saved, changed } = await savePhoto(sender);
      using receiver = await openDraftWindow(storage);
      const replacement = new File(["y"], image.name, { type: image.mimeType });
      receiver.store.getState().replaceImageFile(ref, image.id, replacement);
      if (event === "after quota failure") await failImageSave(storage, receiver, changed);
      if (event !== "before flush") receiver.flush();
      sender.setPrompt("shared", "new prompt");
      sender.flush();
      receiver.receiveStorageEvent();
      receiver.flush();
      await Promise.resolve();
      expect(receiver.store.getState().getComposerDraft(ref)?.images[0]?.file).toBe(replacement);
      expect(receiver.prompt("shared")).toBe("new prompt");
      expectPhoto(storage, [sender], "new prompt", saved);

      await receiver.store.getState().syncPersistedAttachments(ref, [changed]);
      receiver.flush();
      sender.receiveStorageEvent();
      expectPhoto(storage, [sender, receiver], "new prompt", changed);
    },
  );

  it.each([
    { action: "sent", quota: false },
    { action: "removed", quota: false },
    { action: "replaced", quota: false },
    { action: "removed", quota: true },
    { action: "replaced", quota: true },
    { action: "replaced", quota: false, delivery: "late" },
    { action: "replaced", quota: true, delivery: "late picture only" },
    { action: "replaced", quota: false, delivery: "during edit" },
    { action: "replaced", quota: true, delivery: "during edit" },
  ])(
    "never reuses the original bytes after a remote change to a pending image %j",
    async ({ action, quota, delivery }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref, image, changed } = await savePhoto(
        first,
        delivery === "late picture only" ? "" : "initial",
      );
      using second = await openDraftWindow(storage);
      const pending = new File(["pending"], image.name, { type: image.mimeType });
      first.store.getState().replaceImageFile(ref, image.id, pending);
      if (quota)
        await failImageSave(storage, first, { ...changed, dataUrl: "data:image/png;base64,Ag==" });
      first.flush();
      if (action === "sent") {
        second.store.getState().clearComposerContent(ref, { sent: true });
        second.setPrompt("shared", "next message");
      } else if (action === "removed") {
        second.store.getState().removeImage(ref, image.id);
      } else {
        second.store
          .getState()
          .replaceImageFile(ref, image.id, new File(["y"], image.name, { type: image.mimeType }));
        await second.store.getState().syncPersistedAttachments(ref, [changed]);
      }
      second.flush();
      if (delivery) {
        // The draft lists the replacement before its separate storage entry reaches this window.
        const key =
          readStored(storage).state.draftsByThreadKey[threadKey("shared")]!.attachments![0]!
            .dataUrl;
        expect(storage.getItem(key)).toBe(changed.dataUrl);
        storage.removeItem(key);
        first.receiveStorageEvent();
        expect(first.store.getState().getComposerDraft(ref)?.images[0]?.file).toBe(pending);
        if (delivery === "during edit") first.setPrompt("shared", "edited");
        storage.setItem(key, changed.dataUrl);
        first.receiveStorageEvent(key);
      } else {
        first.receiveStorageEvent();
      }
      if (delivery !== "during edit") first.setPrompt("shared", "edited");
      first.flush();
      using reopened = await openDraftWindow(storage);
      const images = first.store.getState().getComposerDraft(ref)?.images;
      if (action === "replaced") expect(images?.[0]?.file).toBe(pending);
      else expect(images).toEqual([]);
      expect(reopened.prompt("shared")).toBe("edited");
      expect(reopened.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual(
        action === "replaced" ? [changed] : [],
      );
    },
  );

  it.each([
    { another: false, remove: "local" },
    { another: false, remove: "local", late: true },
    { another: true, remove: "local" },
    { another: true, remove: "none" },
    { another: true, remove: "remote" },
  ])("merges edits while replacement bytes are missing %j", async ({ another, remove, late }) => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const { ref, image, saved, changed, other, addOther } = await savePhoto(first);
    const rest = another ? [{ ...saved, ...other }] : [];
    if (another) {
      addOther();
      await first.store.getState().syncPersistedAttachments(ref, [saved, ...rest]);
      first.flush();
    }
    using second = await openDraftWindow(storage);
    const pending = new File(["a"], image.name, { type: image.mimeType });
    first.store.getState().replaceImageFile(ref, image.id, pending);
    first.flush();
    second.store
      .getState()
      .replaceImageFile(ref, image.id, new File(["b"], image.name, { type: image.mimeType }));
    await second.store.getState().syncPersistedAttachments(ref, [changed, ...rest]);
    second.flush();

    const key =
      readStored(storage).state.draftsByThreadKey[threadKey("shared")]!.attachments![0]!.dataUrl;
    expect(storage.getItem(key)).toBe(changed.dataUrl);
    storage.removeItem(key);
    first.receiveStorageEvent();
    // Hydration puts the saved picture before the still-pending local replacement.
    expect(first.store.getState().getComposerDraft(ref)?.images.at(-1)?.file).toBe(pending);
    if (remove === "local") first.store.getState().removeImage(ref, image.id);
    else first.setPrompt("shared", "edited");
    if (late) {
      first.flush();
      await Promise.resolve();
    }
    storage.setItem(key, changed.dataUrl);
    first.receiveStorageEvent(key);
    if (remove === "remote") {
      second.store.getState().removeImage(ref, other.id);
      second.flush();
    }
    first.flush();
    await Promise.resolve();
    using reopened = await openDraftWindow(storage);
    const expected = [
      ...(remove === "local" ? [] : [changed]),
      ...(remove === "remote" ? [] : rest),
    ];
    for (const app of [first, reopened]) {
      const draft = app.store.getState().getComposerDraft(ref);
      expect(draft?.prompt).toBe(remove === "local" ? "initial" : "edited");
      expect(draft?.images.map(({ id }) => id)).toEqual(expected.map(({ id }) => id));
    }
    expect(reopened.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual(expected);
  });

  it.each(["remove", "add"])(
    "keeps a pending picture across a second picture edit (%s) while bytes arrive",
    async (edit) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref, saved, changed, other, addOther } = await savePhoto(first);
      if (edit === "remove") {
        addOther();
        await first.store.getState().syncPersistedAttachments(ref, [saved, { ...saved, ...other }]);
        first.flush();
      }
      using second = await openDraftWindow(storage);
      const remote = edit === "remove" ? [changed, { ...changed, ...other }] : [changed];
      for (const picture of remote) {
        first.store
          .getState()
          .replaceImageFile(
            ref,
            picture.id,
            new File(["a"], picture.name, { type: picture.mimeType }),
          );
        second.store
          .getState()
          .replaceImageFile(
            ref,
            picture.id,
            new File(["b"], picture.name, { type: picture.mimeType }),
          );
      }
      first.flush();
      await second.store.getState().syncPersistedAttachments(ref, remote);
      second.flush();
      const keys = readStored(storage).state.draftsByThreadKey[
        threadKey("shared")
      ]!.attachments!.map((item) => item.dataUrl);
      for (const key of keys) storage.removeItem(key);
      first.receiveStorageEvent();
      if (edit === "remove") first.store.getState().removeImage(ref, other.id);
      else addOther();
      first.setPrompt("shared", "edited");
      for (const key of keys) {
        storage.setItem(key, changed.dataUrl);
        first.receiveStorageEvent(key);
      }
      const added = { ...saved, ...other };
      if (edit === "add") await first.store.getState().syncPersistedAttachments(ref, [added]);
      first.flush();
      using reopened = await openDraftWindow(storage);
      expect(reopened.prompt("shared")).toBe("edited");
      expect(reopened.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual(
        edit === "remove" ? [changed] : [changed, added],
      );
    },
  );

  it.each([
    { event: true, text: true },
    { event: false, text: true },
    { event: true, text: false },
    { event: true, text: true, localMode: true },
  ])("keeps remote edits when encoding finishes before flush %j", async (test) => {
    const { event, text, localMode } = test;
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const { ref, image, changed } = await savePhoto(first);
    using second = await openDraftWindow(storage);
    first.store
      .getState()
      .replaceImageFile(ref, image.id, new File(["y"], image.name, { type: image.mimeType }));
    if (text) second.setPrompt("shared", "newer");
    (localMode ? first : second).store.getState().setRuntimeMode(ref, "approval-required");
    if (localMode) second.store.getState().setInteractionMode(ref, "plan");
    second.flush();
    if (event) first.receiveStorageEvent();
    await first.store.getState().syncPersistedAttachments(ref, [changed]);
    first.flush();
    second.receiveStorageEvent();
    expectPhoto(storage, [first, second], text ? "newer" : "initial", changed);
    if (localMode)
      expect(first.store.getState().getComposerDraft(ref)?.interactionMode).toBe("plan");
    expect(first.store.getState().getComposerDraft(ref)?.runtimeMode).toBe("approval-required");
  });

  function draftFile(id: string): ComposerFileAttachment {
    const file = new File(["text"], id + ".txt", { type: "text/plain" });
    return { type: "file", id, name: file.name, mimeType: file.type, sizeBytes: file.size, file };
  }

  it("keeps sent files and their references out of a reply edited during cleanup", async () => {
    const storage = sharedLocalStorage();
    using sender = await openDraftWindow(storage);
    const ref = threadRef("shared");
    const state = sender.store.getState();
    sender.setPrompt("shared", "Original");
    state.addFiles(ref, [draftFile("pending"), draftFile("uploaded")], { appendReference: true });
    state.setFileUpload(ref, "uploaded", ENVIRONMENT_ID, "sent");
    sender.flush();
    using editor = await openDraftWindow(storage);
    const upload = Promise.withResolvers<void>();
    state.clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
    sender.flush();
    editor.setPrompt("shared", editor.prompt("shared") + "late");
    editor.flush();
    sender.receiveStorageEvent();
    expect(state.getComposerDraft(ref)?.files).toEqual([]);

    editor.setPrompt("shared", editor.prompt("shared") + "r");
    sender.flush();
    editor.receiveStorageEvent();
    editor.flush();
    await Promise.resolve();
    sender.receiveStorageEvent();
    upload.resolve();
    await upload.promise;
    sender.flush();
    editor.receiveStorageEvent();
    using reopened = await openDraftWindow(storage);
    for (const app of [sender, editor, reopened]) {
      expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
        prompt: "Original later",
        files: [],
      });
    }
  });

  it.each(["typing", "erasing", "encoding"])(
    "keeps another window's new file while %s",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      if (action !== "typing") first.setPrompt("shared", "one");
      first.flush();
      using second = await openDraftWindow(storage);
      const file = draftFile("notes");
      second.store.getState().addFiles(ref, [file]);
      second.store.getState().setFileUpload(ref, file.id, ENVIRONMENT_ID, "new");
      if (action === "encoding") second.setPrompt("shared", "two");
      second.flush();
      const text = action === "erasing" ? "" : "two";
      if (action === "encoding") await savePhoto(first, "");
      else first.setPrompt("shared", text);
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      expect(storedPrompts(storage)[threadKey("shared")]).toBe(text);
      expect(second.store.getState().getComposerDraft(ref)?.files[0]?.file).toBe(file.file);
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        const draft = app.store.getState().getComposerDraft(ref);
        expect(draft?.files).toMatchObject([{ id: "notes", uploadedAttachmentId: "new" }]);
        expect(draft?.images).toHaveLength(action === "encoding" ? 1 : 0);
      }
    },
  );

  it.each(["send", "send with choices", "remove with choices"])(
    "keeps only local choices when the last file finishes uploading after %s",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      if (action !== "remove with choices") first.setPrompt("shared", "sent");
      first.store.getState().addFiles(ref, [draftFile("late")], { appendReference: true });
      first.flush();
      using second = await openDraftWindow(storage);
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
      if (action !== "send") {
        first.store.getState().setRuntimeMode(ref, "approval-required");
        first.store.getState().setModelSelection(ref, model, { explicit: true });
      }
      if (action === "remove with choices") second.store.getState().removeFile(ref, "late");
      else second.store.getState().clearComposerContent(ref, { sent: true });
      second.flush();
      first.store.getState().setFileUpload(ref, "late", ENVIRONMENT_ID, "done");
      first.flush();
      if (action === "send") {
        expect(readStored(storage).state.draftsByThreadKey[threadKey("shared")]).toBeUndefined();
        return;
      }
      await Promise.resolve();
      second.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
          prompt: "",
          files: [],
          runtimeMode: "approval-required",
          modelSelectionByProvider: { codex: model },
        });
      }
    },
  );

  it("keeps both files and the newer text when each window attaches a file", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const ref = threadRef("shared");
    using second = await openDraftWindow(storage);
    const local = draftFile("local");
    first.store.getState().addFiles(ref, [local], { appendReference: true });
    second.setPrompt("shared", "newer");
    second.store.getState().addFiles(ref, [draftFile("remote")], { appendReference: true });
    second.flush();
    first.flush();
    await Promise.resolve();
    const draft = first.store.getState().getComposerDraft(ref);
    expect(draft?.prompt).toMatch(/^newer /);
    expect(draft?.files.map(({ id }) => id)).toEqual(["remote", "local"]);
    expect(draft?.files[1]?.file).toBe(local.file);
  });

  it("does not undo a removal when another file upload completes", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const ref = threadRef("shared");
    const state = first.store.getState();
    first.setPrompt("shared", "one");
    const pending = draftFile("keep");
    state.addFiles(ref, [draftFile("remove"), pending], { appendReference: true });
    first.flush();
    using second = await openDraftWindow(storage);
    second.store.getState().removeFile(ref, "remove");
    second.setPrompt("shared", second.prompt("shared") + "two");
    second.flush();
    state.setFileUpload(ref, "remove", ENVIRONMENT_ID, "late");
    state.setFileUpload(ref, "keep", ENVIRONMENT_ID, "done");
    first.flush();
    await Promise.resolve();
    expect(state.getComposerDraft(ref)?.files[0]?.file).toBe(pending.file);
    using reopened = await openDraftWindow(storage);
    expect(reopened.store.getState().getComposerDraft(ref)).toMatchObject({
      prompt: second.prompt("shared"),
      files: [{ id: "keep", uploadedAttachmentId: "done" }],
    });
  });

  it.each([true, false])(
    "keeps remote settings and the local file on upload (prompt edit: %s)",
    async (edit) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      const attachment = draftFile("notes");
      first.setPrompt("shared", "initial");
      first.store.getState().addFiles(ref, [attachment], { appendReference: true });
      first.flush();
      using second = await openDraftWindow(storage);
      const revised = second.prompt("shared") + (edit ? " revised" : "");
      first.store.getState().setFileUpload(ref, "notes", ENVIRONMENT_ID, "uploaded");
      second.setPrompt("shared", revised);
      second.store.getState().setRuntimeMode(ref, "approval-required");
      second.flush();
      first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      expect(storedPrompts(storage)[threadKey("shared")]).toBe(revised);
      expect(first.store.getState().getComposerDraft(ref)?.files[0]?.file).toBe(attachment.file);
      for (const app of [first, second]) {
        expect(app.prompt("shared")).toBe(revised);
        expect(app.store.getState().getComposerDraft(ref)?.runtimeMode).toBe("approval-required");
        expect(app.store.getState().getComposerDraft(ref)?.files[0]?.uploadedAttachmentId).toBe(
          "uploaded",
        );
      }
    },
  );

  it("picks up a skipped prompt on undo even when its picture arrives later", async () => {
    const storage = sharedLocalStorage();
    using sender = await openDraftWindow(storage);
    sender.setPrompt("shared", "A");
    sender.flush();
    using receiver = await openDraftWindow(storage);
    receiver.setPrompt("shared", "temporary");
    const { saved, ref } = await savePhoto(sender, "B");
    const key =
      readStored(storage).state.draftsByThreadKey[threadKey("shared")]!.attachments![0]!.dataUrl;
    storage.removeItem(key);
    receiver.receiveStorageEvent();
    receiver.setPrompt("shared", "A");
    receiver.flush();
    await Promise.resolve();
    expect(receiver.store.getState().getComposerDraft(ref)).toMatchObject({
      prompt: "B",
      images: [],
    });
    receiver.setPrompt("shared", receiver.prompt("shared") + "!");
    receiver.flush();
    storage.setItem(key, saved.dataUrl);
    receiver.receiveStorageEvent(key);
    sender.receiveStorageEvent();
    expectPhoto(storage, [sender, receiver], "B!", saved);
  });

  // Chromium can deliver the draft text and its image entries in separate storage events.
  it.each([
    { delivery: "before edit", thread: "other" },
    { delivery: "after save", thread: "other" },
    { delivery: "after save", thread: "shared" },
    { delivery: "during edit", thread: "shared" },
    { delivery: "during edit", thread: "shared", hydrate: true },
    { delivery: "after image-only hydration", thread: "other" },
    { delivery: "never", thread: "other" },
  ])(
    "keeps draft edits when picture bytes arrive separately %j",
    async ({ delivery, thread, hydrate }) => {
      const source = sharedLocalStorage();
      const target = sharedLocalStorage();
      using first = await openDraftWindow(source);
      const sourceWrites = vi.spyOn(source, "setItem");
      const imageOnly = delivery === "after image-only hydration";
      const { ref, saved } = await savePhoto(first, imageOnly ? "" : "look at this");
      const [text, picture] = sourceWrites.mock.calls;
      expect(text![0]).toBe(COMPOSER_DRAFT_STORAGE_KEY);
      expect(picture![1]).toBe(saved.dataUrl);
      if (imageOnly || hydrate) target.setItem(...text!);
      using second = await openDraftWindow(target);
      const put = target.setItem;
      const targetWrites = vi.spyOn(target, "setItem");
      const deliver = ([key, value]: [string, string]) => {
        // A storage event arrives after this key has reached the receiving window's view.
        put(key, value);
        second.receiveStorageEvent(key);
      };
      if (!imageOnly && !hydrate) deliver(text!);
      const other = () => second.store.getState().getComposerDraft(ref);
      expect(other()?.prompt).toBe(imageOnly ? undefined : "look at this");
      expect(other()?.images ?? []).toEqual([]);
      if (delivery === "before edit") deliver(picture!);
      second.setPrompt(thread, "revised");
      if (delivery === "during edit") deliver(picture!);
      second.flush();
      await Promise.resolve();
      expect(targetWrites).toHaveBeenCalledTimes(1);
      if (delivery === "never") {
        using reopened = await openDraftWindow(target);
        expect(reopened.prompt("other")).toBe("revised");
        expect(reopened.store.getState().getComposerDraft(ref)).toMatchObject({
          prompt: "look at this",
          images: [],
          persistedAttachments: [],
        });
        return;
      }
      if (target.getItem(picture![0]) === null) deliver(picture!);
      second.flush();
      expect(targetWrites).toHaveBeenCalledTimes(1);
      source.setItem(...targetWrites.mock.calls[0]!);
      first.receiveStorageEvent();
      expect(first.prompt(thread)).toBe("revised");
      expect(first.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual([saved]);
      expect(other()?.persistedAttachments).toEqual([saved]);
      using reopened = await openDraftWindow(target);
      expect(reopened.store.getState().getComposerDraft(ref)?.images[0]?.previewUrl).toBe(
        saved.dataUrl,
      );
    },
  );

  it.each([
    { action: "reattach", sender: "edits" },
    { action: "add another", sender: "clears" },
  ])(
    "keeps a late picture and the newer draft when the sender $sender before the receiver flushes ($action)",
    async ({ action, sender }) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref, image, saved, changed } = await savePhoto(first);
      const secondView = laggingView(storage);
      using second = await openDraftWindow(secondView);
      const receiverWrites = vi.spyOn(secondView, "setItem");
      const draft = () => second.store.getState().getComposerDraft(ref)!;
      // ChatComposer runs this effect when the images array changes, including remote patches.
      async function persistVisibleImages() {
        const { images, persistedAttachments } = draft();
        if (!images.length) {
          second.store.getState().clearPersistedAttachments(ref);
        } else {
          const serialized = await serializeComposerImages(images, persistedAttachments);
          await second.store.getState().syncPersistedAttachments(ref, serialized);
        }
      }
      const again = action === "reattach";
      if (again) {
        first.store.getState().removeImage(ref, image.id);
        first.flush();
        second.receiveStorageEvent();
        expect(draft().images).toHaveLength(0);
        await persistVisibleImages();
      }
      const next = {
        ...(again ? saved : changed),
        id: "new-photo",
        name: again ? image.name : "other.png",
      };
      const prompt =
        "initial " +
        formatComposerContextReference({
          kind: "image",
          contextId: toKindScopedComposerContextId("image", next.id),
          label: next.name,
        });
      const writes = vi.spyOn(storage, "setItem");
      first.setPrompt("shared", prompt);
      first.store.getState().addImage(ref, {
        ...image,
        id: next.id,
        name: next.name,
        type: "image",
        previewUrl: "blob:added",
        file: new File(["y"], next.name, { type: next.mimeType }),
      });
      const expected = again ? [next] : [saved, next];
      await first.store.getState().syncPersistedAttachments(ref, expected);
      first.flush();
      const [key, value] = writes.mock.calls.find(([, value]) => value === next.dataUrl)!;
      storage.removeItem(key);
      second.receiveStorageEvent();
      await persistVisibleImages();
      storage.setItem(key, value);
      second.receiveStorageEvent(key);
      await persistVisibleImages();

      // The sender saves before the receiver's debounce fires or the next event reaches it.
      expect(storedPrompts(storage)[threadKey("shared")]).toBe(prompt);
      secondView.pause();
      const revision = sender === "edits" ? prompt + " revised" : undefined;
      if (revision) first.setPrompt("shared", revision);
      else first.store.getState().clearComposerContent(ref);
      first.flush();
      expect(storedPrompts(storage)[threadKey("shared")]).toBe(revision);
      const latest = storage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
      second.flush();
      expect(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toBe(latest);
      expect(receiverWrites).not.toHaveBeenCalled();
      expect(draft().images.map(({ id }) => id)).toEqual(expected.map(({ id }) => id));
      expect(draft().prompt).toBe(prompt);
    },
  );

  it("does not delete a draft when its image read fails during hydration", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const { ref, saved } = await savePhoto(first);
    const read = storage.getItem;
    let failed = false;
    vi.spyOn(storage, "getItem").mockImplementation((key) => {
      if (!failed && read(key) === saved.dataUrl) {
        failed = true;
        throw new Error("Storage temporarily unavailable");
      }
      return read(key);
    });
    using second = await openDraftWindow(storage);
    expect(failed).toBe(true);
    second.setPrompt("other", "revised");
    second.flush();
    using reopened = await openDraftWindow(storage);
    expect(reopened.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual([saved]);
  });

  it("restores the other window's picture after a replacement exceeds quota", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const { ref, image, saved, changed } = await savePhoto(first);
    using second = await openDraftWindow(storage);
    const put = storage.setItem;
    const writes = vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (value === changed.dataUrl) throw new Error("QuotaExceededError");
      put(key, value);
      second.receiveStorageEvent(key);
    });
    first.store
      .getState()
      .replaceImageFile(ref, image.id, new File(["y"], image.name, { type: image.mimeType }));
    await first.store.getState().syncPersistedAttachments(ref, [changed]);
    expect(writes).toHaveBeenCalledWith(expect.any(String), changed.dataUrl);
    expect(second.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual([saved]);
    writes.mockClear();
    second.flush();
    expect(writes).not.toHaveBeenCalled();
    using reopened = await openDraftWindow(storage);
    expect(reopened.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual([saved]);
  });

  it.each(["removed", "replaced"])(
    "does not restore an image %s in another window on a prompt edit",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref, image, saved, changed } = await savePhoto(first);
      using second = await openDraftWindow(storage);
      first.setPrompt("shared", "revised");
      if (action === "removed") {
        second.store.getState().removeImage(ref, image.id);
      } else {
        second.store
          .getState()
          .replaceImageFile(ref, image.id, new File(["y"], image.name, { type: image.mimeType }));
        second.flush();
        using pending = await openDraftWindow(storage);
        expect(pending.store.getState().getComposerDraft(ref)?.persistedAttachments).toEqual([
          saved,
        ]);
        await second.store.getState().syncPersistedAttachments(ref, [changed]);
      }
      second.flush();
      first.receiveStorageEvent();
      first.flush();
      using reopened = await openDraftWindow(storage);
      const draft = reopened.store.getState().getComposerDraft(ref);
      expect(draft?.prompt).toBe("revised");
      expect(draft?.persistedAttachments).toEqual(action === "removed" ? [] : [changed]);

      expect(
        first.store
          .getState()
          .getComposerDraft(ref)
          ?.images.map((image) => image.previewUrl),
      ).toEqual(action === "removed" ? [] : [changed.dataUrl]);
    },
  );

  it("keeps this window's file bytes when another window edits the same draft", async () => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    using second = await openDraftWindow(storage);
    const bytes = new File(["data"], "notes.txt", { type: "text/plain" });
    const attachment: ComposerFileAttachment = {
      type: "file",
      id: "file-1",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 4,
      file: bytes,
    };

    first.setPrompt("shared", "with a file");
    first.store.getState().addFiles(threadRef("shared"), [attachment]);
    first.flush();
    second.receiveStorageEvent();
    second.setPrompt("shared", "edited in the second window");
    second.flush();
    first.receiveStorageEvent();

    const draft = first.store.getState().draftsByThreadKey[threadKey("shared")];
    expect(draft?.prompt).toMatch(/^edited in the second window/);
    expect(draft?.files[0]?.file).toBe(bytes);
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

  const scratch = scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("scratch"));
  const draftId = DraftId.make("unsent");
  const reserved = threadRef("reserved");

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

  function startWithUpload(first: Awaited<ReturnType<typeof openDraftWindow>>) {
    startDraft(first);
    first.store.getState().addFiles(
      draftId,
      [
        {
          type: "file",
          id: "file-1",
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 4,
          file: null,
          uploadedAttachmentId: "discarded",
          uploadEnvironmentId: ENVIRONMENT_ID,
        },
      ],
      { appendReference: true },
    );
    first.flush();
  }

  function discard(first: Awaited<ReturnType<typeof openDraftWindow>>) {
    first.store.getState().clearDraftThread(draftId);
    first.flush();
  }

  function changeAccess(editor: Awaited<ReturnType<typeof openDraftWindow>>) {
    const runtimeMode = "approval-required";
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

  it.each(["type", "change mode", "finish first", "finish last"])(
    "handles a file still uploading when another window discards the draft (%s)",
    async (action) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      using editor = await openDraftWindow(storage);
      const state = editor.store.getState();
      const file = new File(["data"], "notes.txt", { type: "text/plain" });
      state.addFiles(
        draftId,
        [
          {
            type: "file",
            id: "pending",
            name: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
            file,
          },
        ],
        { appendReference: true },
      );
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
        expect(readStored(storage).state.draftsByThreadKey[draftId]).toBeUndefined();
        return;
      }
      expect(state.getComposerDraft(draftId)?.files[0]?.file).toBe(file);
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

  function startPromotion(first: Awaited<ReturnType<typeof openDraftWindow>>, prompt = "") {
    startDraft(first);
    const state = first.store.getState();
    state.clearComposerContent(draftId);
    state.markDraftThreadPromoting(draftId, reserved);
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

  it.each(["text", "settings only", "picture arriving"])(
    "keeps the thread's newer access and model on a second promotion (%s)",
    async (content) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const prompt = content === "text" ? "Next" : "";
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
          prompt,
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
    { action: "finalize", event: null },
    { action: "save settings", event: null },
    { action: "finalize with unsaved access", event: "before" },
    { action: "finalize with unsaved access", event: "after" },
  ])(
    "recognizes the same uploaded follow-up with local file bytes on $action (event: $event)",
    async ({ action, event }) => {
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
      editor.flush();
      if (action !== "finalize") state.setRuntimeMode(draftId, "approval-required");
      if (event === "before") first.receiveStorageEvent();
      if (action !== "save settings") first.finalizePromotion(reserved);
      if (event === "after") first.receiveStorageEvent();
      first.flush();
      await Promise.resolve();
      first.receiveStorageEvent();
      if (event) editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      expect(state.getPromotedDraftRedirect(draftId)).toEqual(reserved);
      if (action !== "save settings") {
        expect(state.getComposerDraft(reserved)?.files[0]?.file).toBe(file);
      }
      for (const app of [first, editor, reopened]) {
        expect(app.store.getState().getDraftSession(draftId)).toBeNull();
        if (event) {
          expect(app.store.getState().getComposerDraft(reserved)?.runtimeMode).toBe(
            "approval-required",
          );
        }
        expect(app.store.getState().getComposerDraft(reserved)?.files).toMatchObject([
          { uploadedAttachmentId: "upload-1" },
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

  const photo = { id: "picture", name: "photo.png", mimeType: "image/png", sizeBytes: 1 };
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

  it.each(["ready", "delayed"])(
    "adopts the other window's edits to an emptied older session (picture %s)",
    async (bytes) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const state = startOlderDraft(first);
      state.setRuntimeMode(draftId, "approval-required");
      first.flush();
      using second = await openDraftWindow(storage);
      const remote = second.store.getState();
      remote.setPrompt(draftId, "typing");
      state.setPrompt(draftId, "");
      first.flush();
      expect(readStored(storage).state.draftThreadsByThreadKey[draftId]).toBeUndefined();
      expect(state.getDraftIdByRef(reserved)).toBe(draftId);
      second.receiveStorageEvent();

      remote.setDraftThreadContext(draftId, { branch: "new-branch" });
      remote.setRuntimeMode(draftId, "full-access");
      const key = await saveIncomingPhoto(second, storage);
      if (bytes === "delayed") storage.removeItem(key);
      first.receiveStorageEvent();
      if (bytes === "delayed") {
        storage.setItem(key, saved.dataUrl);
        first.receiveStorageEvent(key);
      }
      state.setPrompt(newer, "New message");
      first.flush();

      using reopened = await openDraftWindow(storage);
      for (const { store } of [first, reopened]) {
        expect(store.getState().getDraftSession(draftId)?.branch).toBe("new-branch");
        expect(store.getState().getComposerDraft(draftId)).toMatchObject({
          runtimeMode: "full-access",
          persistedAttachments: [saved],
        });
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

  it.each([false, true])(
    "keeps a promotion in progress when another window changes access (model: %s)",
    async (model) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      startDraft(first);
      if (model) {
        first.store
          .getState()
          .setModelSelection(
            draftId,
            createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4"),
          );
        first.flush();
      }
      using editor = await openDraftWindow(storage);
      first.store.getState().clearComposerContent(draftId);
      first.store.getState().markDraftThreadPromoting(draftId, reserved);
      first.flush();
      if (model) expect(storedPrompts(storage)[draftId]).toBe("");
      changeAccess(editor);
      editor.flush();
      first.receiveStorageEvent();
      expect(first.store.getState().getDraftSession(draftId)?.promotedTo).toEqual(reserved);
      first.finalizePromotion(reserved);
      first.flush();
      expect(storedPrompts(storage)).toEqual(model ? { [threadKey("reserved")]: "" } : {});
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
