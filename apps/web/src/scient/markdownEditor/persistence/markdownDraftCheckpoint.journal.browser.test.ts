import { expect, it, vi } from "vite-plus/test";

import {
  createIndexedDbMarkdownDrafts,
  type MarkdownDraftCheckpoint,
} from "./markdownDraftCheckpoint";

// The browser's own IndexedDB: array keys, key ranges, structured clone of lone surrogates.
const key = "journal-browser-round-trip";
function journalCleanup(): AsyncDisposable {
  return {
    async [Symbol.asyncDispose]() {
      vi.restoreAllMocks();
      const store = createIndexedDbMarkdownDrafts();
      const current = await store.read(key).catch(() => undefined);
      if (current !== undefined) await store.replace(key, current.token, undefined);
    },
  };
}

it("round-trips typing, a save and restarts exactly in the browser's IndexedDB", async () => {
  await using _cleanup = journalCleanup();
  const line = "| שלום | English 😀 | $$x^2$$ |\r\n- עברית\n";
  const baseline = `\uFEFF---\r\ntitle: t\r\n---\n${line.repeat(20_000)}\uD800 lone`;
  const copy = (
    token: string,
    draftSource: string,
    extra: Partial<MarkdownDraftCheckpoint> = {},
  ): MarkdownDraftCheckpoint => ({
    token,
    baselineSource: baseline,
    baselineRevision: "r",
    draftSource,
    publicationSource: null,
    conflict: false,
    ...extra,
  });
  let store = createIndexedDbMarkdownDrafts();
  let draft = baseline;
  let token: string | undefined;
  const put = vi.spyOn(IDBObjectStore.prototype, "put");
  for (let step = 0; step < 50; step++) {
    const at = (step * 7919) % draft.length;
    draft = `${draft.slice(0, at)}${step % 2 ? "😀" : "\r\n"}${draft.slice(at + 1)}`;
    const extra =
      step >= 25
        ? {
            publicationSource: baseline,
            publicationIntent: {
              mutationId: "m",
              source: baseline,
              expectedRevision: "r",
              editVersion: 1,
            },
          }
        : {};
    put.mockClear();
    expect(await store.replace(key, token, copy(`t${step}`, draft, extra))).toBe(true);
    token = `t${step}`;
    if (step > 0)
      expect(
        put.mock.calls.reduce((sum, [value]) => sum + JSON.stringify(value).length, 0),
      ).toBeLessThan(8_000);
    if (step % 10 === 9) {
      store = createIndexedDbMarkdownDrafts();
      const recovered = await store.read(key);
      expect(recovered?.draftSource).toBe(draft);
      expect(recovered?.publicationIntent?.source ?? null).toBe(step >= 25 ? baseline : null);
    }
  }
});
