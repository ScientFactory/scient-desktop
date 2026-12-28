import "fake-indexeddb/auto";
import { DocumentPersistenceCoordinator } from "@scientfactory/scient-document";
import { reconcileMarkdown } from "@scientfactory/scient-markdown";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { indexedDbDocumentInputs } from "./documentInputCheckpoint";
import {
  createIndexedDbMarkdownDrafts,
  documentRecoveryDatabase,
  indexedDbMarkdownDrafts,
  MarkdownDraftCheckpointWriter,
  recoveryCopyFailureKind,
  type MarkdownDraftCheckpoint,
  type MarkdownDraftCheckpointStore,
} from "./markdownDraftCheckpoint";

function random(seed: number) {
  let state = seed >>> 0;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % limit;
  };
}
const pieces = ["a", "שלום", "\r\n", "\n", "😀", "$$x^2$$", " ", "עברית and English", "\t"];
/** Hebrew and English prose, math, emoji, tables and mixed CRLF/LF. */
function mixedDocument(chars: number, seed: number): string {
  const next = random(seed);
  const parts = ["\uFEFF---\r\ntitle: מסמך\r\n---\n"];
  let length = parts[0]!.length;
  while (length < chars) {
    const line = `${["# ", "", "- ", "| "][next(4)]}${pieces[next(pieces.length)]} שורה ${next(1e6)} line 😀${["\r\n", "\n"][next(2)]}`;
    parts.push(line);
    length += line.length;
  }
  return parts.join("");
}
function type(text: string, next: (limit: number) => number): string {
  const position = next(text.length + 1);
  const edited =
    text.slice(0, position) + pieces[next(pieces.length)] + text.slice(position + next(3));
  return edited === text ? `${text}~` : edited;
}

const RECORDS = "document-input-blocks";
const recordRange = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
function rawCopy(key: string) {
  return documentRecoveryDatabase.transaction(
    ["drafts", RECORDS],
    "readonly",
    (transaction) =>
      new Promise<{ head: unknown; records: unknown[] }>((resolve) => {
        const head = transaction.objectStore("drafts").get(key);
        const records = transaction.objectStore(RECORDS).getAll(recordRange(key));
        transaction.addEventListener("complete", () =>
          resolve({ head: head.result, records: records.result }),
        );
      }),
  );
}
function putRawDraft(key: string, value: unknown) {
  return documentRecoveryDatabase.transaction(
    "drafts",
    "readwrite",
    (transaction) =>
      new Promise<void>((resolve) => {
        transaction.objectStore("drafts").put(value, key);
        transaction.addEventListener("complete", () => resolve());
      }),
  );
}
function countHeads() {
  return documentRecoveryDatabase.transaction(
    "drafts",
    "readonly",
    (transaction) =>
      new Promise<number>((resolve) => {
        const count = transaction.objectStore("drafts").count();
        count.addEventListener("success", () => resolve(count.result));
      }),
  );
}
/** The ownership guard of builds before the journal: the fields it required at the top level. */
const preJournalBuildAccepts = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  ["token", "baselineSource", "baselineRevision", "draftSource"].every(
    (field) => typeof (value as Record<string, unknown>)[field] === "string",
  );

/** Storage refuses the next put of a journal record of `kind`, as a full disk would. */
function failing(kind: string) {
  const original = IDBObjectStore.prototype.put;
  return vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    if ((value as { kind?: unknown }).kind === kind)
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    return original.call(this, value, key);
  });
}

