import { describe, expect, it } from "vite-plus/test";
import { groupDroidModelRows } from "./droidModelPresentation.ts";

const row = (slug: string, name = slug) => ({ slug, name });

describe("Droid model presentation", () => {
  it("keeps new discoveries visible and does not demote existing models when a newer one arrives", () => {
    const before = [row("claude-opus-5"), row("custom:scient-fixture"), row("claude-opus-4-7")];
    const after = groupDroidModelRows([...before, row("claude-opus-6"), row("future-model")]);
    expect(after.models.map((model) => model.slug)).toEqual([
      "claude-opus-5",
      "claude-opus-6",
      "future-model",
    ]);
    expect(after.more).toEqual([row("claude-opus-4-7")]);
  });
  it("preserves user order within sections and loses no rows", () => {
    const rows = [
      row("gpt-5.4"),
      row("custom:personal-0"),
      row("claude-opus-5"),
      row("gpt-5.5"),
      row("custom:scient-fixture"),
      row("gpt-5.3-codex"),
    ];
    const groups = groupDroidModelRows(rows);
    expect(groups.models.map((model) => model.slug)).toEqual(["claude-opus-5"]);
    expect(groups.custom.map((model) => model.slug)).toEqual([
      "custom:personal-0",
      "custom:scient-fixture",
    ]);
    expect(groups.more.map((model) => model.slug)).toEqual(["gpt-5.4", "gpt-5.5", "gpt-5.3-codex"]);
    expect(Object.values(groups).flat()).toHaveLength(rows.length);
    expect(groupDroidModelRows([])).toEqual({ models: [], custom: [], more: [] });
  });
});
