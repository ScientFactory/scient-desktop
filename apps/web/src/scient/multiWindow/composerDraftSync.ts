import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatInlineContextReference,
  inlineContextReferenceReplacement,
  removeInlineContextReference,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";
import type { StoreApi } from "zustand";

import type {
  ComposerImageAttachment,
  ComposerThreadDraftState,
  DraftThreadState,
  partializeComposerDraftStoreState,
} from "../../composerDraftStore";
import { fileContextReference, imageContextReference } from "../../lib/composerContextRecords";
import { isComposerDraftImageKey } from "../../lib/composerDraftImageStorage";
import { newThreadId, randomUUID } from "../../lib/utils";
import { resolveStorage, type StateStorage } from "../../lib/storage";
import { mergeDraftText, unsentText } from "./composerDraftText";
import { mergeWindowValue, parseStoredState, sameJson } from "./crossWindowMerge";

const KEYED_SECTIONS = [
  "draftsByThreadKey",
  "draftThreadsByThreadKey",
  "logicalProjectDraftThreadKeyByLogicalProjectKey",
] as const;
const WHOLE_SECTIONS = [
  "stickyModelSelectionByProvider",
  "stickyOptionsByModelByProvider",
  "stickyActiveProvider",
] as const;
type KeyedSection = (typeof KEYED_SECTIONS)[number];
type WholeSection = (typeof WHOLE_SECTIONS)[number];

type ComposerDraftPersistedSections = {
  readonly [Section in KeyedSection]: Readonly<Record<string, unknown>>;
} & { readonly [Section in WholeSection]?: unknown } & { recentSends?: Record<string, string> };

interface ComposerDraftMemorySections extends ComposerDraftPersistedSections {
  readonly draftsByThreadKey: Readonly<Record<string, ComposerThreadDraftState>>;
  readonly draftThreadsByThreadKey: Readonly<Record<string, DraftThreadState>>;
  readonly promotedDraftRedirects: Readonly<
    Record<string, NonNullable<DraftThreadState["promotedTo"]>>
  >;
  readonly sendingDraftsByThreadKey: Readonly<Record<string, ComposerThreadDraftState>>;
  readonly logicalProjectDraftThreadKeyByLogicalProjectKey: Readonly<Record<string, string>>;
}

type RefreshKeys = Partial<Record<KeyedSection, Set<string>>>;

type ComposerDraftSyncStore<S> = StoreApi<S> & {
  readonly persist: {
    readonly onFinishHydration: (listener: (state: S) => void) => () => void;
    readonly getOptions: () => {
      readonly merge?: ((persisted: unknown, current: S) => S) | undefined;
    };
  };
};

type Entries = Readonly<Record<string, unknown>>;

function entriesOf(value: unknown): Entries {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Entries)
    : {};
}

// A branch, its worktree and the machine hosting it are one choice. Compare
// the idle and persisted forms without counting defaults added by a mode edit.
function sessionWorkspace(session: Entries | DraftThreadState) {
  return {
    ...session,
    runtimeMode: undefined,
    interactionMode: undefined,
    promotedTo: undefined,
    workspaceExplicit: session.workspaceExplicit === true,
    loadBalancedEnvironmentId: session.loadBalancedEnvironmentId ?? null,
  };
}

function mergeIdleSession(local: Entries, idle: DraftThreadState, saved: Entries) {
  return {
    ...(sameJson(sessionWorkspace(local), sessionWorkspace(idle)) ? saved : local),
    runtimeMode: mergeWindowValue(local.runtimeMode, idle.runtimeMode, saved.runtimeMode),
    interactionMode: mergeWindowValue(
      local.interactionMode,
      idle.interactionMode,
      saved.interactionMode,
    ),
    promotedTo: mergeWindowValue(local.promotedTo, idle.promotedTo, saved.promotedTo),
  };
}

// The fields excluded by composerDraftContent. An absent setting also replaces its old value.
function draftSettings(value: unknown) {
  const draft = entriesOf(value);
  return {
    modelSelectionByProvider: draft.modelSelectionByProvider,
    activeProvider: draft.activeProvider,
    modelSelectionExplicit: draft.modelSelectionExplicit,
    runtimeMode: draft.runtimeMode,
    interactionMode: draft.interactionMode,
  };
}

// A model release can remove a settings-only row. Compare the actual content,
// including whitespace, with the same defaults as an empty composer.
function sameMessage(previous: Entries, draft: Entries) {
  const empty = { prompt: "", attachments: [] };
  return sameJson({ ...empty, ...previous, ...draftSettings(draft) }, { ...empty, ...draft });
}

// Modes and model picks change independently. A late release or inherited
// default must not undo a newer pick made in another window.
function mergeDraftSettings(own: unknown, previous: unknown, saved: unknown) {
  const { runtimeMode, interactionMode, ...model } = draftSettings(own);
  const {
    runtimeMode: oldRuntime,
    interactionMode: oldInteraction,
    ...oldModel
  } = draftSettings(previous);
  const {
    runtimeMode: savedRuntime,
    interactionMode: savedInteraction,
    ...savedModel
  } = draftSettings(saved);
  const keepPick =
    sameJson(model, oldModel) ||
    (!sameJson(savedModel, oldModel) &&
      (!model.activeProvider ||
        (!model.modelSelectionExplicit && savedModel.modelSelectionExplicit)));
  return {
    ...(keepPick ? savedModel : model),
    runtimeMode: runtimeMode === oldRuntime ? savedRuntime : runtimeMode,
    interactionMode: interactionMode === oldInteraction ? savedInteraction : interactionMode,
  };
}

function hasSettings(settings: Entries | undefined) {
  return settings !== undefined && Object.values(settings).some((value) => value !== undefined);
}

function missingImage(attachment: unknown): boolean {
  return isComposerDraftImageKey(entriesOf(attachment).dataUrl);
}

function draftImages(draft: Entries): unknown[] {
  return Array.isArray(draft.attachments) ? draft.attachments : [];
}

function draftFiles(draft: Entries): unknown[] {
  return Array.isArray(draft.files) ? draft.files : [];
}

// Apply only local edits to the saved list. A picture replacement supplies new
// bytes. A file upload only fills in the marker it started from, so it cannot
// undo another window's removal or replace its newer upload.
function mergeAttachments(
  kind: "image" | "file",
  local: unknown[],
  seen: unknown[],
  saved: unknown[],
) {
  if (sameJson(local, seen)) return saved;
  // An earlier image may finish encoding last. When nothing else changed on disk,
  // keep the order the composer saved, including newly encoded images.
  if (sameJson(saved, seen) && (kind === "file" || !local.some(missingImage))) return local;
  const byId = (items: unknown[]) => new Map(items.map((item) => [entriesOf(item).id, item]));
  const merged = byId(saved);
  const edits = byId(local);
  for (const item of seen) {
    const id = entriesOf(item).id;
    if (!edits.has(id)) merged.delete(id);
    else if (sameJson(edits.get(id), item) || (kind === "file" && !sameJson(merged.get(id), item)))
      edits.delete(id);
  }
  for (const [id, item] of edits) {
    if (kind === "file" || !missingImage(item)) merged.set(id, item);
  }
  return [...merged.values()];
}

const contextFields = {
  terminalContexts: "terminal",
  previewAnnotations: "preview-annotation",
  reviewComments: "review-comment",
  threadContexts: "thread",
  environmentContexts: "environment",
} as const;

// Keep each inline reference and its payload together. A field absent from
// the merged result must also remove that field from the chosen message.
function mergeContexts(local: Entries, previous: Entries, saved: Entries) {
  const fields: Record<string, unknown> = {};
  const removed = new Set<string>();
  for (const [field, kind] of Object.entries(contextFields)) {
    if (!local[field] && !previous[field] && !saved[field]) continue;
    function byId(draft: Entries) {
      const items = draft[field];
      const records = new Map<string, unknown>();
      for (const item of Array.isArray(items) ? items : []) {
        const { id, contextId } = entriesOf(item);
        if (typeof contextId === "string") records.set(contextId, item);
        else if (typeof id === "string") records.set(toKindScopedComposerContextId(kind, id), item);
      }
      return records;
    }
    const before = byId(previous);
    const mine = byId(local);
    const merged = byId(saved);
    for (const id of new Set([...before.keys(), ...mine.keys()])) {
      const item = mergeWindowValue(mine.get(id), before.get(id), merged.get(id));
      if (item) merged.set(id, item);
      else {
        merged.delete(id);
        removed.add(id);
      }
    }
    fields[field] = merged.size ? [...merged.values()] : undefined;
  }
  const reply = mergeWindowValue(local.replyTo, previous.replyTo, saved.replyTo);
  fields.replyTo = reply;
  for (const source of [previous, local, saved]) {
    const id = entriesOf(source.replyTo).contextId;
    if (typeof id === "string" && id !== entriesOf(reply).contextId) removed.add(id);
  }
  const clean = (text: string) => {
    for (const id of removed) text = removeInlineContextReference(text, id).prompt;
    return text;
  };
  return { fields, clean };
}

function withoutRemovedFiles(draft: Entries, files: unknown[]) {
  let prompt = typeof draft.prompt === "string" ? draft.prompt : "";
  for (const file of draftFiles(draft)) {
    const id = entriesOf(file).id;
    if (typeof id === "string" && !files.some((item) => entriesOf(item).id === id)) {
      prompt = removeInlineContextReference(
        prompt,
        toKindScopedComposerContextId("file", id),
      ).prompt;
    }
  }
  return prompt;
}