const created = new Set<string>();
async function remove(key: string) {
  const store = createIndexedDbMarkdownDrafts();
  const current = await store.read(key).catch(() => undefined);
  if (current !== undefined) await store.replace(key, current.token, undefined);
}
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const key of created) await remove(key);
  created.clear();
});
function keyFor(name: string) {
  created.add(name);
  return name;
}
function copy(
  token: string,
  draftSource: string,
  baselineSource: string,
  extra: Partial<MarkdownDraftCheckpoint> = {},
): MarkdownDraftCheckpoint {
  return {
    token,
    baselineSource,
    baselineRevision: `r-${baselineSource.length}`,
    draftSource,
    publicationSource: null,
    conflict: false,
    ...extra,
  };
}
/** A copy as `read` returns it: absent optional states are read as null. */
const decoded = (value: MarkdownDraftCheckpoint) => ({
  ...value,
  publicationSource: value.publicationSource ?? null,
  publicationIntent: value.publicationIntent ?? null,
  renameIntent: value.renameIntent ?? null,
  publicationAttention: value.publicationAttention ?? null,
  authorizedCurrentReview: value.authorizedCurrentReview ?? null,
});
const intentFor = (source: string, mutationId = "save-1") => ({
  mutationId,
  source,
  expectedRevision: "r-base",
  editVersion: 3,
});

