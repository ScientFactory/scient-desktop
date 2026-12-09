import { describe, expect, it } from "vite-plus/test";

import { collapseDockGroups } from "./dockChrome";

describe("collapseDockGroups", () => {
  // Mirrors the real dock: formatting pinned, direction least important.
  const groups = [
    { id: "history", priority: 30, width: 70 },
    { id: "format", priority: 100, width: 160, pinned: true },
    { id: "style", priority: 50, width: 44 },
    { id: "lists", priority: 40, width: 48 },
    { id: "insert", priority: 20, width: 48 },
    { id: "direction", priority: 10, width: 44 },
  ];

  // regression: bf3afafe53 feat(markdown): collapse dock groups by priority into a unified overflow menu
  it("cascades insert, history, then lists as width shrinks, keeping style and format", () => {
    const hidden = collapseDockGroups({ availableWidth: 300, reservedWidth: 80, groups });
    expect([...hidden].sort()).toEqual(["direction", "history", "insert", "lists"].sort());
    expect(hidden.has("style")).toBe(false);
    expect(hidden.has("format")).toBe(false);
  });

  it("never collapses the pinned formatting group, even at extreme narrowness", () => {
    const hidden = collapseDockGroups({ availableWidth: 100, reservedWidth: 80, groups });
    expect(hidden.has("format")).toBe(false);
    expect(hidden.size).toBe(5);
  });

  it("breaks priority ties deterministically by id", () => {
    const tied = [
      { id: "b", priority: 10, width: 50 },
      { id: "a", priority: 10, width: 50 },
    ];
    const hidden = collapseDockGroups({ availableWidth: 60, reservedWidth: 0, groups: tied });
    expect([...hidden]).toEqual(["a"]);
  });
});
