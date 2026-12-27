import { describe, expect, it } from "vite-plus/test";
import {
  isRecoveryUnstored,
  journalAppliedRecovery,
  parkUnpublishedSource,
  readStoredRecovery,
  removeRecovery,
} from "./visualRecovery";
import { clearVisualDraft, readPersistedVisualDraft } from "./visualDrafts";

describe("recovery writes with unreadable neighbors", () => {
  it.each(["{", "[null]"])(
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
      const unknown = { origin: "unrecognized", payload: ["keep", { text: "this" }] };
      const next = { ...entry, source: "another draft", text: "another draft" };
      localStorage.setItem(queue, JSON.stringify([unknown, entry, next]));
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
        expect(JSON.parse(localStorage.getItem(queue)!)).toEqual([unknown, next]);
        expect(readStoredRecovery(key)?.source).toBe(next.source);
      } finally {
        clearVisualDraft(key);
        localStorage.removeItem(queue);
      }
    },
  );
});