describe("Markdown recovery journal in IndexedDB", () => {
  it("migrates a pre-journal copy on its owner's next write and reads both forms the same", async () => {
    const key = keyFor("journal-migration");
    const baseline = mixedDocument(40_000, 1);
    const draft = type(baseline, random(2));
    const legacy = copy("legacy", draft, baseline, {
      publicationSource: draft,
      publicationIntent: intentFor(draft),
    });
    await putRawDraft(key, legacy);
    const store = createIndexedDbMarkdownDrafts();
    const before = await store.read(key);
    expect(before).toMatchObject(legacy);
    const next = { ...before!, token: "journal", draftSource: type(draft, random(3)) };
    expect(await store.replace(key, "legacy", next)).toBe(true);
    const stored = await rawCopy(key);
    expect(stored.head).toMatchObject({ recoveryJournal: 1, token: "journal" });
    expect(JSON.stringify(stored.head).length).toBeLessThan(4_000);
    expect(await createIndexedDbMarkdownDrafts().read(key)).toEqual(next);
  });

  it("refuses older builds' writers and the metadata journal instead of reading a head as absent", async () => {
    const key = keyFor("journal-old-reader");
    const text = mixedDocument(10_000, 4);
    expect(await indexedDbMarkdownDrafts.replace(key, undefined, copy("owner", text, text))).toBe(
      true,
    );
    const { head } = await rawCopy(key);
    // An older build reading this key finds a record it cannot decode and preserves it.
    expect(head).toBeDefined();
    expect(preJournalBuildAccepts(head)).toBe(false);
    const target = {
      environmentId: EnvironmentId.make("journal-test"),
      cwd: "/workspace",
      relativePath: "notes.md",
    };
    const rename = {
      kind: "file-rename" as const,
      token: "rename",
      intent: {
        mutationId: "m",
        from: target,
        destination: { ...target, relativePath: "moved.md" },
      },
    };
    await expect(
      indexedDbMarkdownDrafts.replaceMetadataRename!(key, undefined, rename),
    ).rejects.toBeInstanceOf(Error);
    await expect(
      indexedDbMarkdownDrafts.replaceMetadataRename!(key, "owner", undefined),
    ).rejects.toBeInstanceOf(Error);
    await expect(indexedDbMarkdownDrafts.readMetadataRename!(key)).rejects.toBeInstanceOf(Error);
    expect(await indexedDbMarkdownDrafts.read(key)).toMatchObject({ draftSource: text });
  });

  it("keeps journal records apart from unconverted input at the same key and from related keys", async () => {
    const key = keyFor("journal-shared-key");
    const sibling = keyFor("journal-shared-key/sub");
    const text = mixedDocument(20_000, 5);
    const input = {
      checkpoint: {
        token: "input",
        envelope: '{"type":"doc"}',
        blocks: ["b1"],
        bytes: 32,
        pending: true,
      },
      baseSource: "input baseline",
      changed: new Map([["b1", '{"type":"paragraph"}']]),
    };
    expect(await indexedDbDocumentInputs.replace(key, undefined, input)).toBe(true);
    const store = createIndexedDbMarkdownDrafts();
    expect(await store.replace(key, undefined, copy("a", text, text))).toBe(true);
    expect(await store.replace(key, "a", copy("b", type(text, random(6)), text))).toBe(true);
    expect(await store.replace(sibling, undefined, copy("s", text, text))).toBe(true);
    expect(await store.replace(key, "b", undefined)).toBe(true);
    expect((await rawCopy(key)).records).toEqual([]);
    const inputs = await indexedDbDocumentInputs.read(key);
    expect(inputs?.snapshot).toContain('"baseSource":"input baseline"');
    expect(await store.read(sibling)).toMatchObject({ draftSource: text });
    expect(await store.replace(key, undefined, copy("c", text, "other"))).toBe(true);
    expect(await indexedDbDocumentInputs.replace(key, "input", undefined)).toBe(true);
    expect(await createIndexedDbMarkdownDrafts().read(key)).toMatchObject({
      draftSource: text,
      baselineSource: "other",
    });
  });

  it("counts checkpoints, not journal records, against the 32-copy limit", async () => {
    expect(await countHeads()).toBe(0);
    const store = createIndexedDbMarkdownDrafts();
    const text = mixedDocument(2_000, 7);
    const next = random(8);
    let records = 0;
    for (let index = 0; index < 32; index++) {
      const key = keyFor(`journal-count-${index}`);
      expect(await store.replace(key, undefined, copy("t0", text, text))).toBe(true);
      let draft = text;
      for (let step = 1; step <= 3; step++) {
        draft = type(draft, next);
        expect(await store.replace(key, `t${step - 1}`, copy(`t${step}`, draft, text))).toBe(true);
      }
      records += (await rawCopy(key)).records.length;
    }
    expect(records).toBeGreaterThan(32 * 3);
    expect(await countHeads()).toBe(32);
    await expect(
      store.replace(keyFor("journal-count-overflow"), undefined, copy("x", text, text)),
    ).rejects.toBeDefined();
    expect(await store.replace("journal-count-0", "t3", copy("t4", "changed", text))).toBe(true);
  });

  it("writes one small record per typing copy of a 512 KiB mixed-language document", async () => {
    const key = keyFor("journal-typing-cost");
    const store = createIndexedDbMarkdownDrafts();
    const baseline = mixedDocument(512 * 1024, 9);
    expect(await store.replace(key, undefined, copy("t0", baseline, baseline))).toBe(true);
    const put = vi.spyOn(IDBObjectStore.prototype, "put");
    const next = random(10);
    let draft = baseline;
    for (let step = 1; step <= 40; step++) {
      put.mockClear();
      draft = type(draft, next);
      expect(await store.replace(key, `t${step - 1}`, copy(`t${step}`, draft, baseline))).toBe(
        true,
      );
      const written = put.mock.calls.reduce(
        (sum, [value]) => sum + JSON.stringify(value).length,
        0,
      );
      // The head plus one edit (or, once per journal, one delta): never the document.
      expect(written).toBeLessThan(8_000);
    }
    expect(await createIndexedDbMarkdownDrafts().read(key)).toMatchObject({
      draftSource: draft,
      baselineSource: baseline,
    });
  });

  it("keeps 512 KiB and 2 MiB documents mid-save that four full copies could not hold", async () => {
    for (const [index, chars] of [512 * 1024, 2 * 1024 * 1024].entries()) {
      const key = keyFor(`journal-large-${index}`);
      const baseline = mixedDocument(chars, 11 + index);
      const next = random(12);
      const store = createIndexedDbMarkdownDrafts();
      let token: string | undefined;
      const commit = async (value: MarkdownDraftCheckpoint) => {
        expect(await store.replace(key, token, value)).toBe(true);
        token = value.token;
      };
      // As the editor builds it: opened, typed, saved (intent admitted), typed on.
      let draft = baseline;
      for (let step = 0; step < 20; step++) {
        draft = type(draft, next);
        await commit(copy(`a${step}`, draft, baseline));
      }
      const publication = draft;
      const saving = {
        publicationSource: publication,
        publicationIntent: intentFor(publication),
      };
      for (let step = 0; step < 20; step++) {
        draft = type(draft, next);
        await commit(copy(`b${step}`, draft, baseline, saving));
      }
      const value = copy("large", draft, baseline, saving);
      await commit(value);
      // The former measure counted each copy at full size against 4 MiB.
      expect(2 * (baseline.length + draft.length + 2 * publication.length)).toBeGreaterThan(
        4 * 1024 * 1024,
      );
      const { head } = await rawCopy(key);
      expect((head as { bytes: number }).bytes).toBeLessThan(2.2 * baseline.length);
      expect(await createIndexedDbMarkdownDrafts().read(key)).toEqual(decoded(value));
      // A new layout (a migration or another process without this head's state) stays exact
      // and within three copies.
      const restarted = createIndexedDbMarkdownDrafts();
      const migrated = { ...value, token: "migrated" };
      expect(await restarted.replace(key, "large", migrated)).toBe(true);
      expect((await rawCopy(key)).head).toMatchObject({ token: "migrated" });
      expect(((await rawCopy(key)).head as { bytes: number }).bytes).toBeLessThan(
        6.2 * baseline.length,
      );
      expect(await createIndexedDbMarkdownDrafts().read(key)).toEqual(decoded(migrated));
    }
  });

  it("keeps the previous copy when storage fails mid-transaction, and the next write is exact", async () => {
    const key = keyFor("journal-storage-failure");
    const store = createIndexedDbMarkdownDrafts();
    const baseline = mixedDocument(30_000, 13);
    const next = random(14);
    const first = type(baseline, next);
    expect(await store.replace(key, undefined, copy("t1", baseline, baseline))).toBe(true);
    expect(await store.replace(key, "t1", copy("t2", first, baseline))).toBe(true);
    // An appended edit fails: nothing of the transaction lands.
    let put = failing("edit");
    const second = type(first, next);
    await expect(store.replace(key, "t2", copy("t3", second, baseline))).rejects.toBeDefined();
    put.mockRestore();
    expect(await createIndexedDbMarkdownDrafts().read(key)).toMatchObject({
      token: "t2",
      draftSource: first,
    });
    // A new layout fails at a base snapshot part (another process, no state for this head).
    const restarted = createIndexedDbMarkdownDrafts();
    put = failing("part");
    await expect(restarted.replace(key, "t2", copy("t3", second, "other"))).rejects.toBeDefined();
    put.mockRestore();
    expect(await createIndexedDbMarkdownDrafts().read(key)).toMatchObject({
      token: "t2",
      draftSource: first,
      baselineSource: baseline,
    });
    expect(await store.replace(key, "t2", copy("t3", second, baseline))).toBe(true);
    expect(await restarted.replace(key, "t3", copy("t4", type(second, next), "other"))).toBe(true);
    expect((await createIndexedDbMarkdownDrafts().read(key))?.baselineSource).toBe("other");
  });

  it("recovers the last committed copy after a restart at every durability boundary", async () => {
    const key = keyFor("journal-restarts");
    const next = random(15);
    const baseline = mixedDocument(60_000, 16);
    let draft = baseline;
    let current: MarkdownDraftCheckpoint | undefined;
    let store: MarkdownDraftCheckpointStore = createIndexedDbMarkdownDrafts();
    const target = {
      environmentId: EnvironmentId.make("journal-test"),
      cwd: "/workspace",
      relativePath: "notes.md",
    };
    const commit = async (value: MarkdownDraftCheckpoint) => {
      expect(await store.replace(key, current?.token, value)).toBe(true);
      current = value;
      // A renderer crash here: another process sees exactly this copy and continues from it.
      if (next(3) === 0) {
        store = createIndexedDbMarkdownDrafts();
        expect(await store.read(key)).toEqual(decoded(value));
      }
    };
    let step = 0;
    const typing = async (times: number, extra: Partial<MarkdownDraftCheckpoint> = {}) => {
      for (let index = 0; index < times; index++) {
        draft = type(draft, next);
        await commit(copy(`t${step++}`, draft, current?.baselineSource ?? baseline, extra));
      }
    };
    await typing(45);
    const publication = draft;
    const intent = { publicationSource: publication, publicationIntent: intentFor(publication) };
    await commit(copy(`t${step++}`, draft, baseline, intent));
    await typing(45, intent);
    await commit(copy(`t${step++}`, draft, publication));
    const renameIntent = {
      mutationId: "rename-1",
      from: target,
      destination: { ...target, relativePath: "moved.md" },
      expectedRevision: "r-pub",
      baselineSource: publication,
      source: draft,
      draftSource: draft,
    };
    await commit(copy(`t${step++}`, draft, publication, { renameIntent }));
    await typing(10, { renameIntent });
    await commit(copy(`t${step++}`, draft, publication, { conflict: true }));
    const final = await createIndexedDbMarkdownDrafts().read(key);
    expect(final?.draftSource).toBe(draft);
    expect(final?.conflict).toBe(true);
  });

  it("keeps an admitted publication exact through later typing, compaction and a restart", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const key = keyFor("journal-publication");
    const baseline = mixedDocument(100_000, 17);
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: baseline,
      revision: "r-base",
      write: () => new Promise<{ revision: string }>(() => {}),
      read: async () => ({ source: baseline, revision: "r-base" }),
      classifyFailure: () => "terminal",
      debounceMs: 60_000,
    });
    const store = createIndexedDbMarkdownDrafts();
    const writer = new MarkdownDraftCheckpointWriter(key, store);
    const next = random(18);
    coordinator.change(type(baseline, next));
    void coordinator.flushNow();
    const admitted = coordinator.getSnapshot();
    await writer.flushPublication(admitted);
    let draft = admitted.draftSource;
    for (let step = 0; step < 80; step++) {
      draft = type(draft, next);
      coordinator.change(draft);
      writer.update(coordinator.getSnapshot());
      await vi.advanceTimersByTimeAsync(200);
    }
    // The last copy may still be committing; the writer drains it without a timer.
    vi.useRealTimers();
    await vi.waitFor(async () =>
      expect((await createIndexedDbMarkdownDrafts().read(key))?.draftSource).toBe(draft),
    );
    const recovered = await createIndexedDbMarkdownDrafts().read(key);
    expect(recovered?.publicationIntent).toEqual(admitted.publicationIntent);
    expect(recovered?.publicationSource).toBe(admitted.publicationSource);
    expect(recovered?.draftSource).toBe(draft);
    expect(recovered?.baselineSource).toBe(baseline);
    await writer.retire();
  });

  it("refuses a copy over its own budget or over the database total, keeping what is stored", async () => {
    const key = keyFor("journal-budget");
    const distinct = Array.from({ length: 7 }, (_, index) => mixedDocument(600_000, 40 + index));
    const store = createIndexedDbMarkdownDrafts();
    const small = copy("small", "draft", "baseline");
    expect(await store.replace(key, undefined, small)).toBe(true);
    await expect(
      store.replace(
        key,
        "small",
        copy("huge", distinct[0]!, distinct[1]!, {
          publicationSource: distinct[2]!,
          publicationIntent: intentFor(distinct[3]!),
          renameIntent: {
            mutationId: "r",
            from: { environmentId: EnvironmentId.make("e"), cwd: "/", relativePath: "a.md" },
            destination: { environmentId: EnvironmentId.make("e"), cwd: "/", relativePath: "b.md" },
            expectedRevision: "r",
            baselineSource: distinct[4]!,
            source: distinct[5]!,
            draftSource: distinct[6]!,
          },
        }),
      ),
    ).rejects.toThrow("exceeds its storage budget");
    expect(await store.read(key)).toMatchObject({ token: "small", draftSource: "draft" });

    const bounded = createIndexedDbMarkdownDrafts(undefined, { totalBytes: 3 * 1024 * 1024 });
    const other = keyFor("journal-budget-other");
    const text = mixedDocument(900_000, 50);
    expect(await bounded.replace(key, "small", copy("a", text, text))).toBe(true);
    await expect(bounded.replace(other, undefined, copy("b", text, text))).rejects.toThrow(
      "storage is full",
    );
    expect(await bounded.read(other)).toBeUndefined();
    expect(await bounded.replace(key, "a", undefined)).toBe(true);
    expect(await bounded.replace(other, undefined, copy("b", text, text))).toBe(true);
  });

  it("preserves a damaged pre-journal copy: it is neither read, replaced nor removed", async () => {
    const key = keyFor("journal-legacy-damaged");
    const damaged = { token: "legacy", baselineSource: "A", baselineRevision: "rA" };
    await putRawDraft(key, damaged);
    const store = createIndexedDbMarkdownDrafts();
    await expect(store.read(key)).rejects.toThrow("could not be read");
    await expect(store.replace(key, "legacy", copy("next", "B", "A"))).rejects.toBeDefined();
    await expect(store.replace(key, undefined, copy("next", "B", "A"))).rejects.toBeDefined();
    await expect(store.replace(key, "legacy", undefined)).rejects.toBeDefined();
    const writer = new MarkdownDraftCheckpointWriter(key, store);
    const coordinator = new DocumentPersistenceCoordinator({
      reconcile: reconcileMarkdown,
      source: "A",
      revision: "rA",
      write: () => new Promise<{ revision: string }>(() => {}),
      read: async () => ({ source: "A", revision: "rA" }),
      classifyFailure: () => "terminal",
      debounceMs: 60_000,
    });
    coordinator.change("B");
    void coordinator.flushNow();
    await expect(writer.flushPublication(coordinator.getSnapshot())).rejects.toBeDefined();
    expect((await rawCopy(key)).head).toEqual(damaged);
    created.delete(key);
    await putRawDraft(key, copy("legacy", "repaired", "A"));
    created.add(key);
  });

  it("says why a stored copy cannot be read, and leaves every byte of it", async () => {
    const text = mixedDocument(30_000, 9);
    const journal = async (name: string) => {
      const key = keyFor(name);
      expect(
        await indexedDbMarkdownDrafts.replace(
          key,
          undefined,
          copy("journal", type(text, random(10)), text),
        ),
      ).toBe(true);
      return key;
    };
    const kindOf = (key: string) =>
      createIndexedDbMarkdownDrafts()
        .read(key)
        .then(
          () => "read",
          (error: unknown) => recoveryCopyFailureKind(error),
        );
    const putRecord = (key: string, record: unknown, id: number) =>
      documentRecoveryDatabase.transaction(
        RECORDS,
        "readwrite",
        (transaction) =>
          new Promise<void>((resolve) => {
            if (record === undefined) transaction.objectStore(RECORDS).delete([key, id]);
            else transaction.objectStore(RECORDS).put(record, [key, id]);
            transaction.addEventListener("complete", () => resolve());
          }),
      );

    const missing = await journal("unreadable-missing-record");
    const firstId = ((await rawCopy(missing)).records[0] as { id: number }).id;
    await putRecord(missing, undefined, firstId);
    const corrupt = await journal("unreadable-corrupt-record");
    const record = (await rawCopy(corrupt)).records[0] as { id: number; text?: string };
    await putRecord(corrupt, { ...record, text: `x${record.text?.slice(1) ?? ""}` }, record.id);
    const newer = keyFor("unreadable-newer-format");
    await putRawDraft(newer, { recoveryJournal: 2, token: "future" });
    const foreign = keyFor("unreadable-foreign");
    await putRawDraft(foreign, ["not", "a", "checkpoint"]);
    const legacy = keyFor("unreadable-legacy");
    await putRawDraft(legacy, { token: "legacy", baselineSource: "A", baselineRevision: 1 });
    const rename = keyFor("unreadable-metadata-rename");
    const target = {
      environmentId: EnvironmentId.make("journal-test"),
      cwd: "/w",
      relativePath: "a",
    };
    await putRawDraft(rename, {
      kind: "file-rename",
      token: "rename",
      intent: { mutationId: "m", from: target, destination: { ...target, relativePath: "b" } },
    });
    const cases = [
      [missing, "damaged"],
      [corrupt, "damaged"],
      [newer, "unknown-format"],
      [foreign, "unknown-format"],
      [legacy, "damaged"],
      [rename, "owned"],
    ] as const;
    const before = await Promise.all(cases.map(([key]) => rawCopy(key)));
    for (const [key, kind] of cases) expect(await kindOf(key), key).toBe(kind);
    expect(await Promise.all(cases.map(([key]) => rawCopy(key)))).toEqual(before);

    const outage = createIndexedDbMarkdownDrafts({
      transaction: () => Promise.reject(new DOMException("closing", "InvalidStateError")),
    });
    const failure = await outage.read(missing).catch((error: unknown) => error);
    expect(recoveryCopyFailureKind(failure)).toBe("unavailable");
    // The sentence is fixed; what storage said stays in the cause, for logs.
    expect((failure as Error).message).not.toContain("closing");

    // Restore readable copies so cleanup can remove them.
    for (const [key] of cases) await putRawDraft(key, copy("cleanup", "A", "A"));
  });

  it("keeps a pre-journal copy intact when its migration fails, and migrates it on retry", async () => {
    const key = keyFor("journal-legacy-retry");
    const baseline = mixedDocument(50_000, 23);
    const draft = type(baseline, random(24));
    const target = {
      environmentId: EnvironmentId.make("journal-test"),
      cwd: "/workspace",
      relativePath: "paper.tex",
    };
    const legacy = copy("legacy", draft, baseline, {
      publicationSource: draft,
      publicationIntent: intentFor(draft),
      renameIntent: {
        mutationId: "rename",
        from: target,
        destination: { ...target, relativePath: "moved.tex" },
        expectedRevision: "r-base",
        baselineSource: baseline,
        source: draft,
        draftSource: draft,
      },
      genericSaveState: {
        editRevision: 2,
        confirmedEditRevision: 1,
        failureKind: "transient",
        acceptedMissingHold: false,
        unchangedRefusal: false,
        recoveryReceiptPending: false,
        resolvedRecoveryId: null,
        authorizedRecovery: null,
        pendingReview: null,
      },
    });
    await putRawDraft(key, legacy);
    const store = createIndexedDbMarkdownDrafts();
    const read = await store.read(key);
    expect(read).toEqual(decoded(legacy));
    const next = { ...read!, token: "journal", draftSource: type(draft, random(25)) };
    const put = failing("part");
    await expect(store.replace(key, "legacy", next)).rejects.toBeDefined();
    put.mockRestore();
    // Nothing of the failed migration landed: the old record and no journal records.
    expect(await rawCopy(key)).toEqual({ head: legacy, records: [] });
    expect(await createIndexedDbMarkdownDrafts().read(key)).toEqual(decoded(legacy));
    expect(await store.replace(key, "legacy", next)).toBe(true);
    expect((await rawCopy(key)).head).toMatchObject({ recoveryJournal: 1 });
    expect(await createIndexedDbMarkdownDrafts().read(key)).toEqual(next);
  });

  it("counts gradual growth against the database total without scanning on every write", async () => {
    const bounded = createIndexedDbMarkdownDrafts(undefined, { totalBytes: 4 * 1024 * 1024 });
    const other = keyFor("journal-growth-other");
    const key = keyFor("journal-growth");
    const resident = mixedDocument(600_000, 26);
    expect(await bounded.replace(other, undefined, copy("o", resident, resident))).toBe(true);
    const baseline = mixedDocument(20_000, 27);
    expect(await bounded.replace(key, undefined, copy("g0", baseline, baseline))).toBe(true);
    const getAll = vi.spyOn(IDBObjectStore.prototype, "getAll");
    // Typing inside the copy's reservation never reads the other copies.
    const next = random(28);
    let draft = baseline;
    let step = 0;
    for (; step < 20; step++) {
      draft = type(draft, next);
      expect(await bounded.replace(key, `g${step}`, copy(`g${step + 1}`, draft, baseline))).toBe(
        true,
      );
    }
    expect(
      getAll.mock.contexts.filter((store) => (store as IDBObjectStore).name === "drafts"),
    ).toEqual([]);
    // Then it grows by pastes far below 1 MiB each, until the total refuses one.
    let refused: unknown;
    let accepted = draft;
    let growth = 0;
    for (let paste = 0; paste < 40 && refused === undefined; paste++) {
      const before = ((await rawCopy(key)).head as { bytes: number }).bytes;
      draft = `${draft}${mixedDocument(60_000, 100 + paste)}`;
      try {
        await bounded.replace(key, `g${step}`, copy(`g${step + 1}`, draft, baseline));
        step++;
        accepted = draft;
        growth = Math.max(growth, ((await rawCopy(key)).head as { bytes: number }).bytes - before);
      } catch (error) {
        refused = error;
      }
    }
    expect(growth).toBeLessThan(1024 * 1024);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toContain("storage is full");
    // Only outgrowing the reservation scans the heads, not every paste.
    const scans = () =>
      getAll.mock.contexts.filter((store) => (store as IDBObjectStore).name === "drafts").length;
    expect(scans()).toBeGreaterThan(0);
    expect(scans()).toBeLessThan(step - 20);
    const shares = await Promise.all(
      [key, other].map(
        async (name) => ((await rawCopy(name)).head as { reserved: number }).reserved,
      ),
    );
    expect(shares[0]! + shares[1]!).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect((await bounded.read(key))?.draftSource).toBe(accepted);
    // Freeing the other copy lets this one grow again.
    expect(await bounded.replace(other, "o", undefined)).toBe(true);
    expect(await bounded.replace(key, `g${step}`, copy(`g${step + 1}`, draft, baseline))).toBe(
      true,
    );
  });

  it("lets two processes alternate one copy without trusting a stale layout", async () => {
    const key = keyFor("journal-two-processes");
    const first = createIndexedDbMarkdownDrafts();
    const second = createIndexedDbMarkdownDrafts();
    const baseline = mixedDocument(20_000, 19);
    const next = random(20);
    let draft = baseline;
    expect(await first.replace(key, undefined, copy("a1", draft, baseline))).toBe(true);
    draft = type(draft, next);
    expect(await first.replace(key, "a1", copy("a2", draft, baseline))).toBe(true);
    expect((await second.read(key))?.draftSource).toBe(draft);
    draft = type(draft, next);
    expect(await second.replace(key, "a2", copy("b1", draft, baseline))).toBe(true);
    // The first process still holds the state of a2; its old token no longer owns the copy.
    expect(await first.replace(key, "a2", copy("a3", type(draft, next), baseline))).toBe(false);
    draft = type(draft, next);
    expect(await first.replace(key, "b1", copy("a3", draft, baseline))).toBe(true);
    expect(await createIndexedDbMarkdownDrafts().read(key)).toMatchObject({
      token: "a3",
      draftSource: draft,
    });
    expect(await second.replace(key, "a3", copy("b2", "short", baseline))).toBe(true);
    expect((await first.read(key))?.draftSource).toBe("short");
  });
});
