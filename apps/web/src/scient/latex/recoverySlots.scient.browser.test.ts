import { describe, expect, it } from "vite-plus/test";
import {
  isRecoveryUnstored,
  journalAppliedRecovery,
  parkUnappliedInput,
  parkUnpublishedSource,
  readStoredRecovery,
  removeRecovery,
} from "./scientTeX/visualRecovery";
import { clearVisualDraft, readPersistedVisualDraft } from "./scientTeX/visualDrafts";

const unrecognized = ` { "origin": "future", "sequence": 9007199254740993, "payload": ${JSON.stringify(["[", "\\", 'quoted " }, ['])} } `;

describe("recovery writes with unreadable neighbors", () => {
  it.each(["{", "{}"])(
    "keeps the damaged queue intact and uses the free source slot (%s)",
    (raw) => {
      const key = "synthetic-recovery-slots";
      const queue = "scient:latex-visual-draft:recovered:" + key;
      localStorage.setItem(queue, raw);
      try {
        const offered = parkUnpublishedSource(key, "unsaved", "rev");
        expect(localStorage.getItem(queue)).toBe(raw);
        expect(readStoredRecovery(key)).toBeNull();
        expect(offered?.source).toBe("unsaved");
        expect(readPersistedVisualDraft(key)?.source).toBe("unsaved");
        localStorage.setItem("scient:latex-visual-draft:source:" + key, "{");
        const onlyInMemory = parkUnpublishedSource(key, "second", "rev");
        expect(isRecoveryUnstored(onlyInMemory!)).toBe(true);
        expect(localStorage.getItem("scient:latex-visual-draft:source:" + key)).toBe("{");
      } finally {
        clearVisualDraft(key);
        localStorage.removeItem(queue);
      }
    },
  );

  it.each(["apply", "discard"])(
    "can %s a readable entry in a partially damaged queue",
    (choice) => {
      const key = "synthetic-partial-recovery-queue";
      const queue = "scient:latex-visual-draft:recovered:" + key;
      const entry = {
        origin: "source",
        source: "unsaved",
        text: "unsaved",
        baseRevision: "rev",
        snapshot: null,
      };
      const next = { ...entry, source: "another draft", text: "another draft" };
      localStorage.setItem(
        queue,
        `[${unrecognized},${JSON.stringify(entry)},${JSON.stringify(next)}]`,
      );
      try {
        const recovery = readStoredRecovery(key)!;
        expect(recovery.source).toBe(entry.source);
        if (choice === "apply") {
          expect(
            journalAppliedRecovery(
              key,
              { ...recovery, source: entry.source },
              {
                source: "disk",
                revision: "current",
              },
            ),
          ).toBe(true);
          expect(readPersistedVisualDraft(key)?.source).toBe(entry.source);
        } else {
          expect(removeRecovery(key, recovery)).toBe(true);
        }
        expect(localStorage.getItem(queue)).toBe(`[${unrecognized},${JSON.stringify(next)}]`);
        expect(readStoredRecovery(key)?.source).toBe(next.source);
      } finally {
        clearVisualDraft(key);
        localStorage.removeItem(queue);
      }
    },
  );

  it("persists raw edits without changing unknown records or dropping neighboring drafts", () => {
    const key = "synthetic-partial-raw-queue";
    const queue = "scient:latex-visual-draft:recovered:" + key;
    const neighbor = JSON.stringify({
      origin: "source",
      source: "other draft",
      text: "other draft",
      baseRevision: "rev",
      snapshot: null,
    });
    const original = `[${unrecognized},${neighbor},null]`;
    localStorage.setItem(queue, original);
    try {
      const first = parkUnappliedInput(key, "first edit", "interaction", null);
      const latest = parkUnappliedInput(key, "latest edit", "interaction", first);
      expect(first.parked).toBe(true);
      expect(latest.parked).toBe(true);
      expect(readStoredRecovery(key)?.text).toBe("latest edit");
      expect(localStorage.getItem(queue)).toBe(
        `[${latest.identity},${unrecognized},${neighbor},null]`,
      );
      expect(removeRecovery(key, latest)).toBe(true);
      expect(localStorage.getItem(queue)).toBe(original);
    } finally {
      localStorage.removeItem(queue);
    }
  });
});
