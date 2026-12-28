import { describe, expect, it } from "vitest";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { SourceSessionHistory } from "./sourceSessionHistory";
import { composeLatexSourceEdits } from "./LatexSourceStep";

const before = "A\r\n% opaque 🚲\nB\n";
const after = before.replace("🚲", "🚀");
const base = { documentId: "a", path: "a.tex", editVersion: 1 };
const owner = { ...base, editVersion: 2 };
function fixture() {
  let state = { draftSource: before, editVersion: 1 };
  let pending = false;
  const lease = {
    getSnapshot: () => state,
    getPendingInput: () => (pending ? {} : null),
    documentId: base.documentId,
    target: { relativePath: base.path },
  } as unknown as MarkdownPersistenceLease;
  const history = new SourceSessionHistory(lease);
  return {
    history,
    change(text: string, extra = {}) {
      const previous = lease.getSnapshot();
      state = { draftSource: text, editVersion: state.editVersion + 1, ...extra };
      history.accepted(lease, previous, text);
    },
    block() {
      pending = true;
    },
    set(extra: object) {
      state = { ...state, ...extra };
    },
    take: () => history.take(base, owner, before, after, "A\nB", "A\nB"),
  };
}
describe("accepted Source projection in Visual history", () => {
  it("inverts exact physical bytes even when the visible tree is unchanged", () => {
    const f = fixture();
    f.change(after);
    const action = f.take()!;
    const undo = action.inverse!.physical![0]!;
    const redo = action.edit!.physical![0]!;
    expect(undo.documentId).toBe("a");
    expect(applyDocumentSourcePatches(after, undo.patches)).toBe(before);
    expect(applyDocumentSourcePatches(before, redo.patches)).toBe(after);
    expect(f.take()).toBeNull();
  });

  it("requires a complete matching linked pair with no sibling ABA, repeated owner or skipped edit", () => {
    const root = { documentId: "root", path: "root.tex", editVersion: 0, contents: "Root" };
    const first = { ...base, contents: before },
      last = { ...owner, contents: after };
    const lease = (file: typeof first) =>
      ({
        documentId: file.documentId,
        target: { relativePath: file.path },
        getSnapshot: () => ({ draftSource: file.contents, editVersion: file.editVersion }),
        getPendingInput: () => null,
      }) as unknown as MarkdownPersistenceLease;
    const take = (files: (typeof first)[]) => {
      const stack = new SourceSessionHistory(lease(root));
      stack.accepted(lease(last), lease(first).getSnapshot(), after);
      return stack.take(
        { ...root, files: [root, first] },
        { ...root, files },
        root.contents,
        root.contents,
        "project",
        "project",
      );
    };
    expect(take([root, last])?.inverse?.physical?.[0]?.documentId).toBe(base.documentId);
    expect(take([{ ...root, editVersion: 2 }, last])).toBeNull();
    expect(take([root, { ...last, documentId: "replacement" }])).toBeNull();
    expect(take([last, last])).toBeNull();
    expect(take([root])).toBeNull();
  });

  it("combines only adjacent unprojected accepts and composes grouped inverse steps", () => {
    const f = fixture();
    f.change(after);
    const first = f.take()!;
    f.change(after + "X");
    f.change(after + "XY");
    const second = f.history.take(
      owner,
      { ...base, editVersion: 4 },
      after,
      after + "XY",
      "A\nB",
      "A\nB\nXY",
    )!;
    const group = composeLatexSourceEdits("A\nB\nXY", [second.inverse!, first.inverse!])!;
    expect(applyDocumentSourcePatches(after + "XY", group.physical![0]!.patches)).toBe(before);
  });

  // regression: what was typed while a choice waited could not be undone
  it("records an edit over a held conflict only while that conflict stays the same", () => {
    const held = { conflict: { externalSource: "theirs", externalRevision: "r2" } };
    const reread = { conflict: { ...held.conflict } };
    const newer = { conflict: { externalSource: "newer", externalRevision: "r3" } };
    const record = (from: object, to: object, taken: object) => {
      const f = fixture();
      f.set(from);
      f.change(after, to);
      f.set(taken);
      return f.take();
    };
    const undo = record(held, held, reread)!.inverse!.physical![0]!;
    expect(applyDocumentSourcePatches(after, undo.patches)).toBe(before);
    expect(record(held, newer, newer)).toBeNull();
    expect(record(held, held, newer)).toBeNull();
    expect(record(held, held, { conflict: null })).toBeNull();
    expect(record({}, {}, held)).toBeNull();
    expect(record(held, held, { ...held, editingBlocked: true })).toBeNull();
  });

  it("restores the exact text from before an edit made while the save keeps failing", () => {
    const f = fixture();
    const failing = { error: "locked" };
    f.set(failing);
    f.change(after, failing);
    const action = f.take()!;
    const undo = action.inverse!.physical![0]!;
    expect(undo).toMatchObject({ documentId: "a", path: "a.tex", source: after });
    expect(applyDocumentSourcePatches(after, undo.patches)).toBe(before);
    expect(applyDocumentSourcePatches(before, action.edit!.physical![0]!.patches)).toBe(after);
    expect(f.take()).toBeNull();
  });

  type Fixture = ReturnType<typeof fixture>;
  const takeFrom =
    (current: typeof owner | undefined, start = before) =>
    ({ history }: Fixture) =>
      history.take(base, current, start, after, "", "");
  it.each<[string, (f: Fixture) => void, ((f: Fixture) => unknown)?]>([
    ...[
      { editingBlocked: true },
      { conflict: {} },
      { editVersion: 3 },
      { draftSource: "external" },
    ].flatMap((extra): [string, (f: Fixture) => void][] => [
      [`an accept recorded with ${JSON.stringify(extra)}`, (f) => f.change(after, extra)],
      [
        `a version since changed to ${JSON.stringify(extra)}`,
        (f) => {
          f.change(after);
          f.set(extra);
        },
      ],
    ]),
    [
      "pending input",
      (f) => {
        f.change(after);
        f.block();
      },
    ],
    ["no owner", (f) => f.change(after), takeFrom(undefined)],
    ["another document", (f) => f.change(after), takeFrom({ ...owner, documentId: "other" })],
    ["another path", (f) => f.change(after), takeFrom({ ...owner, path: "b.tex" })],
    ["a stale projection", (f) => f.change(after), takeFrom(owner, before.trim())],
    [
      "a skipped version that came back",
      (f) => {
        f.change(after);
        f.set({ editVersion: 4 });
        f.change(after + "!");
      },
      ({ history }) =>
        history.take(owner, { ...owner, editVersion: 5 }, after, after + "!", "", ""),
    ],
  ])("refuses %s, and offers nothing afterwards", (_name, prepare, take = (f) => f.take()) => {
    const f = fixture();
    prepare(f);
    expect(take(f)).toBeNull();
    expect(f.take()).toBeNull();
  });
});

