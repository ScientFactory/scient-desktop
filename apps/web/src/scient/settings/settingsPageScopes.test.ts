import { describe, expect, it } from "vite-plus/test";

import { settingsPageIgnoresProjects, settingsPageScopeSearch } from "./settingsPageScopes";

describe("settings page scopes", () => {
  it("sets the project aside on Documents, so its server tools never inherit a project scope", () => {
    const search = { project: "paper", machine: "remote", checkout: "remote:paper" };
    expect(settingsPageIgnoresProjects("/settings/documents")).toBe(true);
    expect(settingsPageScopeSearch("/settings/documents", search)).toEqual({ machine: "remote" });
    expect(settingsPageIgnoresProjects("/settings/providers")).toBe(false);
    expect(settingsPageScopeSearch("/settings/providers", search)).toBe(search);
  });
});
