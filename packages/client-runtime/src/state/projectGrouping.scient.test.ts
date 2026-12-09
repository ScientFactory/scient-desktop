// The built-in scratch project's stored title is English; its group label follows the interface language
// unless the user renamed the project.
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { mFallback, type M } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import type { EnvironmentProject } from "./models.ts";
import { buildProjectGroups } from "./projectGrouping.ts";

const environmentId = EnvironmentId.make("local");

function scratchProject(overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    environmentId,
    id: ProjectId.make("scratch"),
    title: "No project",
    workspaceRoot: "/scratch",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    isScratch: true,
    ...overrides,
  };
}

/** Stands in for the Hebrew catalog: translates the one message under test. */
const hebrew: M = (encodedMsg, options) => {
  const english = mFallback(encodedMsg, options);
  return (english === "No project" ? "ללא פרויקט" : english) as typeof english;
};

const settings = { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} };

it.each([false, true])(
  "labels the scratch project in the interface language (scratch homes grouped: %s)",
  (groupScratchProjects) => {
    const [group] = buildProjectGroups(
      { projects: [scratchProject()], settings: settings as never, groupScratchProjects },
      hebrew,
    );
    expect(group?.label).toBe("ללא פרויקט");
  },
);

it("keeps the name the user gave the scratch project", () => {
  const [group] = buildProjectGroups(
    {
      projects: [scratchProject({ title: "Brouillons", hasCustomTitle: true })],
      settings: settings as never,
    },
    hebrew,
  );
  expect(group?.label).toBe("Brouillons");
});
