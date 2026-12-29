import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import { sharedLocalStorage, type SharedLocalStorage } from "../../../test/scientAppWindows";
import {
  ENVIRONMENT_ID,
  openDraftWindow,
  draftSessionFixtures,
  threadKey,
  readStored,
  storedPrompts,
  photo,
} from "../../../test/scientDraftWindows";
// The tests load these two again in each window. Loading them here first keeps their first load,
// several hundred files and 13 to 15 s on a busy runner, out of one test's 15 s.
import "../../components/chat/chatViewSend";
import "../../components/ChatView.logic";
import { DraftId } from "../../composerDraftStore";

describe("composer drafts across app windows", () => {
  const {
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
  } = draftSessionFixtures();

  const reference = formatComposerContextReference({
    kind: "image",
    contextId: toKindScopedComposerContextId("image", photo.id),
    label: photo.name,
  });

  const newer = DraftId.make("newer");
  function startOlderDraft(first: Awaited<ReturnType<typeof openDraftWindow>>) {
    startDraft(first);
    const state = first.store.getState();
    state.setProjectDraftThreadId(scratch, newer);
    return state;
  }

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
          prompt: action === "type" ? "important\nmine" : "important",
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

  async function saveCaption(
    sender: Awaited<ReturnType<typeof openDraftWindow>>,
    picture: boolean,
  ) {
    const state = sender.store.getState();
    const caption = picture ? "Caption " + reference : "Caption";
    state.setPrompt(draftId, caption);
    if (picture) {
      attachPhoto(sender);
      await state.syncPersistedAttachments(draftId, [original]);
    }
    sender.flush();
    // Load recovery against the sender's store before opening a fresh module graph.
    const { restoreComposerDraft } = await import("../../components/chat/chatViewSend");
    const { snapshotComposerSend } = await import("../../components/ChatView.logic");
    const snapshot = snapshotComposerSend({
      ...state.getComposerDraft(draftId)!,
      sendableTerminalContexts: [],
    });
    return { caption, restore: () => restoreComposerDraft(draftId, snapshot) };
  }

  it("restores the picture after the sender erases a follow-up and another window erases the original", async () => {
    const storage = sharedLocalStorage();
    using sender = await openDraftWindow(storage);
    startDraft(sender);
    const state = sender.store.getState();
    const { caption, restore } = await saveCaption(sender, true);
    using editor = await openDraftWindow(storage);
    const upload = Promise.withResolvers<void>();
    state.clearComposerContent(draftId, { sent: true, keepSavedUntil: upload.promise });
    sender.flush();
    editor.receiveStorageEvent();
    for (const prompt of ["x", ""]) {
      state.setPrompt(draftId, prompt);
      sender.flush();
      editor.receiveStorageEvent();
    }
    const remote = editor.store.getState();
    remote.removeImage(draftId, photo.id);
    remote.setPrompt(draftId, "");
    editor.flush();
    sender.receiveStorageEvent();

    expect(sender.canRestore(draftId)).toBe(true);
    restore();
    upload.resolve();
    await upload.promise;
    await state.syncPersistedAttachments(draftId, [original]);
    sender.flush();

    using reopened = await openDraftWindow(storage);
    for (const { store } of [sender, reopened]) {
      expect(store.getState().getComposerDraft(draftId)).toMatchObject({
        prompt: caption,
        images: [{ id: photo.id }],
        persistedAttachments: [original],
      });
    }
  });

  it.each([
    { full: true, outcome: "sent" },
    { full: true, outcome: "restore" },
    { full: false, outcome: "sent" },
    { full: false, outcome: "restore" },
    { full: false, outcome: "check without restoring" },
  ])(
    "keeps the sender's access after the caption is erased during upload %j",
    async ({ full, outcome }) => {
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      startDraft(sender);
      const state = sender.store.getState();
      if (full) state.setRuntimeMode(draftId, "full-access");
      const { caption, restore: restoreCaption } = await saveCaption(sender, true);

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
        if (restore) restoreCaption();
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

  it.each([
    { access: "approval-required", picture: true, failed: false },
    { access: "approval-required", picture: true, failed: false, append: true },
    { access: "full-access", picture: false, failed: false, append: true, edit: "extend" },
    { access: "full-access", picture: true, failed: false, append: true, edit: "follow-up" },
    { access: "approval-required", picture: false, failed: false },
    { access: "full-access", picture: true, failed: false },
    { access: "full-access", picture: false, failed: false },
    { access: "approval-required", picture: true, failed: true },
    { access: "full-access", picture: true, failed: true },
  ] as const)(
    "adopts access chosen in the erasing window before the sender saves again %j",
    async (scenario) => {
      const { access, picture, failed } = scenario;
      const append = "append" in scenario;
      const storage = sharedLocalStorage();
      using sender = await openDraftWindow(storage);
      startDraft(sender);
      const state = sender.store.getState();
      state.setRuntimeMode(draftId, access === "full-access" ? "approval-required" : "full-access");
      const { caption, restore } = await saveCaption(sender, picture);
      using editor = await openDraftWindow(storage);
      const upload = Promise.withResolvers<void>();
      state.clearComposerContent(draftId, { sent: true, keepSavedUntil: upload.promise });
      sender.flush();
      editor.receiveStorageEvent();

      const remote = editor.store.getState();
      if ("edit" in scenario) {
        if (scenario.edit === "extend") {
          remote.setPrompt(draftId, caption + "!");
          editor.flush();
          sender.receiveStorageEvent();
          expect(state.getComposerDraft(draftId)?.prompt).toBe(caption + "!");
        } else {
          for (const prompt of ["Next", ""]) {
            state.setPrompt(draftId, prompt);
            sender.flush();
            editor.receiveStorageEvent();
          }
          expect(remote.getComposerDraft(draftId)?.prompt).toBe(caption);
        }
      }
      if (picture) remote.removeImage(draftId, photo.id);
      remote.setPrompt(draftId, "");
      changeAccess(editor, access);
      editor.flush();
      sender.receiveStorageEvent();
      expect.soft(state.getComposerDraft(draftId)).toMatchObject({
        prompt: "",
        images: [],
        runtimeMode: access,
      });
      expect.soft(state.getDraftSession(draftId)?.runtimeMode).toBe(access);
      if (append) {
        state.setInteractionMode(draftId, "plan");
        sender.flush();
        editor.receiveStorageEvent();
        const draft = remote.getComposerDraft(draftId)!;
        expect(draft).toMatchObject({ prompt: "", images: [], interactionMode: "plan" });
        remote.setPrompt(draftId, draft.prompt + " more");
        editor.flush();
        sender.receiveStorageEvent();
      }

      if (failed) {
        expect(sender.canRestore(draftId)).toBe(true);
        restore();
      }
      upload.resolve();
      await upload.promise;
      if (failed) {
        await state.syncPersistedAttachments(draftId, [original]);
      } else {
        // A fast thread creation can finish before the sender's next debounced save.
        state.markDraftThreadPromoting(draftId, reserved);
        sender.finalizePromotion(reserved);
      }
      sender.flush();
      await Promise.resolve();
      using reopened = await openDraftWindow(storage);
      for (const { store } of [sender, reopened]) {
        expect(store.getState().getComposerDraft(failed ? draftId : reserved)).toMatchObject({
          prompt: failed ? caption : append ? " more" : "",
          runtimeMode: access,
          images: failed ? [{ id: photo.id }] : [],
          persistedAttachments: failed ? [original] : [],
        });
        const session = store.getState().getDraftSession(draftId);
        if (failed) expect(session?.runtimeMode).toBe(access);
        else expect(session).toBeNull();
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
    { action: "erase here", caption: "Original ", expected: "Original new text" },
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
      await Promise.resolve();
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
});
