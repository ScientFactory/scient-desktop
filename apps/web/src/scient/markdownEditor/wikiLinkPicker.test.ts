import { describe, expect, it } from "vite-plus/test";

import {
  promoteRecentWikiLinkPath,
  sanitizeRecentWikiLinkPaths,
  wikiLinkRecentsStorageKey,
  wikiLinkTargetForSelection,
  WIKI_LINK_RECENT_LIMIT,
} from "./wikiLinkPicker";

describe("wiki link picker", () => {
  it("keeps a canonical bounded recent-target history", () => {
    const initial = [
      "Notes/Background.md",
      "Methods/Protocol.md",
      "Notes/Background.md",
      "../outside.md",
      "figure.png",
      ...Array.from({ length: WIKI_LINK_RECENT_LIMIT }, (_, index) => `Notes/${index}.md`),
    ];

    expect(sanitizeRecentWikiLinkPaths(initial)).toEqual([
      "Notes/Background.md",
      "Methods/Protocol.md",
      "Notes/0.md",
      "Notes/1.md",
      "Notes/2.md",
      "Notes/3.md",
    ]);
    expect(promoteRecentWikiLinkPath(initial, "Methods/Protocol.md")).toEqual([
      "Methods/Protocol.md",
      "Notes/Background.md",
      "Notes/0.md",
      "Notes/1.md",
      "Notes/2.md",
      "Notes/3.md",
    ]);
    expect(promoteRecentWikiLinkPath([], "Notes/Long-form.markdown")).toEqual([
      "Notes/Long-form.markdown",
    ]);
  });

  it("preserves a heading fragment only when reselecting the same file", () => {
    expect(wikiLinkTargetForSelection("Methods/Protocol", "Methods/Protocol#setup")).toBe(
      "Methods/Protocol#setup",
    );
    expect(wikiLinkTargetForSelection("Notes/Background", "Methods/Protocol#setup")).toBe(
      "Notes/Background",
    );
    expect(wikiLinkTargetForSelection("Methods/Protocol", "Methods/Protocol")).toBe(
      "Methods/Protocol",
    );
    expect(wikiLinkTargetForSelection("Methods/Protocol", null)).toBe("Methods/Protocol");
  });

  it("isolates persisted history by environment and workspace", () => {
    const first = wikiLinkRecentsStorageKey("local", "/workspace/one");
    expect(first).not.toBe(wikiLinkRecentsStorageKey("remote", "/workspace/one"));
    expect(first).not.toBe(wikiLinkRecentsStorageKey("local", "/workspace/two"));
  });
});
