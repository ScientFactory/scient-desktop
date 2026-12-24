import {
  applyExactSourcePatches,
  type DocumentSourceChangeSpan,
  type ExactSourcePatch,
} from "@scientfactory/scient-document";
import { describe, expect, it } from "vite-plus/test";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import { viewCatchUpPatches, type ViewCatchUpPatch } from "./viewCatchUp";

const unused = () => {
  throw new Error("Not used by a catch-up.");
};

/** A lease sharing history whose change log reaches `span.fromVersion`. */
function leaseWith(span: DocumentSourceChangeSpan | null): MarkdownPersistenceLease {
  const lease = {
    applyEdit: unused,
    undo: unused,
    redo: unused,
    planUndo: unused,
    planRedo: unused,
    closeHistoryGroup: unused,
    subscribeChanges: unused,
    getDraftText: unused,
    getChangesSince: (version: number) => (span?.fromVersion === version ? span : null),
  };
  return lease as unknown as MarkdownPersistenceLease;
}

function applied(source: string, patches: ReadonlyArray<ViewCatchUpPatch>): string {
  return applyExactSourcePatches(
    source,
    patches.map((patch) => ({ ...patch, removed: source.slice(patch.start, patch.end) })),
  );
}

const SHOWN = "first line\nsecond line\nthird line\nfourth line\n";
// Two separate changes: the log keeps them apart, so a caret between them stays put.
const LOGGED: ExactSourcePatch[] = [
  { start: 0, end: 5, removed: "first", replacement: "1st" },
  { start: 23, end: 28, removed: "third", replacement: "3rd" },
];
const TARGET = { source: applied(SHOWN, LOGGED), editVersion: 7 };
const SPAN: DocumentSourceChangeSpan = { fromVersion: 5, toVersion: 7, patches: LOGGED };

describe("view catch-up patches", () => {
  it("takes the document's own patches when they reach the target from what is shown", () => {
    const patches = viewCatchUpPatches(leaseWith(SPAN), SHOWN, 5, TARGET);
    expect(patches).toEqual(
      LOGGED.map(({ start, end, replacement }) => ({ start, end, replacement })),
    );
  });

  it("takes one smallest edit when what is shown drifted after the logged patches", () => {
    // Same length as the version it claims, one character different past every logged patch.
    const shown = SHOWN.replace("fourth", "fourtH");
    expect(shown.length).toBe(SHOWN.length);
    for (const patch of LOGGED) {
      expect(shown.slice(patch.start, patch.end)).toBe(patch.removed);
    }
    const patches = viewCatchUpPatches(leaseWith(SPAN), shown, 5, TARGET);
    expect(patches).toHaveLength(1);
    expect(applied(shown, patches)).toBe(TARGET.source);
    expect(patches[0]).toEqual({
      start: 0,
      end: 40,
      replacement: "1st line\nsecond line\n3rd line\nfourth",
    });
  });

  it("takes one smallest edit when what is shown drifted between them or by another length", () => {
    // Each logged patch still matches the shown text where it applies.
    for (const shown of [
      SHOWN.replace("second", "secoND"),
      SHOWN.replace("fourth line", "fourth line!"),
    ]) {
      for (const patch of LOGGED) {
        expect(shown.slice(patch.start, patch.end)).toBe(patch.removed);
      }
      const patches = viewCatchUpPatches(leaseWith(SPAN), shown, 5, TARGET);
      expect(patches).toHaveLength(1);
      expect(applied(shown, patches)).toBe(TARGET.source);
    }
  });

  it("takes one smallest edit when the log no longer reaches the shown version or the target", () => {
    for (const [shownVersion, target] of [
      [null, TARGET],
      [4, TARGET],
      [5, { ...TARGET, editVersion: 8 }],
    ] as const) {
      const patches = viewCatchUpPatches(leaseWith(SPAN), SHOWN, shownVersion, target);
      expect(patches).toHaveLength(1);
      expect(applied(SHOWN, patches)).toBe(target.source);
    }
  });
});
