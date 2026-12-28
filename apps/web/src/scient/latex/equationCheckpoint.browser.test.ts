import { randomUUID } from "~/lib/utils";
import { expect, it, vi } from "vite-plus/test";
import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import {
  heldKeys,
  recordGesture,
  retainEquationDatabase,
  retireHeldKey,
} from "./equationCheckpoint";
import { discardHeldKey, readStoredRecovery, restoreHeldKeys } from "./visualRecovery";

it("keeps separate interactions, refuses stale discard and never replays held keys", async () => {
  const key = randomUUID();
  const warning = vi.fn();
  const one = recordGesture(key, "first", warning);
  one.record("7");
  await restoreHeldKeys(key);
  const old = readStoredRecovery(key)!;
  one.record("78");
  expect(await discardHeldKey(key, old)).toBe(false);
  await restoreHeldKeys(key);
  const next = readStoredRecovery(key)!;
  expect(next.text).toBe("78");
  const two = recordGesture(key, "second", warning);
  two.record("7");
  await restoreHeldKeys(key);
  expect(await discardHeldKey(key, next)).toBe(true);
  await restoreHeldKeys(key);
  expect((await heldKeys(key)).map((row) => row.id)).toEqual(["second"]);
  expect(readStoredRecovery(key)?.source).toBeNull();
  expect(await discardHeldKey(key, readStoredRecovery(key)!)).toBe(true);
  expect(await heldKeys(key)).toEqual([]);
  expect(readStoredRecovery(key)).toBeNull();
  expect(warning).not.toHaveBeenCalled();
});

it.each(["undo", "later edit"])(
  "retires accepted keys only at a confirmed successor after %s",
  async (kind) => {
    const key = randomUUID();
    const writer = recordGesture(key, "chapter", vi.fn());
    writer.record("7");
    let notify = () => {};
    let state = {
      editVersion: 1,
      pending: true,
      currentMissing: false,
      baselineRevision: "a",
      draftSource: "27",
      baselineSource: "2",
    };
    const owner = {
      target: { relativePath: "chapter.tex" },
      getSnapshot: () => state,
      subscribe: (fn: () => void) => {
        notify = fn;
        return () => {
          notify = () => {};
        };
      },
    } as unknown as MarkdownPersistenceLease;
    expect(await writer.accepted(owner, "27")).toBe(true);
    expect((await heldKeys(key))[0]?.accepted).toEqual({ path: "chapter.tex", source: "27" });
    state = {
      ...state,
      editVersion: 2,
      draftSource: kind === "undo" ? "2" : "278",
      pending: kind !== "undo",
    };
    notify();
    if (kind !== "undo") {
      state = { ...state, baselineRevision: "b", baselineSource: "27" };
      notify();
      expect((await heldKeys(key))[0]?.accepted?.source).toBe("278");
      state = {
        ...state,
        baselineRevision: "c",
        baselineSource: "278",
        pending: false,
        currentMissing: true,
      };
      notify();
      expect((await heldKeys(key))[0]?.accepted?.source).toBe("278");
      state = { ...state, currentMissing: false };
      notify();
    }
    expect(await heldKeys(key)).toEqual([]);
    await restoreHeldKeys(key);
    expect(readStoredRecovery(key)).toBeNull();
  },
);

it("submits the first key immediately and refuses duplicate gesture IDs across editors", async () => {
  const key = randomUUID();
  const first = retainEquationDatabase();
  const second = retainEquationDatabase();
  try {
    await heldKeys(key);
    first();
    const add = vi.spyOn(IDBObjectStore.prototype, "add");
    const owner = recordGesture(key, "first", vi.fn());
    try {
      owner.record("7");
      expect(add).toHaveBeenCalledOnce();
    } finally {
      add.mockRestore();
    }
    expect(await owner.settled()).toBe(true);
    const warning = vi.fn();
    const duplicate = recordGesture(key, "first", warning);
    duplicate.record("8");
    expect(await duplicate.settled()).toBe(false);
    expect(warning).toHaveBeenCalledOnce();
    expect(await heldKeys(key)).toEqual([owner.current()]);
    expect(await retireHeldKey(owner.current()!)).toBe(true);
  } finally {
    second();
  }
});

it("signals storage failure and retains the exact key in the receiver", async () => {
  const warning = vi.fn();
  const writer = recordGesture(randomUUID(), "blocked", warning);
  const blocked = vi.spyOn(IDBFactory.prototype, "open").mockImplementationOnce(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  try {
    writer.record("7");
    expect(await writer.settled()).toBe(false);
    expect(warning).toHaveBeenCalledOnce();
    expect(writer.current()?.text).toBe("7");
  } finally {
    blocked.mockRestore();
  }
  writer.record("78");
  expect(await writer.settled()).toBe(true);
  expect(warning.mock.calls).toEqual([[true], [false]]);
  expect(await retireHeldKey(writer.current()!)).toBe(true);
});
