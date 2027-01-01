import { describe, expect, it, vi } from "vite-plus/test";

import {
  openAppWindow,
  sharedLocalStorage,
  type SharedLocalStorage,
} from "../test/scientAppWindows";
import "../test/scientWindowPackages";
import {
  MAX_STASH_ENTRIES,
  PROMPT_STASH_STORAGE_KEY,
  type PromptStashEntry,
} from "./promptStashStore";

function entry(id: string, createdAt: string): PromptStashEntry {
  return { id, createdAt, prompt: `prompt ${id}`, attachments: [], droppedImageNames: [] };
}

async function openStashWindow(storage: SharedLocalStorage) {
  const appWindow = await openAppWindow(storage, () => import("./promptStashStore"));
  return {
    store: appWindow.module.usePromptStashStore,
    ids: () => appWindow.module.usePromptStashStore.getState().entries.map(({ id }) => id),
    receiveStorageEvent: () => appWindow.receiveStorageEvent(PROMPT_STASH_STORAGE_KEY),
    [Symbol.dispose]: appWindow[Symbol.dispose],
  };
}

function storedEntries(storage: SharedLocalStorage): PromptStashEntry[] {
  const stored = JSON.parse(storage.getItem(PROMPT_STASH_STORAGE_KEY) ?? "{}") as {
    state: { entries: PromptStashEntry[] };
  };
  return stored.state.entries;
}

function storedIds(storage: SharedLocalStorage): string[] {
  return storedEntries(storage).map(({ id }) => id);
}

/** `storage`, except that the window's first read of the stash runs `firstRead` instead. */
function withFirstStashRead(
  storage: SharedLocalStorage,
  firstRead: (read: () => string | null) => string | null,
): SharedLocalStorage {
  let read = false;
  return {
    ...storage,
    getItem: (key) => {
      if (key !== PROMPT_STASH_STORAGE_KEY || read) return storage.getItem(key);
      read = true;
      return firstRead(() => storage.getItem(key));
    },
  };
}

