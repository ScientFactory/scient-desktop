import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { expect, vi } from "vite-plus/test";

import { openAppWindow, type SharedLocalStorage } from "./scientAppWindows";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  DraftId,
  type ComposerThreadTarget,
} from "../src/composerDraftStore";

// Each suite gets its own worker so fresh window imports fit in the Node heap.
// Vitest keeps factory results across vi.resetModules(). Load these real contracts
// once per suite while each window gets fresh stores and listeners. Keep this
// here because Chromium cannot mock loaded modules in the shared window helper.
vi.mock(import("@t3tools/contracts/environmentHttp"), (load) => load());
vi.mock(import("@t3tools/contracts/orchestrationV2"), (load) => load());
vi.mock(import("@t3tools/contracts/relay"), (load) => load());
vi.mock(import("@t3tools/contracts/rpc"), (load) => load());
vi.mock(import("@t3tools/contracts/server"), (load) => load());
vi.mock(import("@t3tools/contracts/settings"), (load) => load());

export const ENVIRONMENT_ID = EnvironmentId.make("environment-local");

export async function openDraftWindow(storage: SharedLocalStorage) {
  const appWindow = await openAppWindow(storage, () => import("../src/composerDraftStore"));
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

export function threadRef(thread: string) {
  return scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(thread));
}

export function threadKey(thread: string): string {
  return scopedThreadKey(threadRef(thread));
}

export interface StoredDrafts {
  state: {
    draftsByThreadKey: Record<string, { prompt: string; attachments?: { dataUrl: string }[] }>;
    draftThreadsByThreadKey: Record<string, { projectId: string | null; branch: string | null }>;
    logicalProjectDraftThreadKeyByLogicalProjectKey: Record<string, string>;
    stickyActiveProvider?: string | null;
  };
  version: number;
}

/** A window's view of `storage`; while paused, other windows' saves have not reached it yet. */
export function laggingView(storage: SharedLocalStorage) {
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

export function readStored(storage: SharedLocalStorage): StoredDrafts {
  return JSON.parse(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY) ?? "null") as StoredDrafts;
}

export function storedPrompts(storage: SharedLocalStorage): Record<string, string> {
  return Object.fromEntries(
    Object.entries(readStored(storage)?.state.draftsByThreadKey ?? {}).map(([key, draft]) => [
      key,
      draft.prompt,
    ]),
  );
}

export const photo = { id: "picture", name: "photo.png", mimeType: "image/png", sizeBytes: 1 };

export async function savePhoto(
  first: Awaited<ReturnType<typeof openDraftWindow>>,
  prompt = "initial",
  ref: ComposerThreadTarget = threadRef("shared"),
) {
  const image = { id: "photo", name: "photo.png", mimeType: "image/png", sizeBytes: 1 };
  const saved = { ...image, dataUrl: "data:image/png;base64,AA==" };
  const changed = { ...image, dataUrl: "data:image/png;base64,AQ==" };
  if (prompt) first.store.getState().setPrompt(ref, prompt);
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

export function expectPhoto(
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

export function draftSessionFixtures() {
  const scratch = scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("scratch"));
  const draftId = DraftId.make("unsent");
  const reserved = threadRef("reserved");

  function startDraft(first: Awaited<ReturnType<typeof openDraftWindow>>) {
    const state = first.store.getState();
    state.setProjectDraftThreadId(scratch, draftId, { threadId: reserved.threadId });
    state.setPrompt(draftId, "Original");
    first.flush();
  }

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

  const original = { ...photo, dataUrl: "data:image/png;base64,AA==" };

  return {
    scratch,
    draftId,
    reserved,
    startDraft,
    uploadedFile,
    startWithUpload,
    discard,
    changeAccess,
    attachPhoto,
    original,
  };
}
