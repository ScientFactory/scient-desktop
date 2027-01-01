import { reconcileMarkdown } from "@scientfactory/scient-markdown";
import { undo } from "prosemirror-history";
import type { Transaction } from "prosemirror-state";
import { describe, expect, it } from "vite-plus/test";

import { popupTarget, setPopupTarget } from "./popupTarget";
import { ScientProseMirrorSession } from "./session";

type Session = ScientProseMirrorSession;

const at = (session: Session, text: string) => {
  let found = -1;
  session.state.doc.descendants((node, position) => {
    const index = node.isText ? node.text!.indexOf(text) : -1;
    if (found < 0 && index >= 0) found = position + index;
  });
  expect(found, text).toBeGreaterThanOrEqual(0);
  return found;
};
const user = (session: Session, tr: Transaction) => session.applyTransaction(tr, "user");
const undoLast = (session: Session) =>
  undo(session.state, (tr) => session.applyTransaction(tr, "user"));

/** An edit from outside, as an agent's; `whole` sends one patch over the whole document. */
function outside(session: Session, source: string, whole = false) {
  const local = session.session.draftSource;
  const merged = whole
    ? { source, patches: [{ start: 0, end: local.length, replacement: source }] }
    : reconcileMarkdown(local, local, source)!;
  const prepared = session.prepareSourceUpdate({
    ...merged,
    previousSource: local,
    editVersion: session.session.editVersion + 1,
  });
  if (prepared.kind !== "ready") throw new Error(`expected ready, got ${prepared.kind}`);
  expect(prepared.apply()).toBe(true);
  expect(session.session.draftSource).toBe(source);
}

interface Case {
  readonly name: string;
  readonly source: string;
  readonly before?: (session: Session) => void;
  /** The text a tool opened on; `caret` places it at that text's start. */
  readonly on: string;
  readonly caret?: number;
  readonly change: (session: Session) => void;
  /** The text the target holds after the change, or null once it is lost. */
  readonly holds: string | null;
}

const dropOne = (session: Session) => {
  const from = at(session, "one ");
  user(session, session.state.tr.delete(from, from + 4));
};

const cases: Case[] = [
  {
    name: "follows its text below an added paragraph",
    source: "First line.\n\nKeep TARGET here.",
    on: "TARGET",
    change: (s) => outside(s, "Added above.\n\nFirst line.\n\nKeep TARGET here."),
    holds: "TARGET",
  },
  {
    name: "is lost with a deleted paragraph",
    source: "One.\n\nTwo words.\n\nThree.",
    on: "words",
    change: (s) => outside(s, "One.\n\nThree."),
    holds: null,
  },
  {
    name: "is lost when its line is rewritten",
    source: "First line.\n\nKeep TARGET here.",
    on: "TARGET",
    change: (s) => outside(s, "First line.\n\nKeep TARGET here today."),
    holds: null,
  },
  {
    name: "never moves to an equal word in the line",
    source: "Old dose and new dose.",
    on: "dose",
    change: (s) => outside(s, "Old amount and new dose."),
    holds: null,
  },
  {
    name: "never moves to an equal word when the whole document is replaced",
    source: "Old dose.\n\nCurrent dose.\n\nEnd.",
    on: "dose",
    change: (s) => outside(s, "Old amount.\n\nCurrent dose.\n\nNew end.", true),
    holds: null,
  },
  {
    name: "never moves into a longer word",
    source: "Check cat and category.",
    on: "cat",
    change: (s) => outside(s, "Check category."),
    holds: null,
  },
  {
    name: "never moves into a longer word when its own is replaced",
    source: "Check cat and category.",
    on: "cat",
    change: (s) => outside(s, "Check dog and category."),
    holds: null,
  },
  {
    name: "is lost when text goes in at its caret",
    source: "Rates are 12%.",
    on: "%",
    caret: 0,
    change: (s) => outside(s, "Rates are 12 units. Other sample 5%."),
    holds: null,
  },
  {
    name: "is lost when an undo restores text at its caret",
    source: "Take one tablet.",
    before: dropOne,
    on: "tablet",
    caret: 0,
    change: undoLast,
    holds: null,
  },
  {
    name: "is lost when an undo restores text inside it",
    source: "Take one tablet.",
    before: dropOne,
    on: "Take tablet",
    change: undoLast,
    holds: null,
  },
  {
    name: "is lost when its link is replaced beside its caret",
    source: "See [old](https://old.io) today.",
    on: "old",
    caret: 0,
    change: (s) => outside(s, "See [new](https://new.io) today."),
    holds: null,
  },
  {
    name: "is lost when only its link's address changes",
    source: "See [old](https://old.io) today.",
    on: "old",
    change: (s) => {
      const from = at(s, "old");
      const href = "https://new.io";
      user(s, s.state.tr.addMark(from, from + 3, s.state.schema.marks.link!.create({ href })));
    },
    holds: null,
  },
  {
    name: "is lost when its link grows beside it",
    source: "See [old](https://old.io) today.",
    on: "old",
    change: (s) => {
      const from = at(s, " today");
      const href = "https://old.io";
      user(s, s.state.tr.addMark(from, from + 6, s.state.schema.marks.link!.create({ href })));
    },
    holds: null,
  },
  {
    name: "is lost when an undo restores its link's old address",
    source: "See [old](https://old.io) today.",
    before: (s) => {
      const from = at(s, "old");
      const href = "https://new.io";
      user(s, s.state.tr.addMark(from, from + 3, s.state.schema.marks.link!.create({ href })));
    },
    on: "old",
    change: undoLast,
    holds: null,
  },
  {
    name: "is lost when an undo grows its link",
    source: "See [old and new](https://old.io) today.",
    before: (s) => {
      const from = at(s, " and new");
      user(s, s.state.tr.delete(from, from + 8));
    },
    on: "old",
    change: undoLast,
    holds: null,
  },
  {
    name: "is lost when an outside edit grows its link",
    source: "See [old](https://old.io) today.",
    on: "old",
    change: (s) => outside(s, "See [old and new](https://old.io) today."),
    holds: null,
  },
];

describe("the text an open popup works on", () => {
  it.each(cases)("$name", ({ source, before, on, caret, change, holds }) => {
    const session = new ScientProseMirrorSession({ source, revision: "r0" });
    before?.(session);
    const from = at(session, on) + (caret ?? 0);
    const range = { from, to: caret === undefined ? from + on.length : from };
    session.applyTransaction(setPopupTarget(session.state.tr, range), "system");
    expect(popupTarget(session.state)).toEqual(range);
    change(session);
    const now = popupTarget(session.state);
    // "deleted", not merely no target: that is what keeps the popup open, with nothing to act on.
    if (holds === null) expect(now).toBe("deleted");
    else {
      const { from, to } = now as { from: number; to: number };
      expect(session.state.doc.textBetween(from, to)).toBe(holds);
    }
  });
});