describe("prompt stash across app windows", () => {
  it("keeps what another window stashed, finished or took before this window heard of it", async () => {
    const storage = sharedLocalStorage();
    using first = await openStashWindow(storage);
    using second = await openStashWindow(storage);

    first.store.getState().stashEntry({
      ...entry("from-first", "2026-10-30T12:00:00.000Z"),
      pendingImageCount: 1,
    });
    second.store.getState().stashEntry(entry("from-second", "2026-10-30T12:01:00.000Z"));
    first.store.getState().finalizeEntryImages("from-first", {
      sourceImageIds: ["photo"],
      attachments: [],
      droppedImageNames: [],
      unreadableImageNames: ["photo.png"],
    });
    expect(storedIds(storage)).toEqual(["from-second", "from-first"]);

    second.receiveStorageEvent();
    expect(second.ids()).toEqual(["from-second", "from-first"]);
    const taken = second.store.getState().takeEntry("from-first").entry;
    expect(taken?.unreadableImageNames).toEqual(["photo.png"]);
    expect(first.store.getState().takeEntry("from-first").entry).toBeNull();
    first.store.getState().stashEntry(entry("from-first-again", "2026-10-30T12:02:00.000Z"));
    expect(storedIds(storage)).toEqual(["from-first-again", "from-second"]);

    first.receiveStorageEvent();
    expect(first.ids()).toEqual(["from-first-again", "from-second"]);
  });

  it.each(["take", "finalize"])(
    "keeps another window's stash and removal between reads during %s",
    async (operation) => {
      const storage = sharedLocalStorage();
      const firstStorage = { ...storage };
      using first = await openStashWindow(firstStorage);
      using second = await openStashWindow(storage);
      const target = { ...entry("target", "2026-10-30T12:00:00.000Z"), pendingImageCount: 1 };
      first.store.getState().stashEntry(target);
      first.store.getState().stashEntry(entry("removed", "2026-10-30T12:01:00.000Z"));

      const added = {
        ...entry("added", "2026-10-30T12:02:00.000Z"),
        prompt: "See ![shot.png](t3-context://v1/image/image_img-1)",
        pendingImageCount: 1,
      };
      firstStorage.getItem = withFirstStashRead(storage, (read) => {
        const before = read();
        second.store.getState().takeEntry("removed");
        second.store.getState().stashEntry(added);
        return before;
      }).getItem;

      if (operation === "take") {
        expect(first.store.getState().takeEntry("target").entry).toEqual(target);
      } else {
        expect(
          first.store.getState().finalizeEntryImages("target", {
            sourceImageIds: ["photo"],
            attachments: [],
            droppedImageNames: [],
            unreadableImageNames: ["photo.png"],
          }).attached,
        ).toBe(true);
      }

      expect(second.ids()).toEqual(["added", "target"]);
      const finalized = { ...target, pendingImageCount: 0, unreadableImageNames: ["photo.png"] };
      expect(storedEntries(storage)).toEqual(operation === "take" ? [added] : [added, finalized]);
      expect(first.ids()).toEqual(operation === "take" ? ["added"] : ["added", "target"]);
      // The other window is still encoding its image, so the entry stays pending here.
      expect(first.store.getState().entries[0]).toMatchObject({
        pendingImageCount: 1,
        prompt: added.prompt,
      });
    },
  );

  it("keeps an image another window finished between reads while taking a different prompt", async () => {
    const storage = sharedLocalStorage();
    const firstStorage = { ...storage };
    using first = await openStashWindow(firstStorage);
    using second = await openStashWindow(storage);
    first.store.getState().stashEntry(entry("other", "2026-10-30T12:00:00.000Z"));
    const prompt = "Compare ![shot.png](t3-context://v1/image/image_img-1) here";
    second.store.getState().stashEntry({
      ...entry("photo", "2026-10-30T12:01:00.000Z"),
      prompt,
      pendingImageCount: 1,
    });
    const image = {
      id: "img-1",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 4,
      dataUrl: "data",
    };
    firstStorage.getItem = withFirstStashRead(storage, (read) => {
      const before = read();
      expect(
        second.store.getState().finalizeEntryImages("photo", {
          sourceImageIds: ["img-1"],
          attachments: [image],
          droppedImageNames: [],
          unreadableImageNames: [],
        }),
      ).toEqual({ attached: true, durable: true });
      return before;
    }).getItem;

    expect(first.store.getState().takeEntry("other").durable).toBe(true);
    expect(storedEntries(storage)).toMatchObject([
      { id: "photo", prompt, pendingImageCount: 0, attachments: [image] },
    ]);
    expect(first.store.getState().entries).toEqual(storedEntries(storage));
  });

  it("retries a failed local removal without dropping another window's save", async () => {
    const storage = sharedLocalStorage();
    using first = await openStashWindow(storage);
    using second = await openStashWindow(storage);
    const taken = entry("taken", "2026-10-30T12:00:00.000Z");
    first.store.getState().stashEntry(taken);
    {
      using _error = vi.spyOn(console, "error").mockImplementation(() => {});
      using _write = vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
        throw new DOMException("denied", "SecurityError");
      });
      expect(first.store.getState().takeEntry("taken")).toEqual({ entry: taken, durable: false });
    }
    expect(storedIds(storage)).toEqual(["taken"]);

    second.store.getState().stashEntry(entry("other", "2026-10-30T12:01:00.000Z"));
    first.receiveStorageEvent();
    expect(first.ids()).toEqual(["other"]);
    first.store.getState().stashEntry(entry("new", "2026-10-30T12:02:00.000Z"));
    expect(storedIds(storage)).toEqual(["new", "other"]);
  });

  it("does not bring back an entry another window took while this window saved its images", async () => {
    const storage = sharedLocalStorage();
    using first = await openStashWindow(storage);
    using second = await openStashWindow(storage);

    first.store.getState().stashEntry({
      ...entry("with-image", "2026-10-30T12:00:00.000Z"),
      pendingImageCount: 1,
    });
    second.receiveStorageEvent();
    expect(second.store.getState().takeEntry("with-image").entry).not.toBeNull();
    const finished = first.store.getState().finalizeEntryImages("with-image", {
      sourceImageIds: ["photo"],
      attachments: [],
      droppedImageNames: [],
      unreadableImageNames: ["photo.png"],
    });

    expect(finished.attached).toBe(false);
    expect(storedIds(storage)).toEqual([]);
  });

  it.each([
    [
      "right after this window first read the stash",
      (read: () => string | null, otherWindowSaves: () => void) => {
        const before = read();
        otherWindowSaves();
        return before;
      },
    ],
    [
      "but this window's first read of the stash fails",
      (_read: () => string | null, otherWindowSaves: () => void) => {
        otherWindowSaves();
        throw new DOMException("denied", "SecurityError");
      },
    ],
  ])("keeps a prompt another window saves %s", async (_case, firstRead) => {
    const storage = sharedLocalStorage();
    const otherWindowSaves = () =>
      storage.setItem(
        PROMPT_STASH_STORAGE_KEY,
        JSON.stringify({
          version: 2,
          state: { entries: [entry("from-other", "2026-10-30T12:00:00.000Z")] },
        }),
      );
    using opened = await openStashWindow(
      withFirstStashRead(storage, (read) => firstRead(read, otherWindowSaves)),
    );

    opened.store.getState().stashEntry(entry("from-opened", "2026-10-30T12:01:00.000Z"));

    expect(storedIds(storage)).toEqual(["from-opened", "from-other"]);
  });

  it("keeps an image's place in a prompt another window is still saving when this window opens", async () => {
    const storage = sharedLocalStorage();
    using first = await openStashWindow(storage);
    const prompt = "Compare ![shot.png](t3-context://v1/image/image_img-1) here";
    first.store.getState().stashEntry({
      ...entry("with-image", "2026-10-30T12:00:00.000Z"),
      prompt,
      pendingImageCount: 1,
    });
    using second = await openStashWindow(storage);
    second.store.getState().stashEntry(entry("from-second", "2026-10-30T12:01:00.000Z"));

    const image = {
      id: "img-1",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 4,
      dataUrl: "data",
    };
    expect(
      first.store.getState().finalizeEntryImages("with-image", {
        sourceImageIds: ["img-1"],
        attachments: [image],
        droppedImageNames: [],
        unreadableImageNames: [],
      }).attached,
    ).toBe(true);

    const saved = storedEntries(storage).find(({ id }) => id === "with-image");
    expect(saved?.prompt).toBe(prompt);
    expect(saved?.attachments).toEqual([image]);
    expect(saved?.unreadableImageNames ?? []).toEqual([]);
    second.receiveStorageEvent();
    expect(second.store.getState().takeEntry("with-image").entry?.prompt).toBe(prompt);
  });

  it("refuses a stash from a second window once another window filled the stash", async () => {
    const storage = sharedLocalStorage();
    using first = await openStashWindow(storage);
    for (let minute = 0; minute < MAX_STASH_ENTRIES - 1; minute++) {
      const createdAt = `2026-10-30T11:${String(minute).padStart(2, "0")}:00.000Z`;
      first.store.getState().stashEntry(entry(`older-${minute}`, createdAt));
    }
    using second = await openStashWindow(storage);

    const fromFirst = entry("from-first", "2026-10-30T12:00:00.000Z");
    expect(first.store.getState().stashEntry(fromFirst).written).toBe(true);
    const fromSecond = entry("from-second", "2026-10-30T12:01:00.000Z");
    expect(second.store.getState().stashEntry(fromSecond).full).toBe(true);

    expect(storedIds(storage)).toHaveLength(MAX_STASH_ENTRIES);
    expect(storedIds(storage)).toContain("older-0");
    expect(storedIds(storage)).not.toContain("from-second");
  });

  it("refreshes the same recovery entry without evicting an unrelated draft at capacity", async () => {
    using stash = await openStashWindow(sharedLocalStorage());
    for (let index = 0; index < MAX_STASH_ENTRIES; index += 1) {
      stash.store.getState().stashEntry(entry(`entry-${index}`, "2026-10-30T11:00:00.000Z"));
    }
    const result = stash.store
      .getState()
      .stashEntry({ ...entry("entry-1", "2026-10-30T12:00:00.000Z"), prompt: "late typing" });
    expect(result.written).toBe(true);
    const entries = stash.store.getState().entries;
    expect(entries.some((stashed) => stashed.id === "entry-0")).toBe(true);
    expect(
      entries.filter((stashed) => stashed.id === "entry-1").map(({ prompt }) => prompt),
    ).toEqual(["late typing"]);
  });
});
