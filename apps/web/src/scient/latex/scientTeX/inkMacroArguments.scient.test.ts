import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";
import { createInkSession } from "./inkDocument";
import { rangeFixture } from "../scientTeXRangeFixture";
import { SourceSessionHistory } from "../sourceSessionHistory";
import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";

const source = String.raw`\documentclass{article}
\newcommand{\entry}[2]{\paragraph{Topic #1.}A #2 result.}
\begin{document}
\entry{Same}{Same}

\entry{Other}{Same}

Following text.
\end{document}`;

it("edits literal arguments in a generated heading and paragraph, restoring the exact call", () => {
  const session = createScientexSession(source);
  const { paper } = session;
  expect(paper.block(0).fields.map((f) => f.text)).toEqual(["Same"]);
  expect(paper.block(1).fields.map((f) => f.text)).toEqual(["Same"]);
  const start = source.indexOf("{Same}") + 1;
  const heading = { block: 0, field: 0, caret: 0 };
  expect(session.offsetOfPoint(heading, 4)).toEqual({ from: start, to: start + 4 });
  expect(paper.replace(paper.revision, { ...heading, caret: 8 }, "Selected")).toBe(true);
  const first = source.replace("{Same}", "{Selected}");
  expect(session.source()).toBe(first);
  const prose = { block: 1, field: 0, caret: 0 };
  expect(session.offsetOfPoint(prose, 4)).toEqual({ from: start + 10, to: start + 14 });
  expect(paper.replace(paper.revision, { ...prose, caret: 5 }, "small")).toBe(true);
  const second = first.replace("{Same}", "{small}");
  expect(session.source()).toBe(second);
  expect(session.blockSource(0)?.source).toBe("\\entry{Selected}{small}");
  expect(session.blockSource(3)?.source).toBe("\\entry{Other}{Same}");
  expect(session.blockSource(4)?.from).toBe(second.indexOf("Following text."));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(first);
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(true)).toBe(true);
  expect(paper.history(true)).toBe(true);
  expect(session.source()).toBe(second);
});

it("never accepts syntax as a shared literal argument", () => {
  const repeated = source.replace("A #2 result.", "A #1 and #2 result.");
  const session = createScientexSession(repeated);
  const { paper } = session;
  expect(paper.block(0).fields.map((f) => f.text)).toEqual(["Same"]);
  expect(paper.block(1).fields.map((f) => f.text)).toEqual(["Same", "Same"]);
  for (const text of ["x}", "\\end{document}", "x\nx", "a".repeat(257)]) {
    expect(paper.replace(0, { block: 1, field: 0, caret: 1 }, text)).toBe(false);
  }
  expect(session.source()).toBe(repeated);
  expect(paper.canUndo).toBe(false);
});

it("clears and restores a field, rejects stale edits and keeps a shifted second call independent", () => {
  const session = createScientexSession(source);
  const { paper } = session;
  const from = { block: 0, field: 0, caret: 0 };
  expect(paper.replaceSelection?.(0, from, { ...from, caret: 4 }, "")).toBe(true);
  const cleared = source.replace("{Same}", "{}");
  expect(session.source()).toBe(cleared);
  expect(paper.replace(0, { ...from, caret: 1 }, "X")).toBe(false);
  expect(paper.replace(1, { ...from, block: 2, caret: 3 }, "New")).toBe(true);
  expect(session.source()).toBe(cleared.replace("{Other}", "{New}"));
  expect(paper.history(false)).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("maps repeated occurrences to one caller argument while preserving adjacent equal values", () => {
  const initial = source.replace("A #2 result.", "A #1 and #2 and #1 result.");
  const session = createScientexSession(initial);
  const { paper } = session;
  const a = { block: 0, field: 0, caret: 0 };
  const b = { block: 1, field: 2, caret: 0 };
  const second = { block: 1, field: 1, caret: 0 };
  expect(session.offsetOfPoint(a, 4)).toEqual(session.offsetOfPoint(b, 4));
  expect(session.offsetOfPoint(a, 4)).not.toEqual(session.offsetOfPoint(second, 4));
  expect(paper.replace(0, { ...b, caret: 7 }, "Updated")).toBe(true);
  expect(session.source()).toBe(initial.replace("{Same}", "{Updated}"));
  expect(paper.block(0).fields[0]?.text).toBe("Updated");
  expect(paper.block(1).fields.map((f) => f.text)).toEqual(["Updated", "Same", "Updated"]);
  expect(paper.replaceSelection?.(1, a, { ...a, caret: 7 }, "")).toBe(true);
  expect(paper.block(1).fields.map((f) => f.text)).toEqual(["", "Same", ""]);
  expect(new Set(paper.block(1).fields.map((f) => f.from)).size).toBe(3);
  expect(paper.replace(2, { ...second, caret: 1 }, "Z")).toBe(true);
  const final = initial.replace("{Same}{Same}", "{}{Z}");
  expect(session.source()).toBe(final);
  expect(session.blockSource(2)?.from).toBe(final.indexOf("\\entry{Other}"));
  for (let i = 0; i < 3; i++) expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(initial);
  for (let i = 0; i < 3; i++) expect(paper.history(true)).toBe(true);
  expect(session.source()).toBe(final);
});

it("edits a computed display through its exact invocation and adopts an external edit once", () => {
  const f = rangeFixture(
    "\\entry{A}\r\n\r\nAfter.",
    "\\newcommand{\\entry}[1]{\\paragraph{Topic #1.}\\begin{equation}x=#1\\end{equation}}\r\n",
  );
  const identity = { documentId: "paper.tex", path: "paper.tex", editVersion: 0 };
  const lease = {
    documentId: identity.documentId,
    target: { relativePath: identity.path },
    getSnapshot: () => ({ draftSource: f.read().document.source, editVersion: f.writes.length }),
    getPendingInput: () => null,
  } as unknown as MarkdownPersistenceLease;
  const history = new SourceSessionHistory(lease);
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
    history,
    identity,
  });
  history.registerHistory(session.paper.history);
  const before = session.current();
  expect(session.paper.block(1).generatedInvocation).toBe(true);
  expect(session.paper.block(1).fields).toHaveLength(0);
  expect(session.editInvocation(1, "\\entry{Long}", before)).toBe(true);
  expect(session.editInvocation(1, "\\entry{Stale}", before)).toBe(false);
  expect(session.editInvocation(1, "\\entry{B}\\entry{C}", session.current())).toBeUndefined();
  expect(session.paper.block(0).fields[0]?.text).toBe("Long");
  const old = lease.getSnapshot();
  const at = old.draftSource.indexOf("{Long}") + 1;
  expect(at).toBeGreaterThan(0);
  f.editSource(at, at + 4, "B");
  history.accepted(lease, old, f.read().document.source);
  expect(
    session.adopt(
      f.read().editorSnapshot,
      { ...identity, editVersion: 1 },
      { ...identity, editVersion: 2 },
    ),
  ).toBe(true);
  expect(f.writes).toHaveLength(2);
  expect(session.paper.block(0).fields[0]?.text).toBe("B");
  expect(session.blockSource(1)?.source).toBe("\\entry{B}");
  expect(history.replay(false)).toBe(true);
  expect(session.current().source).toBe(old.draftSource);
  expect(session.paper.history(false)).toBe(true);
  expect(session.current().source).toBe(f.initial);
  expect(session.paper.history(true)).toBe(true);
  expect(session.paper.history(true)).toBe(true);
  expect(session.current().source).toBe(f.initial.replace("{A}", "{B}"));
});