// Replay insertions in prompt order, since the caret can move between attachments.
// Removing references instead would trim whitespace, including typed newlines.
function promptBeforeAttachments(draft: ComposerThreadDraftState, previous: Entries) {
  const { prompt } = draft;
  const original = typeof previous.prompt === "string" ? previous.prompt : "";
  if (prompt === original) return original;
  // Use the live attachments because an image reference can precede its saved bytes.
  // Match literal insertions too, since Markdown skips references inside closed fences.
  const references = [
    ...draft.files.map(fileContextReference),
    ...draft.images.map(imageContextReference),
  ];
  const insertions = references
    .flatMap((reference) => {
      const text = formatInlineContextReference(reference);
      const start = prompt.indexOf(text);
      if (start < 0 || original.includes(text)) return [];
      return [{ reference, start, end: start + text.length }];
    })
    .sort((a, b) => a.start - b.start);
  if (!insertions.length) return prompt;
  let replay = original;
  let first = 0;
  for (const [index, { end }] of insertions.entries()) {
    // A batch replaces at most one space at the caret, regardless of attachment count.
    const next = insertions[index + 1];
    if (next?.start === end + 1) continue;
    const start = insertions[first]!.start;
    const batch = insertions.slice(first, index + 1).map(({ reference }) => reference);
    first = index + 1;
    const insert = (caret: number) => {
      const edit = inlineContextReferenceReplacement(replay, { start: caret, end: caret }, batch);
      return replay.slice(0, edit.start) + edit.text + replay.slice(edit.end);
    };
    // The editor can add one leading separator. Check the text up to the
    // next possible caret to distinguish insertion before a space from after it.
    const at = insert(start);
    replay = at.startsWith(next ? prompt.slice(0, next.start - 1) : prompt)
      ? at
      : insert(start - 1);
    // Removing a later file also drops the final reference's separator.
    if (end === prompt.length && replay === prompt + " ") return original;
  }
  return replay === prompt ? original : prompt;
}

function retainsIds(current: unknown, previous: unknown): boolean {
  if (previous === undefined) return true;
  return (
    Array.isArray(previous) &&
    Array.isArray(current) &&
    previous.every((item) => current.some((next) => entriesOf(next).id === entriesOf(item).id))
  );
}

function listsImage(draft: unknown, image: ComposerImageAttachment): boolean {
  return retainsIds(entriesOf(draft).attachments, [image]);
}

type PersistedDraft = ReturnType<
  typeof partializeComposerDraftStoreState
>["draftsByThreadKey"][string];

function withoutPictures<T extends Entries>(draft: T, removed: unknown[]) {
  const ids = new Set(removed.map((image) => entriesOf(image).id));
  let prompt = typeof draft.prompt === "string" ? draft.prompt : "";
  for (const id of ids) {
    if (typeof id !== "string") continue;
    prompt = removeInlineContextReference(
      prompt,
      toKindScopedComposerContextId("image", id),
    ).prompt;
  }
  const attachments = draftImages(draft).filter((image) => !ids.has(entriesOf(image).id));
  return { ...draft, prompt, attachments };
}

function pendingImages(live: ComposerThreadDraftState | undefined) {
  return new Set(
    live?.images
      .filter(({ id }) => !live.persistedAttachments.some((image) => image.id === id))
      .map(({ id }) => id),
  );
}

// The destination can already hold this edit before the source session closes.
// Compare a missing picture with its fallback only while that picture is encoding.
function alreadyMoved(
  edit: PersistedDraft,
  moved: PersistedDraft | undefined,
  live: ComposerThreadDraftState | undefined,
) {
  if (!moved) return false;
  const pending = pendingImages(live);
  const attachments = edit.attachments.map((image) =>
    missingImage(image) && pending.has(image.id)
      ? (moved.attachments.find(({ id }) => id === image.id) ?? image)
      : image,
  );
  return sameMessage({ ...edit, attachments }, moved);
}

/** Discard releases the old uploads. Keep new attachments and remove references to the old ones. */
function editAfterDiscard(
  draft: PersistedDraft,
  previous: Entries,
  pending: ReadonlySet<string>,
  {
    explicit = false,
    keepPendingFiles = true,
    sent = false,
  }: {
    explicit?: boolean;
    keepPendingFiles?: boolean;
    sent?: boolean;
  },
): PersistedDraft | null {
  let prompt = draft.prompt;
  let original = typeof previous.prompt === "string" ? previous.prompt : "";
  function oldValues(items: unknown, field: string) {
    const values = new Map<string, unknown>();
    for (const item of Array.isArray(items) ? items : []) {
      const entry = entriesOf(item);
      if (typeof entry.id === "string") values.set(entry.id, entry[field]);
    }
    return values;
  }
  const oldFiles = oldValues(previous.files, "attachmentId");
  // The sending window still owns the picture files if it needs to retry.
  const oldImages = oldValues(explicit ? undefined : previous.attachments, "dataUrl");
  // Replacement keeps the id. While encoding, partialize may still borrow the old bytes.
  for (const { id, dataUrl } of draft.attachments) {
    if (oldImages.get(id) !== dataUrl) oldImages.delete(id);
  }
  for (const id of pending) oldImages.delete(id);
  let addedFile = false;
  for (const { id, attachmentId } of draft.files ?? []) {
    // Completing a pending upload is not an edit. Keep it beside new text,
    // but only a new or replaced file can undo a discard on its own.
    const oldId = oldFiles.get(id);
    if (!oldFiles.has(id) || (oldId && oldId !== attachmentId)) addedFile = true;
    if (
      keepPendingFiles ? !oldId || oldId !== attachmentId : attachmentId && oldId !== attachmentId
    )
      oldFiles.delete(id);
  }
  for (const [kind, released] of [
    ["file", oldFiles],
    ["image", oldImages],
  ] as const) {
    for (const id of released.keys()) {
      const contextId = toKindScopedComposerContextId(kind, id);
      prompt = removeInlineContextReference(prompt, contextId).prompt;
      original = removeInlineContextReference(original, contextId).prompt;
    }
  }
  const { files, ...rest } = draft;
  const addedFiles = files?.filter(({ id }) => !oldFiles.has(id));
  const attachments = draft.attachments.filter(({ id }) => !oldImages.has(id) && !pending.has(id));
  // A model change or a cleared composer must not bring back the previous message.
  const contexts = sent && !explicit ? mergeContexts(draft, previous, {}) : null;
  if (contexts) {
    prompt = contexts.clean(prompt);
    original = contexts.clean(original);
  }
  const changedContext = [...Object.keys(contextFields), "replyTo"].some(
    (field) => entriesOf(draft)[field] && !sameJson(entriesOf(draft)[field], previous[field]),
  );
  const changedText = prompt.trim().length > 0 && prompt !== original;
  const addedAttachment = addedFile || attachments.length || pending.size;
  if (!explicit && !changedText && !changedContext && !addedAttachment) return null;
  if (sent && addedAttachment && !explicit) prompt = unsentText(original, prompt);
  return {
    ...rest,
    ...contexts?.fields,
    prompt,
    attachments,
    ...(addedFiles?.length ? { files: addedFiles } : {}),
  };
}

function revokeBlobUrl(url: string): void {
  if (url.startsWith("blob:") && typeof URL !== "undefined") URL.revokeObjectURL(url);
}

/** Keeps this window's in-memory attachment objects for entries another window still has. */
function reconcileRemoteComposerDraft(
  previous: ComposerThreadDraftState | undefined,
  hydrated: ComposerThreadDraftState | undefined,
  keepPending: (image: ComposerImageAttachment) => boolean,
  emptyDraft: () => ComposerThreadDraftState,
): ComposerThreadDraftState | undefined {
  // Editing an image replaces its bytes without changing its id. An image without
  // local bytes is still encoding or over quota. Keep its File and leave its cache
  // entry empty so the encoder cannot reuse the old bytes.
  const nextBytes = new Map(hydrated?.persistedAttachments.map(({ id, dataUrl }) => [id, dataUrl]));
  const previousBytes = new Map(
    previous?.persistedAttachments.map(({ id, dataUrl }) => [id, dataUrl]),
  );
  const pending = new Set<string>();
  const previousImages = new Map<string, ComposerImageAttachment>();
  for (const image of previous?.images ?? []) {
    const bytes = previousBytes.get(image.id);
    if (bytes === undefined ? keepPending(image) : bytes === nextBytes.get(image.id)) {
      if (bytes === undefined) pending.add(image.id);
      previousImages.set(image.id, image);
    } else {
      revokeBlobUrl(image.previewUrl);
    }
  }
  if (!previous) return hydrated;
  // Hydration omits picture-only drafts until the separate bytes arrive.
  const next = hydrated ?? (pending.size ? emptyDraft() : undefined);
  if (!next) return undefined;
  const previousFiles = new Map(previous.files.map((file) => [file.id, file]));
  return {
    ...next,
    images: [
      ...next.images.map((image) => previousImages.get(image.id) ?? image),
      ...previous.images.filter(({ id }) => pending.has(id) && !nextBytes.has(id)),
    ],
    persistedAttachments: next.persistedAttachments.filter(({ id }) => !pending.has(id)),
    nonPersistedImageIds: previous.nonPersistedImageIds.filter((id) => pending.has(id)),
    files: next.files.map((file) => {
      const local = previousFiles.get(file.id)?.file;
      return local && !file.file ? { ...file, file: local } : file;
    }),
  };
}

/**
 * App windows share one localStorage but each holds its own draft store. Writes merge
 * per entry: entries this window changed since it last synced take its value, all
 * others keep what storage holds. Other windows' writes are applied to entries this
 * window has not changed, so an entry being edited here is never replaced.
 */
export function createComposerDraftCrossWindowSync<
  P extends ComposerDraftPersistedSections,
