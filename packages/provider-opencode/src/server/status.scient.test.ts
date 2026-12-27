import * as NodeAssert from "node:assert/strict";

import { it } from "@effect/vitest";

import { resolveOpenCodeSkillScope } from "./status.ts";

it("classifies OpenCode skill roots without treating the user's home as a project", () => {
  const environment = { HOME: "/Users/test" };
  NodeAssert.equal(
    resolveOpenCodeSkillScope({
      cwd: "/Users/test",
      environment,
      path: "/Users/test/.agents/skills/personal/SKILL.md",
    }),
    "user",
  );
  NodeAssert.equal(
    resolveOpenCodeSkillScope({
      cwd: "/Users/test/workspace",
      environment,
      path: "/Users/test/workspace/.agents/skills/project/SKILL.md",
    }),
    "project",
  );
  NodeAssert.equal(
    resolveOpenCodeSkillScope({
      cwd: "/Users/test/workspace",
      environment,
      path: "<built-in>",
    }),
    "app",
  );
});
