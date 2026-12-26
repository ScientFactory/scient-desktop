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
import { describe, expect, it, vi } from "vite-plus/test";

import {
  openAppWindow,
  sharedLocalStorage,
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
    draftsByThreadKey: Record<string, { prompt: string }>;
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
        file: new File(["x"], image.name, { type: image.mimeType }),
        previewUrl: "blob:photo",
      },
    ]);
    await first.store.getState().syncPersistedAttachments(ref, [saved]);
    first.flush();
    return { ref, image, saved, changed };
  }

  // Chromium can deliver the draft text and its image entries in separate storage events.
  it.each([
    { delivery: "before edit", thread: "other" },
    { delivery: "after save", thread: "other" },
    { delivery: "after save", thread: "shared" },
    { delivery: "during edit", thread: "shared" },
    { delivery: "after image-only hydration", thread: "other" },
    { delivery: "never", thread: "other" },
  ])(
    "keeps drafts when editing $thread and the picture arrives $delivery",
    async ({ delivery, thread }) => {
      const source = sharedLocalStorage();
      const target = sharedLocalStorage();
      using first = await openDraftWindow(source);
      const sourceWrites = vi.spyOn(source, "setItem");
      const imageOnly = delivery === "after image-only hydration";
      const { ref, saved } = await savePhoto(first, imageOnly ? "" : "look at this");
      const [text, picture] = sourceWrites.mock.calls;
      expect(text![0]).toBe(COMPOSER_DRAFT_STORAGE_KEY);
      expect(picture![1]).toBe(saved.dataUrl);
      if (imageOnly) target.setItem(...text!);
      using second = await openDraftWindow(target);
      const put = target.setItem;
      const targetWrites = vi.spyOn(target, "setItem");
      const deliver = ([key, value]: [string, string]) => {
        // A storage event arrives after this key has reached the receiving window's view.
        put(key, value);
        second.receiveStorageEvent(key);
      };
      if (!imageOnly) deliver(text!);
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
