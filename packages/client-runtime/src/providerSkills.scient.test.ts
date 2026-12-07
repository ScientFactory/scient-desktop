import { describe, expect, it } from "vite-plus/test";

import {
  getProviderSkillsForSlashMenu,
  resolveProviderSkillSourceKind,
  scientManagedSkillReleaseKey,
} from "./providerSkills.ts";

describe("getProviderSkillsForSlashMenu", () => {
  it("omits project skills from the global composer menu", () => {
    expect(
      getProviderSkillsForSlashMenu(
        [
          {
            name: "project-review",
            path: "/workspace/.agents/skills/project-review/SKILL.md",
            scope: "project",
            enabled: true,
          },
        ],
        true,
      ),
    ).toEqual([]);
  });

  it("keeps contextual Scient project skills available for explicit selection", () => {
    expect(
      getProviderSkillsForSlashMenu(
        [
          {
            name: "project-review",
            path: "scient://skills/project.release%23exact",
            scope: "project",
            enabled: true,
          },
        ],
        true,
      ).map((skill) => skill.name),
    ).toEqual(["project-review"]);
  });

  it("omits provider-deactivated skills", () => {
    expect(
      getProviderSkillsForSlashMenu(
        [
          {
            name: "review",
            path: "/Users/test/.codex/skills/review/SKILL.md",
            scope: "user",
            enabled: false,
          },
        ],
        true,
      ),
    ).toEqual([]);
  });
});

describe("resolveProviderSkillSourceKind", () => {
  it("recognizes built-in Scient skill releases as app-owned", () => {
    expect(
      resolveProviderSkillSourceKind({
        path: "scient://skills/scient.review%400.1.0%23sha256%3Aabc",
        scope: "personal",
      }),
    ).toBe("app");
  });

  it("keeps explicit project scope authoritative over path heuristics", () => {
    expect(
      resolveProviderSkillSourceKind({
        path: "/workspace/.agents/plugins/review/skills/review/SKILL.md",
        scope: "project",
      }),
    ).toBe("project");
  });
});

describe("scientManagedSkillReleaseKey", () => {
  it("recovers the exact managed release identity", () => {
    expect(
      scientManagedSkillReleaseKey({
        path: "scient://skills/scient.review%400.1.0%23sha256%3Aabc",
      }),
    ).toBe("scient.review@0.1.0#sha256:abc");
  });

  it("rejects ordinary paths and malformed encoded identities", () => {
    expect(scientManagedSkillReleaseKey({ path: "/workspace/SKILL.md" })).toBeNull();
    expect(scientManagedSkillReleaseKey({ path: "scient://skills/%E0%A4%A" })).toBeNull();
  });
});
