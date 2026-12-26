import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, vi } from "vite-plus/test";

import { openAppWindow, type SharedLocalStorage } from "./scientAppWindows";
import { COMPOSER_DRAFT_STORAGE_KEY } from "../src/composerDraftStore";

// Each suite gets its own worker so fresh window imports fit in the Node heap.
// Cache only the real immutable schemas here. The generic app window helper
// also runs in Chromium, where mocking an already loaded module fails.
const schemas = vi.hoisted(() => ({
  orchestration: undefined as
    | Promise<typeof import("@t3tools/contracts/orchestrationV2")>
    | undefined,
  settings: undefined as Promise<typeof import("@t3tools/contracts/settings")> | undefined,
}));
vi.mock(import("@t3tools/contracts/orchestrationV2"), (load) => (schemas.orchestration ??= load()));
vi.mock(import("@t3tools/contracts/settings"), (load) => (schemas.settings ??= load()));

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
) {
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