>(options: {
  readonly storage: Partial<StateStorage> | null | undefined;
  readonly key: string;
  readonly version: number;
  readonly saveFallback: () => void;
  readonly clearedKeys: Set<string>;
  readonly emptyDraft: () => ComposerThreadDraftState;
  readonly hasLiveContent: (draft: ComposerThreadDraftState | undefined) => boolean;
  readonly hasContent: (draft: P["draftsByThreadKey"][string]) => boolean;
  /** Restore image references before comparing drafts, and commit image bytes with the main key. */
  readonly restore: (state: P) => ReadonlySet<string>;
  readonly write: (name: string, text: string) => void;
}) {
  // Unwrapped, unlike resolveStorage: a failed read must reach mergeForWrite, and the
  // caller's storage adapter handles failed writes.
  const baseStorage: StateStorage =
    typeof options.storage?.getItem === "function" &&
    typeof options.storage.setItem === "function" &&
    typeof options.storage.removeItem === "function"
      ? (options.storage as StateStorage)
      : resolveStorage(options.storage);
  // A send and an erase both leave an empty row. Carry a bounded history of
  // opaque send IDs in the same write so a delayed editor can tell them apart.
  const sends = new Map<string, string>();
  const seenSends = new Map<string, string>();
  function sentElsewhere(key: string, stored: P) {
    const id = stored.recentSends?.[key];
    if (typeof id !== "string" || seenSends.get(key) === id) return false;
    return id.startsWith("upload:") ? ("upload" as const) : ("sent" as const);
  }
  const dirty = Object.fromEntries(
    KEYED_SECTIONS.map((section) => [section, new Set<string>()]),
  ) as Record<KeyedSection, Set<string>>;
  // Hydration cleanup and upload release only remove the version this window saw.
  const deleteIfUnchanged = Object.fromEntries(
    KEYED_SECTIONS.map((section) => [section, new Set<string>()]),
  ) as Record<KeyedSection, Set<string>>;
  const dirtyWhole = new Set<WholeSection>();
  // The persisted value each untouched entry in memory reflects.
  const synced = Object.fromEntries(
    KEYED_SECTIONS.map((section) => [section, new Map<string, unknown>()]),
  ) as Record<KeyedSection, Map<string, unknown>>;
  const syncedWhole = new Map<WholeSection, unknown>();
  // Hydration skips missing bytes, but may keep a pending local replacement in a
  // different position. Track the list this window actually held at the last sync.
  const syncedImages = new Map<string, unknown[]>();
  const refreshingSessions = new Set<string>();
  // Empty, unmapped sessions stay open without a persisted baseline. Remember
  // their workspace and settings on the first edit in case another window refills one.
  const idleSessions = new Map<string, { session: DraftThreadState; settings: Entries }>();
  // A reply can be visible before its sent attachments are removed from storage.
  // Keep the raw reply for the first local edit. Only thread replies need the sent
  // version for cleanup. Promotion can remove a draft session before upload release.
  const adoptedReplies = new Map<
    string,
    { reply: Entries; sent: Entries | null; active: boolean }
  >();
  // Partialize can drop an entry without its memory reference changing (an open preview closed).
  let lastOurs: P | null = null;
  // Until the editor adopts the cleaned draft, another keystroke or a failed
  // send can reserialize the original snapshot, including its released uploads.
  const discarded = new Map<string, Entries>();
  // Discard releases the files in the editor's message. A new reply replaces
  // the upload there only once the sender saves it.
  const uploads = new Map<
    string,
    {
      files: unknown[];
      removedFiles: Set<unknown>;
      status: "upload" | "typing" | "reply";
      erased: boolean;
    }
  >();
  let pullFromStorage:
    | ((only?: RefreshKeys, stored?: P | null, recovering?: boolean) => void)
    | undefined;
  let hydrationState: P | null = null;
  let missingImages: ReadonlySet<string> = new Set();
  let lastSeen: { raw: string; state: P | null } | null = null;
  let pendingWrite: {
    ours: P;
    merged: P;
    mode: "full" | "merge" | "unchanged";
    dirty: Record<KeyedSection, string[]>;
    dirtyWhole: WholeSection[];
    promotedBaselines: Map<string, unknown>;
    savingFallback: (key: string) => boolean;
    sending: ComposerDraftMemorySections["sendingDraftsByThreadKey"];
  } | null = null;

  // The image reads are part of hydration. Reading them a second time can see a picture
  // that was unavailable on the first read and mistake its absence in memory for a deletion.
  function restoreHydration(raw: string, parsed: { state: P; version?: number } | null) {
    if (!parsed?.state) return new Set<string>();
    const missing = options.restore(parsed.state);
    if (parsed.version === options.version) {
      hydrationState = parsed.state;
      lastSeen = { raw, state: hydrationState };
      missingImages = missing;
    }
    return missing;
  }

  function parseStored(raw: unknown): P | null {
    if (typeof raw !== "string") return null;
    if (lastSeen?.raw === raw) return lastSeen.state;
    const state = parseStoredState(raw, options.version) as P | null;
    missingImages = state ? options.restore(state) : new Set();
    lastSeen = { raw, state };
    return state;
  }

  /** Throws when storage cannot be read. */
  function readStoredOrThrow(): P | null {
    return parseStored(baseStorage.getItem(options.key));
  }

  function readStored(): P | null {
    try {
      return readStoredOrThrow();
    } catch {
      return null;
    }
  }

  function markThreadKey(threadKey: string | undefined): void {
    if (threadKey === undefined) return;
    for (const section of ["draftsByThreadKey", "draftThreadsByThreadKey"] as const) {
      dirty[section].add(threadKey);
      deleteIfUnchanged[section].delete(threadKey);
    }
  }

  function clearSyncState(): void {
    for (const section of KEYED_SECTIONS) {
      dirty[section].clear();
      deleteIfUnchanged[section].clear();
      synced[section].clear();
    }
    discarded.clear();
    uploads.clear();
    dirtyWhole.clear();
    syncedWhole.clear();
    syncedImages.clear();
    refreshingSessions.clear();
    idleSessions.clear();
    adoptedReplies.clear();
  }

  function recordSync(section: KeyedSection, key: string, entries: Entries, ours: P): void {
    if (section === "draftThreadsByThreadKey") idleSessions.delete(key);
    if (Object.hasOwn(entries, key)) synced[section].set(key, entries[key]);
    else synced[section].delete(key);
    if (section === "draftsByThreadKey") {
      refreshingSessions.delete(key);
      adoptedReplies.delete(key);
      const images = draftImages(entriesOf(ours.draftsByThreadKey[key]));
      if (images.length) syncedImages.set(key, images);
      else syncedImages.delete(key);
    }
  }

  function recordAdoptedReply(key: string, reply: Entries) {
    synced.draftsByThreadKey.set(key, reply);
    syncedImages.set(
      key,
      draftImages(reply).filter((image) => !missingImage(image)),
    );
  }

  function shouldKeepDraftSession(
    key: string,
    stored = hydrationState,
    appliedDraftKeys?: ReadonlySet<string>,
  ) {
    if (options.clearedKeys.has(key)) return false;
    const incoming = draftImages(entriesOf(stored?.draftsByThreadKey?.[key]));
    // An empty editor just hydrated from a picture list is waiting for its bytes.
    if (hydrationState || appliedDraftKeys?.has(key)) return incoming.length > 0;
    if (refreshingSessions.has(key)) return true;

    // Until then, an incoming save must neither revive an idle session nor
    // retire one waiting for pictures. Either would look like a local edit.
    if (
      lastOurs &&
      !dirty.draftThreadsByThreadKey.has(key) &&
      !Object.hasOwn(lastOurs.draftThreadsByThreadKey, key)
    )
      return false;
    // An edit to a refilled session needs both rows for the merge, even for text alone.
    if (idleSessions.has(key) && stored?.draftThreadsByThreadKey?.[key]) return true;
    const seen = syncedImages.get(key) ?? [];
    const previous = entriesOf(synced.draftsByThreadKey.get(key));
    if (!retainsIds(seen, incoming) || !retainsIds(seen, draftImages(previous))) return true;

    // A settings-only save can retire the last missing picture before we adopt the promotion.
    const session = stored?.draftThreadsByThreadKey?.[key];
    if (entriesOf(session).promotedTo) return !!lastOurs?.draftThreadsByThreadKey[key];

    // Removing the last picture can empty this editor while another window
    // adds text or a file. Keep both rows for the normal three-way merge.
    const saved = entriesOf(stored?.draftsByThreadKey?.[key]);
    return (
      seen.length > 0 &&
      !!session &&
      !hasContent(withoutPictures(previous, seen)) &&
      hasContent(withoutPictures(saved, seen))
    );
  }

  function takeBaseline(ours: P): void {
    clearSyncState();
    const stored = hydrationState;
    seenSends.clear();
    sends.clear();
    for (const [key, id] of Object.entries(stored?.recentSends ?? {})) seenSends.set(key, id);
    hydrationState = null;
    for (const section of KEYED_SECTIONS) {
      const own = entriesOf(ours[section]);
      const persisted = entriesOf(stored?.[section]);
      for (const [key, value] of Object.entries(persisted)) {
        recordSync(section, key, persisted, ours);
        if (!Object.hasOwn(own, key)) {
          // An image-only draft may still be waiting for a separate storage event.
          const attachments = entriesOf(value).attachments;
          if (
            section === "draftsByThreadKey" &&
            Array.isArray(attachments) &&
            attachments.some(missingImage)
          ) {
            continue;
          }
          dirty[section].add(key);
          deleteIfUnchanged[section].add(key);
        }
      }
      for (const key of Object.keys(own)) {
        if (!stored || !Object.hasOwn(persisted, key)) dirty[section].add(key);
      }
    }
    for (const section of WHOLE_SECTIONS) syncedWhole.set(section, stored?.[section]);
    lastOurs = ours;
  }

  function locallyChangedKeys(ours: P, section: KeyedSection): string[] {
    const keys = new Set(dirty[section]);
    const own = entriesOf(ours[section]);
    const previous = entriesOf(lastOurs?.[section]);
    for (const key of new Set([...Object.keys(own), ...Object.keys(previous)])) {
      if (Object.hasOwn(own, key) !== Object.hasOwn(previous, key)) keys.add(key);
    }
    return [...keys];
  }

  function hasContent(
    value: unknown,
  ): value is Entries & { prompt: string; attachments: unknown[] } {
    const draft = entriesOf(value);
    return (
      typeof draft.prompt === "string" &&
      Array.isArray(draft.attachments) &&
      options.hasContent(value as P["draftsByThreadKey"][string])
    );
  }

  function onlySettingsChanged(previous: unknown, saved: unknown) {
    if (sameJson(previous, saved)) return false;
    // A setting may be the first saved entry while the first message is uploading.
    if (!hasContent(previous)) return !hasContent(saved);
    return sameJson({ ...previous, ...draftSettings(saved) }, saved);
  }

  function settingsAfterClear(key: string, saved: unknown) {
    return options.clearedKeys.has(key) &&
      onlySettingsChanged(synced.draftsByThreadKey.get(key), saved)
      ? draftSettings(saved)
      : null;
  }

  function isServerThread(key: string, state: ComposerDraftMemorySections) {
    return !synced.draftThreadsByThreadKey.has(key) && !state.draftThreadsByThreadKey[key];
  }

  function clearingReply(key: string, state: ComposerDraftMemorySections) {
    return (
      options.clearedKeys.has(key) &&
      isServerThread(key, state) &&
      (!options.hasLiveContent(state.draftsByThreadKey[key]) ||
        deleteIfUnchanged.draftsByThreadKey.has(key))
    );
  }

  // Another window can save the follow-up on the thread before our promotion flush.
  // Until then we saw it under the draft id. An empty thread has no message to compare.
  function sendBaseline(key: string, saved: unknown, state: ComposerDraftMemorySections) {
    const previous = synced.draftsByThreadKey.get(key);
    if (previous || !hasContent(saved)) return previous;
    for (const source of dirty.draftsByThreadKey) {
      const target = state.promotedDraftRedirects[source];
      if (target && scopedThreadKey(target) === key) return synced.draftsByThreadKey.get(source);
    }
  }

  function savedEdit(
    key: string,
    value: unknown,
    baseline = synced.draftsByThreadKey.get(key),
    trimSent = sends.has(key),
  ) {
    const saved = value as PersistedDraft | undefined;
    const session = synced.draftThreadsByThreadKey.has(key);
    // Undo in a thread can restore the sent text after we adopted its replacement.
    // In a project draft the same text can be a new edit to that replacement.
    const adopted = adoptedReplies.get(key);
    if (adopted?.sent && saved && sameMessage(adopted.sent, saved)) return null;
    const previous = entriesOf(baseline);
    // A recovered draft may still have the pending file in memory. A cleared
    // reply has already given it to the sender. Its saved stub is unusable.
    return hasContent(saved)
      ? editAfterDiscard(saved, previous, new Set(), { keepPendingFiles: session, sent: trimSent })
      : null;
  }

  // Erasing the last caption can leave only settings or no row at all. While the
  // session survives, the sender's choices still need to merge with that empty draft.
  function savedDraftAfterClear(key: string, stored: P) {
    const saved = stored.draftsByThreadKey?.[key];
    return options.clearedKeys.has(key) &&
      synced.draftThreadsByThreadKey.has(key) &&
      (hasContent(saved) || stored.draftThreadsByThreadKey?.[key])
      ? entriesOf(saved ?? { prompt: "", attachments: [] })
      : null;
  }

  function withLiveDraftSettings(
    key: string,
    live: ComposerThreadDraftState | undefined,
    saved: Entries,
  ) {
    // The fallback save may have skipped this draft, and release can omit an
    // empty unmapped session altogether. Compare live choices in persisted form.
    const hasModel =
      live &&
      (live.activeProvider !== null || Object.keys(live.modelSelectionByProvider).length > 0);
    const own = {
      ...draftSettings(hasModel ? live : undefined),
      runtimeMode: live?.runtimeMode ?? undefined,
      interactionMode: live?.interactionMode ?? undefined,
    };
    const settings = mergeDraftSettings(own, synced.draftsByThreadKey.get(key), saved);
    return sameJson(settings, draftSettings(saved)) ? saved : { ...saved, ...settings };
  }

  function rememberDiscard(key: string) {
    // A later discard can release the restored upload after discarding a reply.
    const upload = uploads.get(key);
    const previous = entriesOf(synced.draftsByThreadKey.get(key));
    const released = discarded.get(key) ?? previous;
    const files = new Set([
      ...draftFiles(released),
      ...(upload?.removedFiles ?? []),
      ...(upload?.files ?? []),
      ...draftFiles(previous),
    ]);
    discarded.set(key, files.size ? { ...released, files: [...files] } : released);
    // Saving the cleaned fallback starts tracking its caption again.
    if (upload) upload.erased = false;
  }

  function wasDiscarded(key: string, stored: P): boolean {
    return (
      synced.draftThreadsByThreadKey.has(key) &&
      !stored.draftThreadsByThreadKey?.[key] &&
      !hasContent(stored.draftsByThreadKey?.[key])
    );
  }

  function observeUploadErase(key: string, stored: P) {
    const upload = uploads.get(key);
    if (!upload || upload.status === "reply" || wasDiscarded(key, stored)) return;
    const saved = stored.draftsByThreadKey?.[key];
    // A later reply replaces the file list. Keep removals across that save,
    // but recognize a chip restored by undo in the other window. Our own
    // fallback writes already updated upload.files and don't count as undo.
    const files = draftFiles(entriesOf(saved));
    const previous = upload.files;
    for (const file of previous) {
      if (!retainsIds(files, [file])) upload.removedFiles.add(file);
    }
    for (const removed of upload.removedFiles) {
      if (retainsIds(files, [removed]) && !retainsIds(previous, [removed])) {
        upload.removedFiles.delete(removed);
      }
    }
    upload.files = files;
    if (hasContent(synced.draftsByThreadKey.get(key)) && !hasContent(saved)) {
      upload.erased = true;
    }
  }

  // After the first flush an upload is no longer dirty. A discard can still remove
  // its reload copy. Keep the session and snapshot together until the upload fallback is released.
  function protectSendingDrafts(state: ComposerDraftMemorySections, stored: P) {
    let restore = false;
    for (const key of Object.keys(state.sendingDraftsByThreadKey)) {
      if (state.draftThreadsByThreadKey[key] && wasDiscarded(key, stored)) {
        rememberDiscard(key);
        if (options.hasLiveContent(state.draftsByThreadKey[key])) continue;
        markThreadKey(key);
        restore = true;
      }
    }
    return restore;
  }

  function mergeDraft(
    key: string,
    own: unknown,
    baseline: unknown,
    stored: unknown,
    hasSession: boolean,
    live: ComposerThreadDraftState | undefined,
    remoteSend: ReturnType<typeof sentElsewhere>,
  ) {
    const draft = entriesOf(own);
    const adopted = adoptedReplies.get(key);
    const cleared = options.clearedKeys.has(key) && !adopted?.active;
    // A recovered project draft keeps its uploads. For a thread reply, compare
    // both saved versions without the sent attachments hidden from the editor.
    const sent = adopted?.active ? adopted.sent : null;
    function visibleDraft(value: unknown): Entries {
      if (!sent || (!draftFiles(sent).length && !draftImages(sent).length)) return entriesOf(value);
      // A picture added to an already adopted reply does not make that reply
      // a second send. Only repeat the cleanup applied on initial adoption.
      const trim =
        sends.has(key) &&
        (draftFiles(adopted?.reply ?? {}).length > 0 ||
          draftImages(adopted?.reply ?? {}).some(
            (image) => !retainsIds(draftImages(sent), [image]),
          ));
      return savedEdit(key, value, sent, trim) ?? draftSettings(value);
    }
    const previous = visibleDraft(baseline);
    const saved = visibleDraft(stored);
    const images = syncedImages.get(key) ?? [];
    // An empty thread has no row after a send. A vanished draft session,
    // however, is resolved separately by the discard and promotion paths.
    const settings =
      stored || hasSession || !synced.draftThreadsByThreadKey.has(key)
        ? mergeDraftSettings(draft, previous, saved)
        : undefined;
    // A picture removal alone must also respect a clear or completed send elsewhere.
    // Erasing a caption or adding a still-encoding picture is also a local edit.
    const local = draftImages(draft);
    const visible = { ...previous, attachments: images };
    const removed =
      cleared || (!hasContent(saved) && pendingImages(live).size)
        ? []
        : images.filter((image) => !retainsIds(local, [image]));
    if (
      settings &&
      (!cleared || !!draft.prompt) &&
      sameMessage(removed.length ? withoutPictures(visible, removed) : visible, draft)
    ) {
      const message = removed.length ? withoutPictures(saved, removed) : saved;
      if (!message.prompt && !hasContent(message) && !hasSettings(settings)) return undefined;
      return { prompt: "", attachments: [], ...message, ...settings };
    }
    const pending = pendingImages(live);
    // The first writer may already be composing the next message. Put the
    // unsent portion beside it, whichever window writes second.
    function followUp(first: Entries, second: Entries) {
      const contexts = mergeContexts(second, {}, first);
      const files = mergeAttachments("file", draftFiles(second), [], draftFiles(first));
      return {
        ...first,
        ...second,
        ...contexts.fields,
        ...settings,
        prompt: contexts.clean(
          mergeDraftText(
            "",
            typeof first.prompt === "string" ? first.prompt : "",
            typeof second.prompt === "string" ? second.prompt : "",
          ),
        ),
        attachments: mergeAttachments("image", draftImages(second), [], draftImages(first)),
        files: files.length ? files : undefined,
      };
    }
    if (remoteSend === "sent" && !cleared && own) {
      const remainder = editAfterDiscard(own as PersistedDraft, previous, pending, {
        keepPendingFiles: false,
        sent: true,
      });
      if (remainder) return followUp(saved, remainder);
    }
    // An unsaved erase can only retire the old text, never a concurrent rewrite.
    if (
      !cleared &&
      !draft.prompt &&
      previous.prompt !== saved.prompt &&
      saved.prompt &&
      !hasContent(draft)
    ) {
      return { ...withoutPictures(saved, removed), ...settings };
    }
    if (cleared && sends.has(key) && hasContent(draft) && hasContent(saved)) {
      const extra = savedEdit(key, stored, previous);
      if (extra) return followUp(extra, draft);
    }
    const savedImages = draftImages(saved);
    // Clearing removes unseen pictures too. Undo can put the old pictures back
    // before the write, in which case they are still subject to remote edits.
    const restored =
      cleared &&
      local.some((image) => images.some((seen) => entriesOf(seen).id === entriesOf(image).id));
    const attachments = mergeAttachments(
      "image",
      local,
      cleared && !restored ? savedImages : images,
      savedImages,
    );
    const localFiles = draftFiles(draft);
    const previousFiles = draftFiles(previous);
    const files = cleared
      ? localFiles
      : mergeAttachments("file", localFiles, previousFiles, draftFiles(saved));
    if (!hasContent(draft) && !files.length) {
      if (!attachments.length && !draft.prompt && !hasSettings(settings)) return own;
      return { prompt: "", ...draft, ...settings, attachments };
    }
    // An encoder or upload can finish while another window edits the message.
    // Keep that edit even when the other window also changed the file list.
    const lostUpload =
      localFiles.length > 0 && !files.length && !attachments.length && !pendingImages(live).size;
    const useSaved =
      !cleared &&
      (hasContent(saved) || lostUpload) &&
      retainsIds(draft.attachments, images) &&
      retainsIds(draft.files, previous.files) &&
      sameMessage(previous, {
        ...draft,
        // Keep the other window's text when only attachment references changed.
        prompt:
          saved.prompt === previous.prompt || !live
            ? draft.prompt
            : promptBeforeAttachments(live, previous),
        attachments: previous.attachments ?? [],
        files: previous.files,
      });
    if (useSaved && !stored) {
      return hasSettings(settings) ? { prompt: "", attachments: [], ...settings } : undefined;
    }
    const message = useSaved ? saved : draft;
    const contexts = cleared ? null : mergeContexts(draft, previous, saved);
    const concurrentRewrite = !cleared && !draft.prompt && saved.prompt !== previous.prompt;
    const localPrompt = withoutRemovedFiles(
      concurrentRewrite ? withoutPictures(saved, removed) : message,
      files,
    );
    const clean = (value: Entries) => withoutRemovedFiles(withoutPictures(value, removed), files);
    const prompt =
      useSaved || cleared || remoteSend || !saved.prompt || !localPrompt
        ? localPrompt
        : mergeDraftText(clean(previous), clean(saved), localPrompt);
    return {
      ...message,
      ...contexts?.fields,
      ...settings,
      prompt: contexts ? contexts.clean(prompt) : prompt,
      attachments,
      files: files.length ? files : undefined,
    };
  }

  /** Throws when storage cannot be read: a full write then could drop other windows' drafts. */
  function mergeForWrite(
    partialize: (baseline: P | null, stored: P | null) => P,
    savingFallback: (key: string) => boolean,
    state: ComposerDraftMemorySections,
  ): P {
    const stored = readStoredOrThrow();
    if (stored && pullFromStorage) {
      protectSendingDrafts(state, stored);
      // A pending local edit postponed adoption. The editor may have undone
      // an erase before this save, so check the current message.
      for (const key of uploads.keys()) observeUploadErase(key, stored);
    }
    const ours = partialize(lastOurs, stored);

    const recent = new Map(Object.entries(stored?.recentSends ?? {}));
    for (const [key, id] of sends) {
      recent.delete(key);
      recent.set(key, (savingFallback(key) ? "upload:" : "") + id);
    }
    if (recent.size) ours.recentSends = Object.fromEntries([...recent].slice(-128));
    if (!pullFromStorage) return ours;
    const snapshot = {
      dirty: Object.fromEntries(
        KEYED_SECTIONS.map((section) => [section, locallyChangedKeys(ours, section)]),
      ) as Record<KeyedSection, string[]>,
      dirtyWhole: [...dirtyWhole],
      promotedBaselines: new Map<string, unknown>(),
      savingFallback,
      sending: state.sendingDraftsByThreadKey,
    };
    if (!stored) {
      pendingWrite = { ours, merged: ours, mode: "full", ...snapshot };
      return ours;
    }
    // Keep a skipped fallback dirty until release. Neither a repeated event nor the
    // refresh for an unrelated undo should put the sending message back in the editor.
    snapshot.dirty.draftsByThreadKey = snapshot.dirty.draftsByThreadKey.filter((key) => {
      if (!savingFallback(key) || wasDiscarded(key, stored)) return true;
      const saved = entriesOf(stored.draftsByThreadKey)[key];
      if (uploads.get(key)?.erased && !hasContent(saved)) return true;
      const previous = sendBaseline(key, saved, state);
      if (sameJson(previous, saved) || onlySettingsChanged(previous, saved)) return true;
      // Committing the draft id retires its baseline even when we skip the thread.
      if (previous && !synced.draftsByThreadKey.has(key))
        snapshot.promotedBaselines.set(key, previous);
      return false;
    });
    const merged: Record<string, unknown> = { ...ours };
    for (const section of KEYED_SECTIONS) {
      const own = entriesOf(ours[section]);
      const savedEntries = entriesOf(stored[section]);
      const next: Record<string, unknown> = { ...savedEntries };
      for (const key of snapshot.dirty[section]) {
        const idle = stored.draftThreadsByThreadKey?.[key] ? idleSessions.get(key) : undefined;
        // Discarding an empty local session cannot remove settings from its unseen refill.
        if (idle && section === "draftsByThreadKey" && !state.draftThreadsByThreadKey[key])
          continue;
        if (idle && section === "draftThreadsByThreadKey") {
          if (own[key]) {
            next[key] = mergeIdleSession(entriesOf(own[key]), idle.session, entriesOf(next[key]));
          }
          continue;
        }
        // Clearing a reply retires only the message we saw. A settings change after
        // upload release can mark the row dirty again before the clear is saved.
        const reply =
          section === "draftsByThreadKey" && clearingReply(key, state) && !savingFallback(key);
        const previous = reply
          ? sendBaseline(key, next[key], state)
          : section === "draftsByThreadKey" && idle
            ? idle.settings
            : synced[section].get(key);
        // An undo is unedited. Cleanup yields to a newer save even when model settings remain.
        if (sameJson(own[key], previous)) continue;
        if (
          (reply || deleteIfUnchanged[section].has(key)) &&
          (!sameJson(next[key], previous) || (reply && adoptedReplies.has(key)))
        ) {
          if (section !== "draftsByThreadKey") continue;
          const draft = savedDraftAfterClear(key, stored);
          const edit = reply || draft ? savedEdit(key, next[key], previous) : null;
          if (draft && edit) {
            // Keep the other editor's full draft, including its uploads.
            next[key] = withLiveDraftSettings(
              key,
              state.draftsByThreadKey[key],
              sends.has(key) ? edit : draft,
            );
            continue;
          }
          const settings =
            reply || draft
              ? mergeDraftSettings(own[key], previous, next[key])
              : settingsAfterClear(key, next[key]);
          if (!settings) continue;
          if (edit) {
            next[key] = { ...edit, ...settings };
          } else if (hasSettings(settings)) {
            next[key] = { prompt: "", attachments: [], ...settings };
          } else {
            delete next[key];
          }
          continue;
        }
        const local = Object.hasOwn(own, key) ? own[key] : undefined;
        // A project move unlinks the old session only, never its replacement.
        if (
          section === "logicalProjectDraftThreadKeyByLogicalProjectKey" &&
          local === undefined &&
          next[key] !== previous
        )
          continue;
        // Removing a session also retires its draft, unlike releasing a model pick.
        const sessionRemoved =
          synced.draftThreadsByThreadKey.has(key) &&
          !Object.hasOwn(ours.draftThreadsByThreadKey, key);
        const value =
          section === "draftsByThreadKey" && (local !== undefined || !sessionRemoved)
            ? mergeDraft(
                key,
                local,
                previous,
                next[key],
                !!stored.draftThreadsByThreadKey?.[key],
                savingFallback(key)
                  ? state.sendingDraftsByThreadKey[key]
                  : state.draftsByThreadKey[key],
                sentElsewhere(key, stored),
              )
            : local;
        if (value === undefined) delete next[key];
        else next[key] = value;
      }
      merged[section] = next;
    }
    // Check storage itself. A local mode change can have put the session back in the merge.
    const sessions = merged.draftThreadsByThreadKey as Record<string, unknown>;
    const drafts = merged.draftsByThreadKey as Record<string, PersistedDraft>;
    const mappings = merged.logicalProjectDraftThreadKeyByLogicalProjectKey as Record<
      string,
      string
    >;
    for (const key of snapshot.dirty.draftsByThreadKey) {
      const session = ours.draftThreadsByThreadKey[key];
      const local = state.draftThreadsByThreadKey[key];
      if (!synced.draftThreadsByThreadKey.has(key) || deleteIfUnchanged.draftsByThreadKey.has(key))
        continue;
      const remote = stored.draftThreadsByThreadKey?.[key];
      const saved = stored.draftsByThreadKey?.[key] as PersistedDraft | undefined;
      const redirect = state.promotedDraftRedirects[key];
      const previousTarget = entriesOf(synced.draftThreadsByThreadKey.get(key)).promotedTo;
      const wasPromoting = !!previousTarget;
      // Finalization moved our edits to the thread. The other window can still
      // save settings under the draft id, or clear the follow-up under either key.
      if (!local && redirect && (!previousTarget || sameJson(previousTarget, redirect))) {
        const destination = scopedThreadKey(redirect);
        const moved = drafts[destination] ?? { prompt: "", attachments: [] };
        const previous = synced.draftsByThreadKey.get(key);
        const thread = stored.draftsByThreadKey?.[destination] as PersistedDraft | undefined;
        const seenThread = synced.draftsByThreadKey.has(destination);
        const onDraft = sameJson(entriesOf(remote).promotedTo, redirect) && !thread && !seenThread;
        const latest = onDraft ? saved : thread;
        const empty = !latest?.prompt && !hasContent(latest);
        if (
          (onDraft || (!remote && !saved)) &&
          !sameJson(previous, latest) &&
          (empty || sameMessage(entriesOf(previous), entriesOf(latest)))
        ) {
          const destinationDirty = snapshot.dirty.draftsByThreadKey.includes(destination);
          // A skipped upload fallback bypassed the thread merge above. Keep the
          // saved message, but compare our picks with the last settings we saw.
          const skippedFallback = !destinationDirty && savingFallback(destination);
          const settings =
            seenThread && !skippedFallback
              ? draftSettings(moved)
              : mergeDraftSettings(
                  skippedFallback ? ours.draftsByThreadKey[destination] : moved,
                  seenThread ? synced.draftsByThreadKey.get(destination) : previous,
                  latest,
                );
          // Only retire the unchanged message. A new edit or pending upload is local work.
          const live = state.draftsByThreadKey[destination];
          const cleared =
            empty &&
            hasContent(previous) &&
            sameMessage(previous, moved) &&
            !options.clearedKeys.has(destination) &&
            !snapshot.sending[destination] &&
            !pendingImages(live).size &&
            !live?.files.some((file) => file.file && !file.uploadedAttachmentId);
          const content = cleared ? { prompt: "", attachments: [] } : moved;
          if (content.prompt || hasContent(content) || hasSettings(settings)) {
            drafts[destination] = { ...content, ...settings } as PersistedDraft;
          } else delete drafts[destination];
          delete drafts[key];
          // An empty composer had no destination row to mark for refresh.
          if (!destinationDirty) {
            snapshot.dirty.draftsByThreadKey.push(destination);
          }
        }
      }
      // The other editor may have flushed between discard or finalization and our write.
      // A changed follow-up keeps its uploads. A model change alone cannot
      // bring back a follow-up that was already sent.
      if (
        !local &&
        (options.clearedKeys.has(key) || redirect) &&
        remote &&
        hasContent(saved) &&
        !sameMessage(entriesOf(synced.draftsByThreadKey.get(key)), saved)
      ) {
        const edit = options.clearedKeys.has(key) ? savedEdit(key, saved) : saved;
        const destination = redirect && scopedThreadKey(redirect);
        const moved = destination ? drafts[destination] : undefined;
        if (
          edit &&
          !(destination && alreadyMoved(edit, moved, state.draftsByThreadKey[destination]))
        ) {
          drafts[key] = edit;
          sessions[key] = remote;
          // Until the editor moves the follow-up, keep both windows' choices on it.
          // A settings-only copy on the thread would mask later draft edits.
          if (
            destination &&
            moved &&
            sameMessage({}, moved) &&
            sameJson(previousTarget, redirect) &&
            sameJson(entriesOf(remote).promotedTo, redirect) &&
            !stored.draftsByThreadKey?.[destination] &&
            !synced.draftsByThreadKey.has(destination)
          ) {
            const settings = mergeDraftSettings(moved, synced.draftsByThreadKey.get(key), edit);
            drafts[key] = { ...edit, ...settings } as PersistedDraft;
            delete drafts[destination];
          }
        } else if (destination) {
          delete drafts[key];
        }
      }
      if (!session || !local) continue;
      const promoting = entriesOf(remote).promotedTo && !wasPromoting;
      if (promoting) {
        sessions[key] = remote;
      }
      const removed =
        (!remote || (promoting && !entriesOf(session).promotedTo)) && !hasContent(saved);
      // Once recovered, clean the merged draft so a completed encoding keeps remote edits.
      const draft = removed
        ? (ours.draftsByThreadKey[key] as PersistedDraft | undefined)
        : drafts[key];
      if (!removed && !(draft && discarded.has(key))) continue;

      const live = state.draftsByThreadKey[key];
      const pending = pendingImages(live);
      const previous = discarded.get(key) ?? entriesOf(synced.draftsByThreadKey.get(key));
      // A send (including a failed send put back before debounce) is intentional
      // even if its text is identical to the discarded draft.
      const explicit = !!snapshot.sending[key] || discarded.has(key);
      const pendingFile = live?.files.some((file) => file.file && !file.uploadedAttachmentId);
      const keepFollowUp = explicit || pending.size || pendingFile;
      const edit =
        wasPromoting && removed && hasContent(draft)
          ? keepFollowUp || !sameMessage(previous, draft)
            ? draft
            : null
          : draft &&
            editAfterDiscard(draft, previous, pending, {
              explicit,
              sent: !!sentElsewhere(key, stored),
            });
      if (edit && (snapshot.sending[key] || !sameJson(edit, draft))) discarded.set(key, previous);
      const content = edit ?? saved;
      if (promoting && removed && (saved || !edit)) {
        // The sender may have saved new settings before the editor saw the send.
        const settings = mergeDraftSettings(draft, previous, saved);
        if (content || hasSettings(settings)) {
          drafts[key] = {
            ...(content ?? { prompt: "", attachments: [] }),
            ...settings,
          } as PersistedDraft;
        } else delete drafts[key];
      } else if (content) {
        drafts[key] = content;
      } else {
        delete drafts[key];
      }
      if (!removed) continue;
      // A saved follow-up belongs to the server thread. Restoring its old session would
      // promote the late edit over that follow-up when the server shell arrives.
      if (!promoting) {
        const target = local.promotedTo ?? scopeThreadRef(local.environmentId, local.threadId);
        const destination = scopedThreadKey(target);
        const followUp = drafts[destination];
        const occupied = hasContent(followUp);
        // An editor still waiting for its shell can save the same follow-up again.
        // Pending bytes are not represented by the persisted snapshot.
        if (local.promotedTo && occupied && edit && !keepFollowUp && sameMessage(edit, followUp)) {
          delete drafts[key];
          delete sessions[key];
        } else if (edit || pending.size || savingFallback(key)) {
          sessions[key] = occupied
            ? {
                ...session,
                threadId: newThreadId(),
                promotedTo: null,
                createdAt: new Date().toISOString(),
              }
            : session;
        } else delete sessions[key];

        // The other window can save the thread before its shell reaches us.
        // With neither signal the session may simply have been discarded.
        const moved = local.promotedTo || stored.draftsByThreadKey?.[destination];
        if (!sessions[key] && moved && draft) {
          const settings = mergeDraftSettings(draft, previous, followUp);
          if (followUp || hasSettings(settings)) {
            drafts[destination] = {
              ...(followUp ?? { prompt: "", attachments: [] }),
              ...settings,
            } as PersistedDraft;
          }
          // Include the thread in both change detection and the post-write refresh.
          if (!snapshot.dirty.draftsByThreadKey.includes(destination)) {
            snapshot.dirty.draftsByThreadKey.push(destination);
          }
        }
      }

      // A concurrent project move must not replace another window's newer selection.
      for (const [project, mapped] of Object.entries(
        ours.logicalProjectDraftThreadKeyByLogicalProjectKey,
      )) {
        if (mapped !== key) continue;
        const selected = stored.logicalProjectDraftThreadKeyByLogicalProjectKey?.[project];
        if (
          typeof selected === "string" &&
          sessions[selected] &&
          selected !== synced.logicalProjectDraftThreadKeyByLogicalProjectKey.get(project)
        ) {
          mappings[project] = selected;
        }
        if (mappings[project] !== key) {
          snapshot.dirty.logicalProjectDraftThreadKeyByLogicalProjectKey.push(project);
        }
      }
    }
    // A different window may have moved a deleted session to a project we never saw.
    // Hydration otherwise invents a session with the draft id as its thread id.
    for (const [project, key] of Object.entries(mappings)) {
      if (!sessions[key] && synced.draftThreadsByThreadKey.has(key)) {
        delete mappings[project];
        snapshot.dirty.logicalProjectDraftThreadKeyByLogicalProjectKey.push(project);
      }
    }
    let changed = KEYED_SECTIONS.some((section) => {
      const next = entriesOf(merged[section]);
      const saved = entriesOf(stored[section]);
      return snapshot.dirty[section].some((key) => !sameJson(next[key], saved[key]));
    });
    for (const section of WHOLE_SECTIONS) {
      merged[section] = dirtyWhole.has(section) ? ours[section] : stored[section];
      changed ||= !sameJson(merged[section], stored[section]);
    }
    pendingWrite = {
      ours,
      merged: merged as P,
      mode: changed ? "merge" : "unchanged",
      ...snapshot,
    };
    return merged as P;
  }

  function commitWrite(write: NonNullable<typeof pendingWrite>, raw: string): void {
    if (write.mode !== "unchanged") lastSeen = { raw, state: write.merged };
    lastOurs = write.ours;
    for (const [key, previous] of write.promotedBaselines)
      synced.draftsByThreadKey.set(key, previous);
    const refresh: RefreshKeys = {};
    for (const section of KEYED_SECTIONS) {
      const own = entriesOf(write.ours[section]);
      const keys =
        write.mode === "full"
          ? new Set([...synced[section].keys(), ...dirty[section], ...Object.keys(own)])
          : write.dirty[section];
      for (const key of keys) {
        // An undo, a paired session or merged pictures can leave memory behind storage.
        // Stripping discarded uploads must not refill the cleared editor.
        // Other fallback changes still need to bring across newer settings.
        const sanitizedSend =
          section === "draftsByThreadKey" && discarded.has(key) && write.savingFallback(key);
        const baseline = sanitizedSend ? write.merged.draftsByThreadKey : own;
        if (!sameJson(baseline[key], entriesOf(write.merged[section])[key])) {
          (refresh[section] ??= new Set()).add(key);
        }
        dirty[section].delete(key);
        deleteIfUnchanged[section].delete(key);
        // The write can retire the last missing picture before the editor adopts
        // its replacement. Keep the session in the snapshot until that refresh,
        // or a second save will mistake its omission for a local deletion.
        const keepSession =
          section === "draftsByThreadKey" &&
          refresh[section]?.has(key) &&
          write.ours.draftThreadsByThreadKey[key] &&
          shouldKeepDraftSession(key, write.merged);
        const upload = section === "draftsByThreadKey" ? uploads.get(key) : undefined;
        if (upload) {
          const fallback = write.savingFallback(key);
          if (fallback ? !upload.erased : upload.status === "typing") {
            upload.files = draftFiles(entriesOf(write.merged.draftsByThreadKey[key]));
            upload.status = fallback ? "upload" : "reply";
          }
        }
        recordSync(section, key, baseline, write.ours);
        if (keepSession) refreshingSessions.add(key);
      }
    }
    for (const key of write.dirty.draftsByThreadKey) {
      const id = write.merged.recentSends?.[key];
      // A pending replacement only exists in memory. Let the queued refresh
      // see the remote send before it reconciles that picture with the empty row.
      if (id && (sends.has(key) || !refresh.draftsByThreadKey?.has(key))) seenSends.set(key, id);
      if (!write.savingFallback(key)) sends.delete(key);
    }
    // An erased follow-up exposes the send snapshot again until the upload settles.
    for (const key of discarded.keys()) {
      if (
        !write.sending[key] &&
        !dirty.draftsByThreadKey.has(key) &&
        !refresh.draftsByThreadKey?.has(key)
      ) {
        discarded.delete(key);
      }
    }
    for (const section of write.mode === "full" ? WHOLE_SECTIONS : write.dirtyWhole) {
      dirtyWhole.delete(section);
      syncedWhole.set(section, write.ours[section]);
    }
    if (Object.keys(refresh).length) queueMicrotask(() => pullFromStorage?.(refresh));
  }

  const storage: StateStorage = {
    getItem: (name) => {
      if (name === options.key) hydrationState = null;
      return baseStorage.getItem(name);
    },
    setItem: (name, value) => {
      const write = name === options.key ? pendingWrite : null;
      pendingWrite = null;
      // Writing back only what this window read can undo another window's newer save, which
      // reaches this window's localStorage a moment after it lands.
      if (write?.mode !== "unchanged") options.write(name, value);
      if (write) commitWrite(write, value);
    },
    removeItem: (name) => {
      baseStorage.removeItem(name);
      if (name === options.key) {
        lastOurs = null;
        lastSeen = null;
        pendingWrite = null;
      }
    },
  };

  function attach<S extends ComposerDraftMemorySections>(
    store: ComposerDraftSyncStore<S>,
    partialize: (
      state: S,
      baseline?: P | null,
      stored?: P | null,
      appliedDraftKeys?: ReadonlySet<string>,
    ) => P,
  ): void {
    const hydrate = (persisted: unknown, current: S): S =>
      store.persist.getOptions().merge?.(persisted, current) ?? current;
    let applyingRemote = false;

    pullFromStorage = (only, stored = readStored(), recovering = false): void => {
      if (!stored) return;
      const current = store.getState();
      // A remapped project may point to a session this window has never seen.
      if (only) {
        for (const project of only.logicalProjectDraftThreadKeyByLogicalProjectKey ?? []) {
          const key = entriesOf(stored.logicalProjectDraftThreadKeyByLogicalProjectKey)[project];
          if (typeof key === "string") {
            (only.draftThreadsByThreadKey ??= new Set()).add(key);
            (only.draftsByThreadKey ??= new Set()).add(key);
          }
        }
      }
      const before = partialize(current, lastOurs, stored);
      for (const section of KEYED_SECTIONS) {
        for (const key of locallyChangedKeys(before, section)) dirty[section].add(key);
      }
      lastOurs = before;
      const changed = Object.fromEntries(
        KEYED_SECTIONS.map((section) => [section, [] as string[]]),
      ) as Record<KeyedSection, string[]>;
      const draftsToHydrate: Record<string, unknown> = {};
      let anyChanged = false;
      for (const section of KEYED_SECTIONS) {
        const remote = entriesOf(stored[section]);
        const keys = only
          ? (only[section] ?? [])
          : new Set([...Object.keys(remote), ...synced[section].keys()]);
        for (const key of keys) {
          if (sameJson(remote[key], synced[section].get(key))) continue;
          if (dirty[section].has(key) && !deleteIfUnchanged[section].has(key)) continue;
          if (section === "draftsByThreadKey") observeUploadErase(key, stored);
          // A settings change does not put a cleared message back. Keep the release
          // pending until the fallback is removed from storage, even on a late event.
          const emptyDraft =
            section === "draftsByThreadKey" &&
            !options.hasLiveContent(current.draftsByThreadKey[key]);
          const settings = emptyDraft ? settingsAfterClear(key, remote[key]) : null;
          // Removing a picture leaves the sent caption in storage. Only adopt it on failure.
          const draft = emptyDraft && !settings && savedDraftAfterClear(key, stored);
          if (draft && !recovering && hasContent(remote[key]) && !savedEdit(key, draft)) continue;
          // Show the reply before the upload settles so typing appends to it.
          // Keep the cleanup pending if storage still lists the sent attachments.
          let value = remote[key];
          if (
            !settings &&
            section === "draftsByThreadKey" &&
            clearingReply(key, current) &&
            hasContent(value)
          ) {
            value = savedEdit(key, value, sendBaseline(key, value, current));
            if (!value) continue;
          }
          // Release can make a pending settings edit eligible for refresh, even
          // after typing and erasing a follow-up consumed the original clear.
          const releasingReply =
            emptyDraft && deleteIfUnchanged[section].has(key) && isServerThread(key, current);
          if (!sameJson(value, remote[key])) {
            dirty[section].add(key);
            deleteIfUnchanged[section].add(key);
          } else if (!settings) {
            dirty[section].delete(key);
            deleteIfUnchanged[section].delete(key);
          }
          if (section === "draftsByThreadKey") {
            if (settings) value = { prompt: "", attachments: [], ...settings };
            // A thread erase can remove the row entirely. Merge the sender's pending
            // choices onto the visible reply, after stripping sent attachments.
            if (draft || releasingReply) {
              const saved = draft || entriesOf(value ?? { prompt: "", attachments: [] });
              value = withLiveDraftSettings(key, current.draftsByThreadKey[key], saved);
              if (value !== saved) {
                dirty[section].add(key);
                // This is a local edit to the adopted reply. A repeated storage
                // event during attachment cleanup must not overwrite it.
                if (releasingReply && hasContent(value)) deleteIfUnchanged[section].delete(key);
              }
            }
            if (value !== undefined) draftsToHydrate[key] = value;
          }
          changed[section].push(key);
          anyChanged = true;
        }
      }
      const changedWhole = only
        ? []
        : WHOLE_SECTIONS.filter(
            (section) =>
              !dirtyWhole.has(section) && !sameJson(stored[section], syncedWhole.get(section)),
          );
      if (!anyChanged && changedWhole.length === 0) return;

      const remoteDrafts = entriesOf(stored.draftsByThreadKey);
      const hydrated = hydrate(
        {
          ...stored,
          draftsByThreadKey: draftsToHydrate,
        },
        current,
      );
      const patch: Record<string, unknown> = {};
      for (const section of KEYED_SECTIONS) {
        if (changed[section].length === 0) continue;
        const next: Record<string, unknown> = { ...current[section] };
        for (const key of changed[section]) {
          const value =
            section === "draftsByThreadKey"
              ? reconcileRemoteComposerDraft(
                  current.draftsByThreadKey[key],
                  hydrated.draftsByThreadKey[key],
                  // The reference arrives before the bytes. A replacement follows its
                  // saved id, while a new local picture can survive a remote text edit.
                  (image) =>
                    !!sentElsewhere(key, stored) ||
                    listsImage(draftsToHydrate[key], image) ||
                    (discarded.has(key) && Object.hasOwn(remoteDrafts, key)) ||
                    (hasContent(draftsToHydrate[key]) &&
                      !listsImage(synced.draftsByThreadKey.get(key), image)),
                  options.emptyDraft,
                )
              : hydrated[section][key];
          if (value === undefined) delete next[key];
          else next[key] = value;
        }
        patch[section] = next;
      }
      // Finalization may arrive before this window's server shell. A recovered
      // session becomes a live draft again, even in the window that sent it.
      if (changed.draftThreadsByThreadKey.length) {
        const redirects = { ...current.promotedDraftRedirects };
        const drafts = patch.draftsByThreadKey as
          | Record<string, ComposerThreadDraftState>
          | undefined;
        for (const key of changed.draftThreadsByThreadKey) {
          const target = current.draftThreadsByThreadKey[key]?.promotedTo;
          if (hydrated.draftThreadsByThreadKey[key]) delete redirects[key];
          else if (target) {
            redirects[key] = target;
            // A save can retire the source before local finalization moves its File objects.
            // Only carry bytes to the very same completed upload.
            const destination = scopedThreadKey(target);
            const moved = drafts?.[destination];
            const files = current.draftsByThreadKey[key]?.files;
            if (!drafts || drafts[key] || !moved?.files.length || !files?.length) continue;
            drafts[destination] = {
              ...moved,
              files: moved.files.map((file) => {
                if (file.file || !file.uploadedAttachmentId) return file;
                const local = files.find(
                  (source) =>
                    source.id === file.id &&
                    source.uploadedAttachmentId === file.uploadedAttachmentId &&
                    source.uploadEnvironmentId === file.uploadEnvironmentId,
                );
                return local?.file ? { ...file, file: local.file } : file;
              }),
            };
          }
        }
        patch.promotedDraftRedirects = redirects;
      }
      for (const section of changedWhole) patch[section] = hydrated[section];
      applyingRemote = true;
      try {
        store.setState(patch as Partial<S>);
      } finally {
        applyingRemote = false;
      }
      // Encoding may still be using a local File. Its fallback bytes must come from
      // the version just pulled, without changing the baseline for unrelated edits.
      const drafts = { ...before.draftsByThreadKey };
      for (const key of changed.draftsByThreadKey) {
        const id = stored.recentSends?.[key];
        if (id) seenSends.set(key, id);
        if (!current.sendingDraftsByThreadKey[key]) discarded.delete(key);
        if (Object.hasOwn(remoteDrafts, key)) drafts[key] = remoteDrafts[key];
        else delete drafts[key];
      }
      lastOurs = partialize(
        store.getState(),
        { ...before, draftsByThreadKey: drafts },
        stored,
        new Set(changed.draftsByThreadKey),
      );
      for (const section of KEYED_SECTIONS) {
        const remote = entriesOf(stored[section]);
        for (const key of changed[section]) {
          const cleanup = deleteIfUnchanged[section].has(key);
          if (
            section === "draftsByThreadKey" &&
            (cleanup || options.clearedKeys.has(key)) &&
            options.hasLiveContent(store.getState().draftsByThreadKey[key])
          ) {
            // The earlier send still needs its clear for release, but edits belong to the
            // reply. Advance the baseline now unless sent attachments still need cleanup.
            const sent = synced.draftThreadsByThreadKey.has(key)
              ? null
              : (adoptedReplies.get(key)?.sent ??
                entriesOf(sendBaseline(key, remote[key], current)));
            if (!cleanup) recordSync(section, key, remote, lastOurs);
            adoptedReplies.set(key, { reply: entriesOf(remote[key]), sent, active: true });
            continue;
          }
          // An empty draft can arrive before recovery. Use its saved picture list so
          // restoring the upload fallback counts as adding those pictures again.
          recordSync(section, key, remote, !hasContent(remote[key]) ? stored : lastOurs);
        }
      }
      for (const section of changedWhole) syncedWhole.set(section, stored[section]);
    };

    const markChangedKeys = (
      next: Entries,
      previous: Entries,
      mark: (key: string, nextValue: unknown, previousValue: unknown) => void,
    ): void => {
      if (next === previous) return;
      for (const key of new Set([...Object.keys(next), ...Object.keys(previous)])) {
        if (next[key] !== previous[key]) mark(key, next[key], previous[key]);
      }
    };

    // Drafts track changes by identity; stringifying image data URLs per change costs too much.
    store.subscribe((next, previous) => {
      if (applyingRemote) return;
      markChangedKeys(next.sendingDraftsByThreadKey, previous.sendingDraftsByThreadKey, (key) => {
        if (next.sendingDraftsByThreadKey[key]) {
          uploads.set(key, {
            files: draftFiles(entriesOf(synced.draftsByThreadKey.get(key))),
            status: "upload",
            removedFiles: new Set(),
            erased: false,
          });
        } else uploads.delete(key);
      });
      const markEdit = (key: string) => {
        const session = previous.draftThreadsByThreadKey[key];
        if (
          session &&
          !dirty.draftThreadsByThreadKey.has(key) &&
          !synced.draftThreadsByThreadKey.has(key)
        ) {
          const draft = previous.draftsByThreadKey[key];
          idleSessions.set(key, {
            session,
            settings: {
              ...draftSettings(draft),
              runtimeMode: draft?.runtimeMode ?? undefined,
              interactionMode: draft?.interactionMode ?? undefined,
            },
          });
        }
        markThreadKey(key);
      };
      markChangedKeys(next.draftsByThreadKey, previous.draftsByThreadKey, (key) => {
        const upload = uploads.get(key);
        if (
          upload?.status === "upload" &&
          !options.hasLiveContent(previous.draftsByThreadKey[key]) &&
          options.hasLiveContent(next.draftsByThreadKey[key])
        ) {
          upload.status = "typing";
        }
        const adopted = adoptedReplies.get(key);
        if (adopted && deleteIfUnchanged.draftsByThreadKey.has(key)) {
          recordAdoptedReply(key, adopted.reply);
        }
        markEdit(key);
      });
      markChangedKeys(next.draftThreadsByThreadKey, previous.draftThreadsByThreadKey, markEdit);
      markChangedKeys(
        next.logicalProjectDraftThreadKeyByLogicalProjectKey,
        previous.logicalProjectDraftThreadKeyByLogicalProjectKey,
        (key, nextValue, previousValue) => {
          dirty.logicalProjectDraftThreadKeyByLogicalProjectKey.add(key);
          deleteIfUnchanged.logicalProjectDraftThreadKeyByLogicalProjectKey.delete(key);
          // A mapping decides whether partialize keeps its draft session.
          markThreadKey(typeof nextValue === "string" ? nextValue : undefined);
          markThreadKey(typeof previousValue === "string" ? previousValue : undefined);
        },
      );
      for (const section of WHOLE_SECTIONS) {
        if (next[section] !== previous[section]) dirtyWhole.add(section);
      }
    });
    store.persist.onFinishHydration((state) => takeBaseline(partialize(state)));
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("storage", ({ key }) => {
        // The text is written first to free space when migrating inline pictures. A late
        // picture changes the resolved draft even though the text has not changed.
        if (key !== options.key) {
          if (!key || !missingImages.has(key)) return;
          lastSeen = null;
        }
        const stored = readStored();
        if (stored && protectSendingDrafts(store.getState(), stored)) {
          options.saveFallback();
          pullFromStorage?.();
        } else {
          pullFromStorage?.(undefined, stored);
        }
      });
    }
    takeBaseline(partialize(store.getState()));
  }

  function markCleared(key: string, sent = false) {
    if (sent) sends.set(key, randomUUID());
    else sends.delete(key);
    options.clearedKeys.add(key);
    // Erasing while retyping still edits the same reply. Only an explicit
    // clear starts a new message before cleanup has finished.
    const adopted = adoptedReplies.get(key);
    if (adopted?.active) {
      // Include hidden pictures only when clearing the reply. During editing
      // they would look like pictures the user chose to remove.
      if (!deleteIfUnchanged.draftsByThreadKey.has(key)) recordAdoptedReply(key, adopted.reply);
      adopted.active = false;
    }
  }

  function releaseFallback(key: string) {
    dirty.draftsByThreadKey.add(key);
    deleteIfUnchanged.draftsByThreadKey.add(key);
  }

  function refreshDraft(key: string, recovering = false) {
    const stored = readStored();
    if (recovering) {
      // Failure before the first flush still needs the old draft to strip released uploads.
      if (stored && wasDiscarded(key, stored)) {
        rememberDiscard(key);
        return stored;
      }
      releaseFallback(key);
    }
    // A failed write is still dirty. Its attempted image bytes must not become the baseline.
    if (
      stored &&
      (!dirty.draftsByThreadKey.has(key) || deleteIfUnchanged.draftsByThreadKey.has(key)) &&
      !sameJson(entriesOf(stored.draftsByThreadKey)[key], synced.draftsByThreadKey.get(key))
    ) {
      pullFromStorage?.({ draftsByThreadKey: new Set([key]) }, stored, recovering);
    }
    return stored;
  }

  function mergePromotedSettings(
    key: string,
    draft: ComposerThreadDraftState,
    thread: ComposerThreadDraftState,
  ) {
    // Compare live settings with live defaults for fields omitted from storage.
    const previous = { ...options.emptyDraft(), ...entriesOf(synced.draftsByThreadKey.get(key)) };
    // The baseline only decides which of the two typed live values to keep.
    return mergeDraftSettings(draft, previous, thread) as Pick<
      ComposerThreadDraftState,
      keyof ReturnType<typeof draftSettings>
    >;
  }

  return {
    storage,
    mergeForWrite,
    mergePromotedSettings,
    attach,
    readStored,
    hasDraftFromAnotherTab(key: string) {
      try {
        const raw = baseStorage.getItem(options.key);
        const stored = parseStored(raw);
        if (!stored) return raw !== null;
        const saved = stored.draftsByThreadKey[key];
        return hasContent(saved) && !sameJson(saved, synced.draftsByThreadKey.get(key));
      } catch {
        return true;
      }
    },
    restoreHydration,
    shouldKeepDraftSession,
    shouldSaveFallback: (key: string) => !uploads.get(key)?.erased,
    markCleared,
    releaseFallback,
    refreshDraft,
  };
}
