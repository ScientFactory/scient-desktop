import { describe, expect, it } from "vite-plus/test";

import { getProviderSkillsForSlashMenu, scientManagedSkillReleaseKey } from "./providerSkills.ts";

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
});

describe("scientManagedSkillReleaseKey", () => {
  it("recovers the exact managed release identity", () => {
    expect(
      scientManagedSkillReleaseKey({
        path: "scient://skills/scient.review%400.1.0%23sha256%3Aabc",
      }),
    ).toBe("scient.review@0.1.0#sha256:abc");
  });
});
