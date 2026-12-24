import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import { enabledNativeSkillNamesForCwd } from "./scientNativeSkills.ts";

const skill = (name: string, scope: string, enabled = true) => ({
  name,
  path: `/skills/${name}`,
  scope,
  enabled,
});

const provider = {
  skills: [skill("latex-authoring", "user"), skill("pdf-authoring", "user", false)],
  workspaceSnapshots: [
    {
      cwd: "/repo/ready",
      checkedAt: "2026-12-07T00:00:00.000Z",
      slashCommands: [],
      skills: [skill("references", "project"), skill("off", "project", false)],
    },
    {
      cwd: "/repo/pending",
      checkedAt: "2026-12-07T00:00:00.000Z",
      slashCommandsPending: true,
      slashCommands: [],
      skills: [skill("overleaf-sync", "project")],
    },
  ],
} as unknown as ServerProvider;

it("names only enabled native skills proven for the workspace", () => {
  expect(enabledNativeSkillNamesForCwd(provider, "/repo/ready")).toEqual(["references"]);
  // A pending or missing snapshot proves only the global skills.
  expect(enabledNativeSkillNamesForCwd(provider, "/repo/pending")).toEqual(["latex-authoring"]);
  expect(enabledNativeSkillNamesForCwd(provider, "/repo/other")).toEqual(["latex-authoring"]);
});
