import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ensureInlineContextReferences,
  inlineContextReferenceReplacement,
  insertInlineContextReference,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  sharedLocalStorage,
  stubGlobals,
  type SharedLocalStorage,
} from "../../../test/scientAppWindows";
import {
  ENVIRONMENT_ID,
  draftSessionFixtures,
  openDraftWindow,
  threadRef,
  threadKey,
  laggingView,
  readStored,
  storedPrompts,
  photo,
  savePhoto,
  expectPhoto,
} from "../../../test/scientDraftWindows";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  composerTargetKey,
  type ComposerFileAttachment,
} from "../../composerDraftStore";
import { serializeComposerImages } from "../../components/chat/composerImagePersistence";
import { fileContextReference, imageContextReference } from "../../lib/composerContextRecords";

describe("composer drafts across app windows", () => {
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

  it.each(["editor", "sender"])(
    "retains only the replacement picture after a send (%s first)",
    async (order) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      const { ref, image, changed } = await savePhoto(sender);
      using editor = await openDraftWindow(storage);
      const state = editor.store.getState();
      state.replaceImageFile(ref, image.id, new File(["y"], image.name, { type: image.mimeType }));
      await state.syncPersistedAttachments(ref, [changed]);
      sender.store.getState().clearComposerContent(ref, { sent: true });
      if (order === "sender") sender.flush();
      editor.flush();
      sender.flush();
      await Promise.resolve();
      sender.receiveStorageEvent();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      expectPhoto(storage, [sender, editor, reopened], "", changed);
    },
  );

  it.each(["sender", "editor"])(
    "keeps a pending replacement without the caption after a remote send (%s first)",
    async (order) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const { ref, image } = await savePhoto(first);
      first.store.getState().setRuntimeMode(ref, "approval-required");
      first.flush();
      using second = await openDraftWindow(storage);
      first.store
        .getState()
        .replaceImageFile(ref, image.id, new File(["y"], image.name, { type: image.mimeType }));
      if (order === "editor") first.flush();
      second.store.getState().clearComposerContent(ref, { sent: true });
      second.flush();
      first.flush();
      await Promise.resolve();
      first.receiveStorageEvent();
      expect(first.store.getState().getComposerDraft(ref)).toMatchObject({
        prompt: "",
        runtimeMode: "approval-required",
        images: [{ id: image.id }],
        persistedAttachments: [],
      });
      const changed = { ...image, dataUrl: "data:image/png;base64,eQ==" };
      await first.store.getState().syncPersistedAttachments(ref, [changed]);
      first.flush();
      using reopened = await openDraftWindow(storage);
      expectPhoto(storage, [first, reopened], "", changed);
    },
  );

  it.each([
    { order: "sender", next: "", pending: true },
    { order: "editor", next: "", pending: true },
    { order: "sender", next: "" },
    { order: "editor", next: "" },
    { order: "sender", next: "Follow up" },
    { order: "editor", next: "Follow up" },
  ])("keeps the added file and only unsent text (%j)", async ({ order, next, pending }) => {
    const storage = sharedLocalStorage();
    using sender = await openDraftWindow(storage);
    const ref = threadRef("shared");
    sender.setPrompt("shared", "Sent message");
    sender.flush();
    using editor = await openDraftWindow(storage);
    editor.setPrompt("shared", "Sent message Next");
    editor.store.getState().addFiles(ref, [draftFile("late")], { appendReference: true });
    const finishUpload = () =>
      editor.store.getState().setFileUpload(ref, "late", ENVIRONMENT_ID, "uploaded");
    if (!pending) finishUpload();
    sender.store.getState().clearComposerContent(ref, { sent: true });
    if (next) sender.setPrompt("shared", next);
    if (order === "sender") sender.flush();
    editor.flush();
    sender.flush();
    await Promise.resolve();
    editor.receiveStorageEvent();
    sender.receiveStorageEvent();
    if (pending) {
      expect(editor.store.getState().getComposerDraft(ref)?.files[0]?.file).toBeInstanceOf(File);
      finishUpload();
      editor.flush();
      sender.receiveStorageEvent();
    }
    using reopened = await openDraftWindow(storage);
    for (const app of [editor, sender, reopened]) {
      expect(app.prompt("shared")).not.toContain("Sent message");
      expect(app.prompt("shared")).toContain("Next [late.txt]");
      if (next) expect(app.prompt("shared")).toContain(next);
      expect(app.store.getState().getComposerDraft(ref)?.files).toMatchObject([
        { id: "late", uploadedAttachmentId: "uploaded" },
      ]);
    }
  });

  it.each(["sender", "editor"])(
    "keeps an unsent paragraph beside the next reply (%s first)",
    async (order) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      const ref = threadRef("shared");
      sender.setPrompt("shared", "Sent message");
      sender.flush();
      using editor = await openDraftWindow(storage);
      editor.setPrompt("shared", "Sent message and an unsent paragraph");
      sender.store.getState().clearComposerContent(ref, { sent: true });
      sender.setPrompt("shared", "Follow up");
      if (order === "sender") sender.flush();
      editor.flush();
      sender.flush();
      using reopened = await openDraftWindow(storage);
      expect(reopened.prompt("shared")).toContain("and an unsent paragraph");
      expect(reopened.prompt("shared")).toContain("Follow up");
    },
  );

  it.each(["sender", "editor"])(
    "keeps complete rewritten captions when %s saves first",
    async (order) => {
      for (const [original, rewrite] of [
        [
          "Please check the results of the first run",
          "Compare the plots of the second run with the paper",
        ],
        ["Sent message", "Sent messages"],
      ] as const) {
        const storage = sharedLocalStorage();
        using sender = await openDraftWindow(storage);
        const ref = threadRef("shared");
        sender.setPrompt("shared", original);
        sender.flush();
        using editor = await openDraftWindow(storage);
        editor.setPrompt("shared", rewrite);
        editor.store.getState().addFiles(ref, [draftFile("late")], { appendReference: true });
        editor.store.getState().setFileUpload(ref, "late", ENVIRONMENT_ID, "uploaded");
        const upload = Promise.withResolvers<void>();
        sender.store
          .getState()
          .clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
        sender.flush();
        upload.resolve();
        await upload.promise;
        if (order === "sender") sender.flush();
        editor.flush();
        sender.flush();
        await Promise.resolve();
        sender.receiveStorageEvent();
        editor.receiveStorageEvent();
        using reopened = await openDraftWindow(storage);
        for (const app of [sender, editor, reopened]) {
          expect(app.prompt("shared")).toContain(rewrite + " [late.txt]");
        }
      }
    },
  );

  it.each(["sender", "editor"])(
    "keeps each terminal reference with its context when %s saves first",
    async (order) => {
      const terminal = (id: string) => ({
        id,
        threadId: ThreadId.make("shared"),
        createdAt: "2026-12-26T00:00:00.000Z",
        terminalId: "t-" + id,
        terminalLabel: "Terminal " + id,
        lineStart: 1,
        lineEnd: 2,
        text: "out " + id,
      });
      for (const sent of [false, true]) {
        const storage = sharedLocalStorage();
        using sender = await openDraftWindow(storage);
        const ref = threadRef("shared");
        sender.setPrompt("shared", "Original text");
        if (sent) sender.store.getState().addTerminalContexts(ref, [terminal("old")]);
        sender.flush();
        using editor = await openDraftWindow(storage);
        if (sent) {
          editor.store.getState().addFiles(ref, [draftFile("late")], { appendReference: true });
          editor.store.getState().setFileUpload(ref, "late", ENVIRONMENT_ID, "uploaded");
          sender.store.getState().clearComposerContent(ref, { sent: true });
          sender.setPrompt("shared", "Follow up");
        } else editor.setPrompt("shared", "Please read Original text");
        sender.store.getState().addTerminalContexts(ref, [terminal("new")]);
        if (order === "sender") sender.flush();
        editor.flush();
        sender.flush();
        await Promise.resolve();
        sender.receiveStorageEvent();
        editor.receiveStorageEvent();
        using reopened = await openDraftWindow(storage);
        for (const app of [sender, editor, reopened]) {
          const draft = app.store.getState().getComposerDraft(ref);
          expect(draft?.terminalContexts).toMatchObject([{ id: "new", text: "out new" }]);
          expect(draft?.prompt).toContain("terminal_new");
          expect(draft?.prompt).not.toContain("terminal_old");
          expect(draft?.prompt).toContain(sent ? "Follow up" : "Please read Original text");
          if (sent) {
            expect(draft?.prompt).not.toContain("Original text");
            expect(draft?.files).toMatchObject([{ id: "late" }]);
          }
        }
      }
    },
  );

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
      if (action !== "removed") expect(images?.[0]?.file).toBe(pending);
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

  it.each([
    { edit: "clear elsewhere", settle: "before removal", expected: null },
    { edit: "clear elsewhere", settle: "after save", expected: null },
    { edit: "extend elsewhere", settle: "before removal", expected: "Reply extended" },
    { edit: "extend elsewhere", settle: "after save", expected: "Reply extended" },
    { source: "project", edit: "clear elsewhere", settle: "after save", expected: null },
    { source: "project", edit: "retype elsewhere", settle: "after save", expected: "Sent" },
    {
      source: "project",
      edit: "retype elsewhere",
      finalize: true,
      settle: "after save",
      expected: "Sent",
    },
    {
      source: "project",
      edit: "extend elsewhere",
      settle: "after save",
      expected: "Reply extended",
    },
    {
      source: "sent file",
      edit: "extend elsewhere",
      settle: "after save",
      expected: "Reply extended",
    },
    {
      source: "sent file",
      edit: "clear elsewhere",
      modeOnly: true,
      settle: "after save",
      expected: "",
    },
    { edit: "erase here", settle: "before save", expected: "" },
    { edit: "edit here", settle: "after save", expected: "Local edit extended" },
    { edit: "clear and retype here", settle: "after save", expected: "Reply" },
  ])(
    "merges concurrent edits to an adopted picture reply (%j)",
    async ({ source, edit, settle, expected, modeOnly, finalize }) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      const state = sender.store.getState();
      const { scratch, draftId, reserved, startDraft } = draftSessionFixtures();
      const ref = source === "project" ? draftId : threadRef("shared");
      if (finalize) {
        startDraft(sender);
        state.clearComposerContent(draftId, { sent: true });
        state.markDraftThreadPromoting(draftId, reserved);
      } else if (source === "project") {
        state.setProjectDraftThreadId(scratch, draftId);
      }
      state.setPrompt(ref, "Sent");
      if (source === "sent file") {
        state.addFiles(ref, [draftFile("file")], { appendReference: true });
        state.setFileUpload(ref, "file", ENVIRONMENT_ID, "sent");
      }
      sender.flush();
      using editor = await openDraftWindow(storage);
      const other = editor.store.getState();
      const upload = Promise.withResolvers<void>();
      const finishUpload = () => {
        upload.resolve();
        return upload.promise;
      };
      state.clearComposerContent(ref, { sent: true, keepSavedUntil: upload.promise });
      sender.flush();

      const reply = source === "sent file" ? editor.prompt("shared") + "Reply" : "Reply";
      const { image } = await savePhoto(editor, reply, ref);
      const reference = formatComposerContextReference({
        kind: "image",
        contextId: toKindScopedComposerContextId("image", image.id),
        label: image.name,
      });
      other.setPrompt(ref, reply + " " + reference);
      editor.flush();
      sender.receiveStorageEvent();
      expect(state.getComposerDraft(ref)?.images).toMatchObject([{ id: image.id }]);
      if (settle === "before removal") await finishUpload();
      if (finalize) {
        sender.finalizePromotion(reserved);
      } else if (edit === "retype elsewhere") {
        state.clearComposerContent(ref);
      } else if (edit === "clear and retype here") {
        state.clearComposerContent(ref);
        state.setPrompt(ref, "Reply");
      } else if (modeOnly) {
        state.setRuntimeMode(ref, "approval-required");
      } else {
        state.removeImage(ref, image.id);
        if (edit === "edit here") state.setPrompt(ref, "Local edit");
        if (edit === "erase here") state.setPrompt(ref, "");
      }
      if (edit === "retype elsewhere") {
        other.clearComposerContent(ref);
        other.setPrompt(ref, "Sent");
      } else if (edit === "clear elsewhere") other.clearComposerContent(ref);
      else if (edit === "erase here") other.setRuntimeMode(ref, "approval-required");
      else other.setPrompt(ref, reply + " extended " + reference);
      editor.flush();
      if (settle === "before save") await finishUpload();
      sender.flush();
      expect(storedPrompts(storage)[composerTargetKey(ref)]).toBe(expected ?? undefined);

      if (settle === "after save") {
        await finishUpload();
        sender.flush();
        expect(storedPrompts(storage)[composerTargetKey(ref)]).toBe(expected ?? undefined);
      }
      await Promise.resolve();
      editor.receiveStorageEvent();
      using reopened = await openDraftWindow(storage);
      for (const app of [sender, editor, reopened]) {
        if (finalize) {
          expect(app.store.getState().getComposerDraft(reserved)).toMatchObject({
            prompt: reply + " " + reference,
            images: [{ id: image.id }],
          });
        }
        const draft = app.store.getState().getComposerDraft(ref);
        if (expected === null) expect(draft).toBeNull();
        else
          expect(draft).toMatchObject({
            prompt: expected,
            images: [],
            persistedAttachments: [],
            files: [],
          });
        if (modeOnly) expect(draft?.runtimeMode).toBe("approval-required");
      }
    },
  );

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

  it.each(["typing", "erasing", "encoding", "erasing with file"])(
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
      if (action === "encoding" || action === "erasing with file")
        second.setPrompt("shared", "two");
      if (action === "erasing with file")
        first.store.getState().addFiles(ref, [draftFile("local")]);
      second.flush();
      const text = action === "erasing" ? "" : "two";
      if (action === "encoding") await savePhoto(first, "");
      else first.setPrompt("shared", action === "erasing with file" ? "" : text);
      first.flush();
      await Promise.resolve();
      second.receiveStorageEvent();
      expect(storedPrompts(storage)[threadKey("shared")]).toBe(text);
      expect(second.store.getState().getComposerDraft(ref)?.files[0]?.file).toBe(file.file);
      using reopened = await openDraftWindow(storage);
      for (const app of [first, second, reopened]) {
        const draft = app.store.getState().getComposerDraft(ref);
        expect(draft?.files).toMatchObject([
          { id: "notes", uploadedAttachmentId: "new" },
          ...(action === "erasing with file" ? [{ id: "local" }] : []),
        ]);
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

  it.each([false, true])(
    "keeps all files and the newer text when each window attaches a file (existing file: %s)",
    async (existing) => {
      const storage = sharedLocalStorage();
      using first = await openDraftWindow(storage);
      const ref = threadRef("shared");
      if (existing) {
        first.store.getState().addFiles(ref, [draftFile("original")], { appendReference: true });
        first.flush();
      }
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
      expect(draft?.files.map(({ id }) => id)).toEqual(
        existing ? ["original", "remote", "local"] : ["remote", "local"],
      );
      expect(draft?.files.at(-1)?.file).toBe(local.file);
    },
  );

  it.each([
    { original: "one\n", local: "one\n", expected: "two " },
    { original: "one  two", local: "one  two", caret: 3, expected: "two " },
    { original: "```\none\n```", local: "```\none\n```", caret: 7, expected: "two " },
    { original: "one", local: "one\n", expected: "two\n" },
    { original: "one", local: "one", removeLast: true, expected: "two " },
  ])("distinguishes a file insertion from a text edit %j", async (row) => {
    const { original, local, caret, removeLast, expected } = row;
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const ref = threadRef("shared");
    first.setPrompt("shared", original);
    first.flush();
    using second = await openDraftWindow(storage);
    if (local !== original) first.setPrompt("shared", local);
    const file = draftFile("local");
    const state = first.store.getState();
    state.addFiles(ref, removeLast ? [file, draftFile("extra")] : [file], {
      appendReference: true,
    });
    if (caret !== undefined) {
      first.setPrompt(
        "shared",
        insertInlineContextReference(local, caret, fileContextReference(file)).prompt,
      );
    }
    if (removeLast) state.removeFile(ref, "extra");
    second.setPrompt("shared", "two");
    second.flush();
    first.flush();
    using reopened = await openDraftWindow(storage);
    const draft = reopened.store.getState().getComposerDraft(ref);
    expect(draft?.prompt).toBe(expected + "[local.txt](t3-context://v1/file/file_local) ");
    expect(draft?.files).toMatchObject([{ id: "local" }]);
  });

  it.each([
    "at end",
    "at caret",
    "delayed bytes",
    "typed edit",
    "file batch",
    "sent file",
    "sent at caret",
  ])("distinguishes an image insertion from a text edit (%s)", async (action) => {
    const storage = sharedLocalStorage();
    using first = await openDraftWindow(storage);
    const ref = threadRef("shared");
    const original = action === "file batch" ? "Monday  results" : "Monday results";
    first.setPrompt("shared", original);
    const sent = action === "sent file" || action === "sent at caret";
    if (sent) first.store.getState().addFiles(ref, [draftFile("sent")]);
    first.flush();
    using second = await openDraftWindow(storage);
    const updated = original + " updated";
    if (sent) first.store.getState().clearComposerContent(ref, { sent: true });
    else first.setPrompt("shared", updated);
    const state = second.store.getState();
    const image = {
      ...photo,
      type: "image" as const,
      file: new File(["x"], photo.name, { type: photo.mimeType }),
      previewUrl: "blob:local",
    };
    let prompt = action === "typed edit" ? original + " revised" : original;
    const files = action === "file batch" ? [draftFile("one"), draftFile("two")] : [];
    const references = files.map(fileContextReference);
    if (files.length) {
      state.addFiles(ref, files);
      // A batch replaces just one of the two spaces. The image goes at a different caret.
      const edit = inlineContextReferenceReplacement(prompt, { start: 6, end: 6 }, references);
      prompt = prompt.slice(0, edit.start) + edit.text + prompt.slice(edit.end);
    }
    state.addImage(ref, image);
    const caret = action === "at caret" || action === "sent at caret" ? 6 : prompt.length;
    const inserted = insertInlineContextReference(prompt, caret, imageContextReference(image));
    second.setPrompt("shared", inserted.prompt);
    first.flush();
    if (sent || action === "delayed bytes") {
      second.flush();
      await Promise.resolve();
      if (sent) expect(state.getComposerDraft(ref)?.images[0]?.file).toBe(image.file);
      else expect(storedPrompts(storage)[threadKey("shared")]).toBe(updated);
    }
    const saved = { ...photo, dataUrl: "data:image/png;base64,eA==" };
    await state.syncPersistedAttachments(ref, [saved]);
    second.flush();
    first.receiveStorageEvent();
    using reopened = await openDraftWindow(storage);
    const expected =
      action === "sent at caret"
        ? ensureInlineContextReferences("", [imageContextReference(image)])
        : sent
          ? inserted.prompt.slice(original.length).trimStart()
          : action === "typed edit"
            ? updated + "\n" + inserted.prompt
            : ensureInlineContextReferences(updated, references);
    for (const app of [first, second, reopened]) {
      expect(app.store.getState().getComposerDraft(ref)).toMatchObject({
        prompt: expected,
        images: [{ id: photo.id }],
        persistedAttachments: [saved],
        files: files.map(({ id }) => ({ id })),
      });
    }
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
});
