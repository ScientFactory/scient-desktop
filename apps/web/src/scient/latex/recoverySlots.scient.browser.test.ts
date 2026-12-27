import { describe, expect, it } from "vite-plus/test";
import { isRecoveryUnstored, parkUnpublishedSource, readStoredRecovery } from "./visualRecovery";
import { clearVisualDraft, readPersistedVisualDraft } from "./visualDrafts";

describe("recovery writes with unreadable neighbors", () => {
  // A list with one entry it cannot read is still a list: `visualRecovery.browser.test.ts`
  // covers writing beside that entry. A queue that is not a list at all is left alone.
  it("keeps a queue it cannot parse intact and uses the free source slot", () => {
    const raw = "{";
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
  });
});
