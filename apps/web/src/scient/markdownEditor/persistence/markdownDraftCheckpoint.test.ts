import { DocumentPersistenceCoordinator } from "@scientfactory/scient-document";
import "fake-indexeddb/auto";
import { reconcileMarkdown } from "@scientfactory/scient-markdown";
import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  CHECKPOINT_RETRY_FIRST_MS,
  CHECKPOINT_RETRY_MAX_MS,
  indexedDbMarkdownDrafts,
  checkpointHoldsNothing,
  MarkdownDraftCheckpointWriter,
  RecoveryCopyFailure,
  recoveryCopyFailureKind,
  type MarkdownDraftCheckpoint,
  type MarkdownDraftCheckpointStore,
  type MetadataFileRenameCheckpoint,
} from "./markdownDraftCheckpoint";

function memoryStore(initial?: MarkdownDraftCheckpoint) {
  let value = initial;
  const store: MarkdownDraftCheckpointStore = {
    read: vi.fn(async () => value),
    replace: vi.fn(async (_key, expected, next) => {
      if (value?.token !== expected) return false;
      value = next;
      return true;
    }),
  };
  return { store, value: () => value };
}
function snapshot(draftSource = "A", baselineSource = "A") {
  return new DocumentPersistenceCoordinator({
    reconcile: reconcileMarkdown,
    source: baselineSource,
    revision: `r${baselineSource}`,
    draftSource,
    write: async () => ({ revision: "unused" }),
    read: async () => ({ source: "A", revision: "rA" }),
    classifyFailure: () => "terminal",
    debounceMs: 60_000,
  }).getSnapshot();
}
function conflicted(draftSource: string, baselineSource: string, external: string) {
  return {
    ...snapshot(draftSource, baselineSource),
    conflict: { externalSource: external, externalRevision: `r${external}` },
    pending: true,
  };
}
describe("Markdown recovery checkpoint", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  it("retains the newest typing copy and removes only its acknowledged draft", async () => {
    const { store, value } = memoryStore();
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(snapshot("B"));
    writer.update(snapshot("C"));
    await vi.advanceTimersByTimeAsync(200);
    expect(value()?.draftSource).toBe("C");
    writer.update(snapshot("C", "C"));
    await vi.advanceTimersByTimeAsync(200);
    expect(value()).toBeUndefined();
  });
  it("checks who has the copy while typing keeps writing it", async () => {
    const { store } = memoryStore();
    const status = vi.fn();
    let commit = () => {};
    const writer = new MarkdownDraftCheckpointWriter(
      "file",
      {
        ...store,
        replace: async (...args) => {
          await new Promise<void>((resolve) => (commit = resolve));
          return store.replace(...args);
        },
      },
      undefined,
      { onStatus: status },
    );
    const type = async (text: string) => {
      writer.update(snapshot(text));
      await vi.advanceTimersByTimeAsync(200);
    };
    await type("B");
    const checked = vi.fn();
    void writer.noticeTaken().then(checked);
    // Each copy that lands is followed by one with what was typed meanwhile.
    for (const text of ["C", "D", "E"]) {
      await type(text);
      commit();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(checked).toHaveBeenCalled();
    expect(status).not.toHaveBeenCalledWith("owned");
  });
  it("keeps a newer draft when an older file write is acknowledged", async () => {
    const { store, value } = memoryStore();
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(200);
    writer.update(snapshot("C", "B"));
    await vi.advanceTimersByTimeAsync(200);
    expect(value()).toMatchObject({ baselineSource: "B", draftSource: "C" });
  });
  it("records whether a conflict was open, including a conflict-only change", async () => {
    const { store, value } = memoryStore();
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(200);
    expect(value()).toMatchObject({ draftSource: "B", conflict: false });
    // Same sources; only the conflict appears. It must still be written.
    writer.update(conflicted("B", "A", "C"));
    await vi.advanceTimersByTimeAsync(200);
    expect(value()).toMatchObject({ draftSource: "B", conflict: true });
    // Undo back to the baseline while the conflict stays open: still a conflict copy.
    writer.update(conflicted("A", "A", "C"));
    await vi.advanceTimersByTimeAsync(200);
    expect(value()).toMatchObject({ baselineSource: "A", draftSource: "A", conflict: true });
  });
  it("keeps attention when the user undoes back to the baseline and updates attention-only changes", async () => {
    const { store, value } = memoryStore();
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    const current = { ...snapshot("A"), pending: true };
    writer.update(current);
    await vi.advanceTimersByTimeAsync(200);
    writer.update({ ...current, attention: "recovery_required" });
    await vi.advanceTimersByTimeAsync(200);
    expect(value()).toMatchObject({
      baselineSource: "A",
      draftSource: "A",
      attention: "recovery_required",
    });
  });

  it("persists the recovery reference and refusal proof even when source equals baseline", async () => {
    const attention = {
      recoveryId: "checkpoint-review",
      mutationId: "mutation",
      retainedPaths: ["/private/A"],
      message: "Review.",
    };
    const writer = new MarkdownDraftCheckpointWriter("retained-metadata", indexedDbMarkdownDrafts);
    writer.update({
      ...snapshot("A"),
      pending: true,
      attention: "recovery_required",
      publicationAttention: attention,
      publicationOutcome: "retained-attention",
      attentionMutationId: "mutation",
    });
    await vi.advanceTimersByTimeAsync(200);
    const recovered = await indexedDbMarkdownDrafts.read("retained-metadata");
    expect(recovered).toMatchObject({
      draftSource: "A",
      baselineSource: "A",
      attention: "recovery_required",
      publicationAttention: attention,
      publicationOutcome: "retained-attention",
      attentionMutationId: "mutation",
    });
    await writer.retire();
  });

  it("retains a reviewed-missing draft equal to historical source through a durable round trip", async () => {
    const writer = new MarkdownDraftCheckpointWriter("missing-current", indexedDbMarkdownDrafts);
    writer.update({ ...snapshot("A"), currentMissing: true, pending: true });
    await vi.advanceTimersByTimeAsync(200);
    const recovered = await indexedDbMarkdownDrafts.read("missing-current");
    expect(recovered).toMatchObject({
      baselineSource: "A",
      draftSource: "A",
      currentMissing: true,
    });
    expect(await indexedDbMarkdownDrafts.read("missing-current")).toMatchObject({
      currentMissing: true,
    });
    await writer.retire();
  });

  it("retires after a copy already being written, then removes only its own copy", async () => {
    let finish!: () => void;
    let stored: MarkdownDraftCheckpoint | undefined;
    const store: MarkdownDraftCheckpointStore = {
      read: vi.fn(async () => stored),
      replace: vi.fn(async (_key, expected, next) => {
        if (next !== undefined) await new Promise<void>((done) => (finish = done));
        if (stored?.token !== expected) return false;
        stored = next;
        return true;
      }),
    };
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(200);
    // The write is paused inside the store when the document is renamed.
    let retired = false;
    const retiring = writer.retire().then(() => (retired = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(retired).toBe(false);
    finish();
    await retiring;
    expect(stored).toBeUndefined();
    // Nothing more is written for the old path.
    writer.update(snapshot("C"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(stored).toBeUndefined();
  });
  it("leaves a copy another editor replaced when retiring", async () => {
    const first: MarkdownDraftCheckpoint = {
      token: "old",
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "B",
    };
    const { store, value } = memoryStore(first);
    const writer = new MarkdownDraftCheckpointWriter("file", store, first);
    await store.replace("file", "old", { ...first, token: "other", draftSource: "C" });
    await writer.retire();
    expect(value()?.draftSource).toBe("C");
  });
  it("cannot remove or overwrite a checkpoint another editor has replaced", async () => {
    const first: MarkdownDraftCheckpoint = {
      token: "old",
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "B",
    };
    const { store, value } = memoryStore(first);
    const writer = new MarkdownDraftCheckpointWriter("file", store, first);
    await store.replace("file", "old", { ...first, token: "other", draftSource: "C" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    writer.update(snapshot("B", "B"));
    await vi.advanceTimersByTimeAsync(200);
    expect(value()?.draftSource).toBe("C");
    logged.mockRestore();
  });

  it("commits the exact intent immediately while ordinary draft copies remain coalesced", async () => {
    const { store, value } = memoryStore();
    const intent = { mutationId: "exact", source: "B", expectedRevision: "rA", editVersion: 1 };
    const pending = { ...snapshot("C"), publicationIntent: intent, publicationSource: "B" };
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(pending);
    expect(value()).toBeUndefined();
    await writer.flushPublication(pending);
    expect(value()).toMatchObject({
      baselineSource: "A",
      draftSource: "C",
      publicationIntent: intent,
      publicationSource: "B",
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.replace).toHaveBeenCalledOnce();
    expect(value()?.publicationIntent).toEqual(intent);
  });

  it("propagates strict storage errors and retains the pending source for an explicit retry", async () => {
    const { store, value } = memoryStore();
    let fail = true;
    const writer = new MarkdownDraftCheckpointWriter("file", {
      read: store.read,
      replace: async (...args) => {
        if (fail) throw new Error("quota");
        return store.replace(...args);
      },
    });
    const intent = {
      mutationId: "quota-intent",
      source: "B",
      expectedRevision: "rA",
      editVersion: 1,
    };
    const pending = { ...snapshot("B"), publicationIntent: intent, publicationSource: "B" };
    await expect(writer.flushPublication(pending)).rejects.toThrow("quota");
    expect(value()).toBeUndefined();
    fail = false;
    await writer.flushPublication(pending);
    expect(value()?.publicationIntent).toEqual(intent);
    expect(value()?.draftSource).toBe("B");
  });

  it("rejects publication when retirement begins while its durable transaction is active", async () => {
    const { store, value } = memoryStore();
    const commit = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const writer = new MarkdownDraftCheckpointWriter("file", {
      read: store.read,
      replace: async (...args) => {
        if (args[2] !== undefined) {
          entered.resolve();
          await commit.promise;
        }
        return store.replace(...args);
      },
    });
    const intent = {
      mutationId: "retired-intent",
      source: "B",
      expectedRevision: "rA",
      editVersion: 1,
    };
    const pending = { ...snapshot("B"), publicationIntent: intent, publicationSource: "B" };
    const publication = writer.flushPublication(pending);
    const rejected = expect(publication).rejects.toThrow("retired during admission");
    await entered.promise;
    const retiring = writer.retire();
    commit.resolve();
    await rejected;
    await retiring;
    expect(value()).toBeUndefined();
    await expect(writer.flushPublication(pending)).rejects.toThrow("has retired");
  });
});

it("commits IndexedDB compare-and-replace atomically across competing writers", async () => {
  const value = { token: "one", baselineSource: "A", baselineRevision: "rA", draftSource: "B" };
  expect(await indexedDbMarkdownDrafts.replace("atomic-test", undefined, value)).toBe(true);
  const outcomes = await Promise.all([
    indexedDbMarkdownDrafts.replace("atomic-test", "one", {
      ...value,
      token: "two",
      draftSource: "C",
    }),
    indexedDbMarkdownDrafts.replace("atomic-test", "one", undefined),
  ]);
  expect(outcomes.filter(Boolean)).toHaveLength(1);
  expect(await indexedDbMarkdownDrafts.read("atomic-test")).toMatchObject({
    token: "two",
    draftSource: "C",
  });
});

it("round-trips the conflict field and reads its absence as unknown", async () => {
  const value = {
    token: "conflict-field",
    baselineSource: "A",
    baselineRevision: "rA",
    draftSource: "A",
    conflict: true,
  };
  expect(await indexedDbMarkdownDrafts.replace("conflict-field", undefined, value)).toBe(true);
  expect(await indexedDbMarkdownDrafts.read("conflict-field")).toMatchObject({ conflict: true });
  const { conflict: _conflict, ...legacy } = { ...value, token: "legacy" };
  expect(await indexedDbMarkdownDrafts.replace("legacy-field", undefined, legacy)).toBe(true);
  expect(await indexedDbMarkdownDrafts.read("legacy-field")).not.toHaveProperty("conflict");
});

it("keeps opaque rename ownership, atomic CAS and quota refusal after its journal connection closes", async () => {
  const transactions = vi.spyOn(IDBDatabase.prototype, "transaction");
  const { readMetadataRename, replaceMetadataRename } = indexedDbMarkdownDrafts;
  if (readMetadataRename === undefined || replaceMetadataRename === undefined)
    throw new Error("The actual IndexedDB journal must support source-free rename intents.");
  const key = "physical-opaque-rename";
  const textKey = "physical-text-owner";
  const target = {
    environmentId: EnvironmentId.make("journal-test"),
    cwd: "/workspace",
    relativePath: "image.png",
  };
  const original: MetadataFileRenameCheckpoint = {
    kind: "file-rename",
    token: "original",
    intent: {
      mutationId: "opaque-move",
      from: target,
      destination: { ...target, relativePath: "renamed.png" },
      expectedRevision: "sha256:opaque",
    },
  };
  const text = { token: "text", baselineSource: "A", baselineRevision: "rA", draftSource: "B" };
  try {
    expect(await replaceMetadataRename(key, undefined, original)).toBe(true);
    const connection = transactions.mock.contexts.at(-1);
    if (!(connection instanceof IDBDatabase)) throw new Error("No journal transaction opened.");
    connection.close();
    expect(await readMetadataRename(key)).toEqual(original);
    const next = [
      { ...original, token: "first" },
      { ...original, token: "second" },
    ];
    const accepted = await Promise.all(
      next.map((value) => replaceMetadataRename(key, original.token, value)),
    );
    expect(accepted.filter(Boolean)).toHaveLength(1);
    const winner = next[accepted.indexOf(true)];
    if (winner === undefined)
      throw new Error("The competing checkpoint writers did not retain an owner.");
    await expect(indexedDbMarkdownDrafts.read(key)).rejects.toBeInstanceOf(Error);
    await expect(indexedDbMarkdownDrafts.replace(key, winner.token, text)).rejects.toBeInstanceOf(
      Error,
    );
    expect(await readMetadataRename(key)).toEqual(winner);
    await expect(
      replaceMetadataRename(key, winner.token, {
        ...winner,
        token: "oversized",
        intent: {
          ...winner.intent,
          destination: { ...target, relativePath: "x".repeat(4 * 1024 * 1024) },
        },
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(await readMetadataRename(key)).toEqual(winner);
    expect(await indexedDbMarkdownDrafts.replace(textKey, undefined, text)).toBe(true);
    await expect(readMetadataRename(textKey)).rejects.toBeInstanceOf(Error);
    await expect(replaceMetadataRename(textKey, text.token, original)).rejects.toBeInstanceOf(
      Error,
    );
    expect(await indexedDbMarkdownDrafts.read(textKey)).toMatchObject(text);
  } finally {
    transactions.mockRestore();
    const metadata = await readMetadataRename(key);
    if (metadata !== undefined) await replaceMetadataRename(key, metadata.token, undefined);
    const textual = await indexedDbMarkdownDrafts.read(textKey);
    if (textual !== undefined)
      await indexedDbMarkdownDrafts.replace(textKey, textual.token, undefined);
  }
});

it("retains an accepted missing hold even when every source byte equals baseline", async () => {
  const key = "physical-generic-missing-hold";
  const held = {
    token: "held",
    baselineSource: "A",
    baselineRevision: "rA",
    draftSource: "A",
    conflict: false,
    genericSaveState: {
      editRevision: 0,
      confirmedEditRevision: 0,
      failureKind: null,
      acceptedMissingHold: true,
      unchangedRefusal: false,
      recoveryReceiptPending: false,
      resolvedRecoveryId: null,
      authorizedRecovery: null,
      pendingReview: null,
    },
  } satisfies MarkdownDraftCheckpoint;
  try {
    expect(await indexedDbMarkdownDrafts.replace(key, undefined, held)).toBe(true);
    const recovered = await indexedDbMarkdownDrafts.read(key);
    if (recovered === undefined) throw new Error("The accepted missing hold was discarded.");
    expect(checkpointHoldsNothing(recovered)).toBe(false);
    const released = {
      ...recovered,
      token: "released",
      genericSaveState: { ...held.genericSaveState, acceptedMissingHold: false },
    };
    expect(await indexedDbMarkdownDrafts.replace(key, recovered.token, released)).toBe(true);
    const settled = await indexedDbMarkdownDrafts.read(key);
    if (settled === undefined) throw new Error("The explicit hold transition lost its owner.");
    expect(checkpointHoldsNothing(settled)).toBe(true);
  } finally {
    const current = await indexedDbMarkdownDrafts.read(key);
    if (current !== undefined) await indexedDbMarkdownDrafts.replace(key, current.token, undefined);
  }
});

it("replays the exact ambiguous publication identity recovered from IndexedDB instead of generating another", async () => {
  let rejectWrite!: (error: unknown) => void;
  const coordinator = new DocumentPersistenceCoordinator({
    reconcile: reconcileMarkdown,
    source: "A",
    revision: "rA",
    write: () =>
      new Promise<{ revision: string }>((_resolve, reject) => {
        rejectWrite = reject;
      }),
    read: async () => ({ source: "B", revision: "rB" }),
    classifyFailure: () => "terminal",
  });
  coordinator.change("B");
  const saving = coordinator.flushNow();
  const pending = coordinator.getSnapshot();
  const value: MarkdownDraftCheckpoint = {
    token: "restart-identity",
    baselineSource: pending.baselineSource,
    baselineRevision: pending.baselineRevision,
    draftSource: pending.draftSource,
    publicationSource: pending.publicationSource,
    publicationIntent: pending.publicationIntent,
    conflict: false,
  };
  await indexedDbMarkdownDrafts.replace("restart-identity", undefined, value);
  const recovered = (await indexedDbMarkdownDrafts.read("restart-identity"))!;
  const replay = new DocumentPersistenceCoordinator({
    reconcile: reconcileMarkdown,
    source: recovered.baselineSource,
    revision: recovered.baselineRevision,
    draftSource: recovered.draftSource,
    initialPublication: recovered.publicationIntent!,
    write: async (intent) => {
      if (intent.mutationId !== pending.publicationIntent?.mutationId) throw "wrong-identity";
      throw "retained";
    },
    read: async () => ({ source: "B", revision: "rB" }),
    classifyFailure: (error) => (error === "retained" ? "recovery_required" : "terminal"),
  });
  expect(await replay.flushNow()).toBe(false);
  expect(replay.getSnapshot()).toMatchObject({
    baselineRevision: "rA",
    draftSource: "B",
    pending: true,
  });
  rejectWrite("disposed-process");
  expect(await saving).toBe(false);
});

describe("strict reviewed-current phase checkpoints", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  const attention = {
    recoveryId: "phase-review",
    mutationId: "old",
    retainedPaths: ["/private/A"],
    message: "Review.",
  };
  const authorization = { recoveryId: attention.recoveryId, currentRevision: "rC" };

  it("round-trips exact authorization and atomically settles it while keeping newer working source", async () => {
    const writer = new MarkdownDraftCheckpointWriter("authorized-phase", indexedDbMarkdownDrafts);
    const pending = {
      ...snapshot("local draft"),
      attention: "recovery_required" as const,
      publicationAttention: attention,
      authorizedCurrentReview: authorization,
    };
    await writer.flushAuthorizedCurrentReview(pending);
    const durable = await indexedDbMarkdownDrafts.read("authorized-phase");
    expect(durable).toMatchObject({
      authorizedCurrentReview: authorization,
      publicationAttention: attention,
      baselineSource: "A",
      draftSource: "local draft",
    });
    expect(checkpointHoldsNothing(durable!)).toBe(false);
    const restored = new MarkdownDraftCheckpointWriter(
      "authorized-phase",
      indexedDbMarkdownDrafts,
      durable,
    );
    await restored.flushAuthorizedCurrentReview({
      ...conflicted("newer working source", "C", "C"),
      authorizedCurrentReview: null,
      publicationAttention: null,
      attention: null,
    });
    expect(await indexedDbMarkdownDrafts.read("authorized-phase")).toMatchObject({
      authorizedCurrentReview: null,
      attention: null,
      publicationAttention: null,
      baselineSource: "C",
      draftSource: "newer working source",
      conflict: true,
    });
  });

  it("cannot erase another owner's phase or draft at authorization admission", async () => {
    const foreign = {
      token: "foreign",
      baselineSource: "foreign baseline",
      baselineRevision: "foreign revision",
      draftSource: "foreign draft",
      authorizedCurrentReview: authorization,
      publicationAttention: attention,
    };
    const { store, value } = memoryStore(foreign);
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    await expect(
      writer.flushAuthorizedCurrentReview({
        ...snapshot("my draft"),
        publicationAttention: attention,
        authorizedCurrentReview: authorization,
        attention: "recovery_required",
      }),
    ).rejects.toThrow();
    expect(value()).toEqual(foreign);
  });

  it("retirement during phase admission rejects confirmation permission without deleting the authorized working bytes", async () => {
    const { store, value } = memoryStore();
    const entered = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const writer = new MarkdownDraftCheckpointWriter("file", {
      read: store.read,
      replace: async (...args) => {
        if (args[2] !== undefined) {
          entered.resolve();
          await commit.promise;
        }
        return store.replace(...args);
      },
    });
    const pending = {
      ...snapshot("working source"),
      attention: "recovery_required" as const,
      publicationAttention: attention,
      authorizedCurrentReview: authorization,
    };
    writer.update(pending);
    const admitting = writer.flushAuthorizedCurrentReview(pending);
    const rejected = expect(admitting).rejects.toThrow();
    await entered.promise;
    const retiring = writer.retire();
    commit.resolve();
    await rejected;
    await retiring;
    expect(value()).toMatchObject({
      authorizedCurrentReview: authorization,
      publicationAttention: attention,
      draftSource: "working source",
    });
    await expect(writer.flushAuthorizedCurrentReview(pending)).rejects.toThrow();
    expect(value()?.draftSource).toBe("working source");
  });
});

describe("background copy retries", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  /** A memory store whose writes fail while `failing` is set. */
  function flakyStore(initial?: MarkdownDraftCheckpoint) {
    const memory = memoryStore(initial);
    const state = { failing: true, attempts: [] as Array<string | undefined> };
    const store: MarkdownDraftCheckpointStore = {
      read: memory.store.read,
      replace: vi.fn(async (key, expected, next) => {
        state.attempts.push(next?.draftSource);
        if (state.failing) throw new DOMException("offline", "UnknownError");
        return memory.store.replace(key, expected, next);
      }),
    };
    return { store, state, value: memory.value };
  }
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("retries a failed copy after a doubling wait with the newest text, then stops", async () => {
    const logged = quiet();
    const { store, state, value } = flakyStore();
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(200);
    expect(state.attempts).toEqual(["B"]);
    // Typing during the wait joins the retry instead of writing sooner.
    writer.update(snapshot("C"));
    await vi.advanceTimersByTimeAsync(CHECKPOINT_RETRY_FIRST_MS - 1);
    expect(state.attempts).toEqual(["B"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.attempts).toEqual(["B", "C"]);
    await vi.advanceTimersByTimeAsync(2 * CHECKPOINT_RETRY_FIRST_MS - 1);
    expect(state.attempts).toHaveLength(2);
    state.failing = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(state.attempts).toEqual(["B", "C", "C"]);
    expect(value()?.draftSource).toBe("C");
    await vi.advanceTimersByTimeAsync(10 * CHECKPOINT_RETRY_MAX_MS);
    expect(state.attempts).toHaveLength(3);
    // One report per failing streak, not one per attempt.
    expect(logged).toHaveBeenCalledOnce();
    // A later failure starts again from the first wait.
    state.failing = true;
    writer.update(snapshot("D"));
    await vi.advanceTimersByTimeAsync(200 + CHECKPOINT_RETRY_FIRST_MS);
    expect(state.attempts).toEqual(["B", "C", "C", "D", "D"]);
    logged.mockRestore();
  });

  it("keeps trying at a bounded pace while storage stays unavailable", async () => {
    const logged = quiet();
    const { store, state } = flakyStore();
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // 200 ms, then 1, 2, 4, 8, 16 s, then every 30 s.
    const expected = 6 + Math.floor((10 * 60_000 - 200 - 31_000) / CHECKPOINT_RETRY_MAX_MS);
    expect(state.attempts).toHaveLength(expected);
    expect(state.attempts.every((draft) => draft === "B")).toBe(true);
    logged.mockRestore();
  });

  it("waits for another editor's copy, then keeps its newest text", async () => {
    const logged = quiet();
    const { store, value } = memoryStore({
      token: "theirs",
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "theirs",
    });
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(5 * CHECKPOINT_RETRY_MAX_MS);
    writer.update(snapshot("C"));
    await vi.advanceTimersByTimeAsync(5 * CHECKPOINT_RETRY_MAX_MS);
    expect(value()?.draftSource).toBe("theirs");
    expect(writer.getStatus()).toBe("owned");
    await store.replace("file", "theirs", undefined);
    await vi.advanceTimersByTimeAsync(CHECKPOINT_RETRY_MAX_MS);
    expect(value()?.draftSource).toBe("C");
    expect(writer.getStatus()).toBeNull();
    logged.mockRestore();
  });

  it("never retries after the writer retires, or a strict admission fails", async () => {
    const logged = quiet();
    // Retirement during the wait drops the queued copy.
    const retiring = flakyStore();
    const retired = new MarkdownDraftCheckpointWriter("file", retiring.store);
    retired.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(200);
    await retired.retire();
    await vi.advanceTimersByTimeAsync(5 * CHECKPOINT_RETRY_MAX_MS);
    expect(retiring.state.attempts).toEqual(["B"]);

    // A strict admission reports its own failure and leaves the retry to its caller.
    const strict = flakyStore();
    const writer = new MarkdownDraftCheckpointWriter("file", strict.store);
    const intent = { mutationId: "strict", source: "B", expectedRevision: "rA", editVersion: 1 };
    const pending = { ...snapshot("B"), publicationIntent: intent, publicationSource: "B" };
    await expect(writer.flushPublication(pending)).rejects.toThrow("offline");
    await vi.advanceTimersByTimeAsync(5 * CHECKPOINT_RETRY_MAX_MS);
    expect(strict.state.attempts).toEqual(["B"]);
    expect(strict.value()).toBeUndefined();
    logged.mockRestore();
  });

  it("reports one status per failing episode and clears it once a copy is kept", async () => {
    const logged = quiet();
    const { store, state } = flakyStore();
    const statuses: Array<string | null> = [];
    const writer = new MarkdownDraftCheckpointWriter("file", store, undefined, {
      onStatus: (status) => statuses.push(status),
    });
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(200);
    // A single blip is retried before anyone is told.
    expect(statuses).toEqual([]);
    await vi.advanceTimersByTimeAsync(15 * CHECKPOINT_RETRY_FIRST_MS);
    expect(state.attempts.length).toBeGreaterThan(3);
    expect(statuses).toEqual(["unavailable"]);
    expect(writer.getStatus()).toBe("unavailable");
    state.failing = false;
    await vi.advanceTimersByTimeAsync(CHECKPOINT_RETRY_MAX_MS);
    expect(statuses).toEqual(["unavailable", null]);
    expect(writer.getStatus()).toBeNull();
    logged.mockRestore();
  });

  it("names a full quota, and never re-plans an unchanged copy that is over its budget", async () => {
    const logged = quiet();
    const memory = memoryStore();
    const attempts: string[] = [];
    const store: MarkdownDraftCheckpointStore = {
      read: memory.store.read,
      replace: async (key, expected, next) => {
        attempts.push(next?.draftSource ?? "");
        if ((next?.draftSource.length ?? 0) > 3)
          throw new RecoveryCopyFailure({ kind: "too-large", message: "over budget" });
        if (next?.draftSource === "Q")
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        return memory.store.replace(key, expected, next);
      },
    };
    const statuses: Array<string | null> = [];
    const writer = new MarkdownDraftCheckpointWriter("file", store, undefined, {
      onStatus: (status) => statuses.push(status),
    });
    writer.update(snapshot("huge"));
    await vi.advanceTimersByTimeAsync(200);
    expect(statuses).toEqual(["too-large"]);
    // The same text is not planned again, however long it waits.
    await vi.advanceTimersByTimeAsync(10 * CHECKPOINT_RETRY_MAX_MS);
    expect(attempts).toEqual(["huge"]);
    // Newer typing is tried once per backoff window, coalesced.
    writer.update(snapshot("huge1"));
    writer.update(snapshot("huge12"));
    await vi.advanceTimersByTimeAsync(CHECKPOINT_RETRY_FIRST_MS - 1);
    expect(attempts).toEqual(["huge"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toEqual(["huge", "huge12"]);
    writer.update(snapshot("Q"));
    await vi.advanceTimersByTimeAsync(2 * CHECKPOINT_RETRY_FIRST_MS);
    expect(attempts).toEqual(["huge", "huge12", "Q"]);
    expect(statuses).toEqual(["too-large", "full"]);
    writer.update(snapshot("ok"));
    await vi.advanceTimersByTimeAsync(4 * CHECKPOINT_RETRY_FIRST_MS);
    expect(memory.value()?.draftSource).toBe("ok");
    expect(statuses).toEqual(["too-large", "full", null]);
    logged.mockRestore();
  });

  it.each([
    ["newer text", () => snapshot("OK")],
    ["a state-only change", () => conflicted("TOOBIG", "A", "C")],
  ] as const)(
    "tries %s queued while an over-budget copy was being refused, after the backoff",
    async (_name, newer) => {
      const logged = quiet();
      const refusal = Promise.withResolvers<boolean>();
      const attempts: Array<{ draft: string | undefined; conflict: boolean | undefined }> = [];
      const statuses: Array<string | null> = [];
      const writer = new MarkdownDraftCheckpointWriter(
        "file",
        {
          read: async () => undefined,
          replace: async (_key, _token, next) => {
            attempts.push({ draft: next?.draftSource, conflict: next?.conflict });
            return attempts.length === 1 ? refusal.promise : true;
          },
        },
        undefined,
        { onStatus: (status) => statuses.push(status) },
      );
      writer.update(snapshot("TOOBIG"));
      await vi.advanceTimersByTimeAsync(201);
      const queued = newer();
      writer.update(queued);
      refusal.reject(new RecoveryCopyFailure({ kind: "too-large", message: "over budget" }));
      await vi.advanceTimersByTimeAsync(CHECKPOINT_RETRY_FIRST_MS - 1);
      expect(attempts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toEqual([
        { draft: "TOOBIG", conflict: false },
        { draft: queued.draftSource, conflict: queued.conflict !== null },
      ]);
      expect(statuses).toEqual(["too-large", null]);
      expect(writer.getStatus()).toBeNull();
      await vi.advanceTimersByTimeAsync(10 * CHECKPOINT_RETRY_MAX_MS);
      expect(attempts).toHaveLength(2);
      logged.mockRestore();
    },
  );

  it("does not write a failed copy again once a strict admission has superseded it", async () => {
    const logged = quiet();
    const { store, state, value } = flakyStore();
    const writer = new MarkdownDraftCheckpointWriter("file", store);
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(200);
    state.failing = false;
    const intent = { mutationId: "exact", source: "C", expectedRevision: "rA", editVersion: 2 };
    const pending = { ...snapshot("C"), publicationIntent: intent, publicationSource: "C" };
    await writer.flushPublication(pending);
    await vi.advanceTimersByTimeAsync(5 * CHECKPOINT_RETRY_MAX_MS);
    expect(state.attempts).toEqual(["B", "C"]);
    expect(value()).toMatchObject({ draftSource: "C", publicationIntent: intent });
    logged.mockRestore();
  });
});

describe("a recovery copy that could not be read at open", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  const unreadable = (kind: RecoveryCopyFailure["kind"]) =>
    new RecoveryCopyFailure({ kind, message: `copy is ${kind}` });
  const intent = { mutationId: "after-open", source: "B", expectedRevision: "rA", editVersion: 1 };
  const pending = () => ({ ...snapshot("B"), publicationIntent: intent, publicationSource: "B" });

  it.each(["damaged", "unknown-format", "owned"] as const)(
    "refuses every admission and touches nothing while the copy is %s",
    async (kind) => {
      const store: MarkdownDraftCheckpointStore = {
        read: vi.fn(async () => {
          throw unreadable(kind);
        }),
        replace: vi.fn(async () => true),
      };
      const writer = new MarkdownDraftCheckpointWriter("file", store, undefined, {
        unreadable: unreadable(kind),
      });
      expect(writer.getStatus()).toBe(kind);
      writer.update(snapshot("B"));
      await vi.advanceTimersByTimeAsync(5 * CHECKPOINT_RETRY_MAX_MS);
      expect(store.read).not.toHaveBeenCalled();
      const refused = await writer.flushPublication(pending()).catch((error: unknown) => error);
      expect(recoveryCopyFailureKind(refused)).toBe(kind);
      // An explicit retry reads again, once per attempt.
      await expect(writer.flushPublication(pending())).rejects.toThrow(`copy is ${kind}`);
      expect(store.read).toHaveBeenCalledTimes(2);
      await expect(
        writer.flushRename(snapshot("B"), {
          mutationId: "rename",
          from: { environmentId: "e" as never, cwd: "/", relativePath: "a.md" },
          destination: { environmentId: "e" as never, cwd: "/", relativePath: "b.md" },
          expectedRevision: "rA",
          baselineSource: "A",
          source: "A",
          draftSource: "B",
        }),
      ).rejects.toThrow(`copy is ${kind}`);
      await writer.retire();
      expect(store.replace).not.toHaveBeenCalled();
    },
  );

  it("goes on once a reread finds the copy gone, then writes the newest state", async () => {
    const { store, value } = memoryStore();
    const writer = new MarkdownDraftCheckpointWriter("file", store, undefined, {
      unreadable: unreadable("unavailable"),
    });
    writer.update(snapshot("B"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.replace).not.toHaveBeenCalled();
    await writer.flushPublication(pending());
    expect(value()).toMatchObject({ draftSource: "B", publicationIntent: intent });
  });

  it("takes over a reread copy only when it holds nothing", async () => {
    const empty = memoryStore({
      token: "empty",
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "A",
      conflict: false,
    });
    const takes = new MarkdownDraftCheckpointWriter("file", empty.store, undefined, {
      unreadable: unreadable("unavailable"),
    });
    await takes.flushPublication(pending());
    expect(empty.value()).toMatchObject({ draftSource: "B", publicationIntent: intent });

    const held = {
      token: "held",
      baselineSource: "A",
      baselineRevision: "rA",
      draftSource: "unsaved elsewhere",
      conflict: false,
    };
    const holding = memoryStore(held);
    const refuses = new MarkdownDraftCheckpointWriter("file", holding.store, undefined, {
      unreadable: unreadable("unavailable"),
    });
    const refused = await refuses.flushPublication(pending()).catch((error: unknown) => error);
    expect(recoveryCopyFailureKind(refused)).toBe("unreviewed");
    expect(holding.store.replace).not.toHaveBeenCalled();
    expect(holding.value()).toBe(held);
  });
});