it("leaves a chapter native until a shared owner registers and never replays a stale branch", () => {
  const { history } = fixture();
  history.registerHistory(null);
  expect(history.ownsHistory).toBe(false);
  history.registerHistory((redo) => !redo);
  expect(history.ownsHistory).toBe(true);
  expect(history.replay(false)).toBe(true);
  history.registerHistory(null);
  expect(history.ownsHistory).toBe(true);
  expect(history.replay(false)).toBe(false);
  history.registerHistory((redo) => redo);
  expect(history.replay(true)).toBe(true);
  expect(fixture().history.ownsHistory).toBe(false);
});

it("retires a shared route only on settled ineligibility and isolates fresh native undo", () => {
  const { history } = fixture();
  const changes: number[] = [];
  const stop = history.subscribeHistory(() => changes.push(history.historyState().generation));
  history.registerHistory(() => true);
  history.resumeNative();
  expect(history.ownsHistory).toBe(true);
  history.registerHistory(null);
  expect(history.ownsHistory).toBe(true);
  history.resumeNative();
  expect(history.historyState()).toEqual({ shared: false, generation: 1 });
  history.resumeNative();
  history.registerHistory(() => false);
  history.registerHistory(null);
  history.resumeNative();
  stop();
  expect(changes).toEqual([0, 1, 1, 2]);
});
