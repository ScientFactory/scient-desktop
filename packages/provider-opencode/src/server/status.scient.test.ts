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

it("supports XDG, relative, and Windows OpenCode skill locations", () => {
  NodeAssert.equal(
    resolveOpenCodeSkillScope({
      cwd: "/work/project",
      environment: { HOME: "/home/test", XDG_CONFIG_HOME: "/data/config" },
      path: "/data/config/opencode/skills/global/SKILL.md",
    }),
    "user",
  );
  NodeAssert.equal(
    resolveOpenCodeSkillScope({
      cwd: "/work/project",
      environment: { HOME: "/home/test" },
      path: ".opencode/skills/local/SKILL.md",
    }),
    "project",
  );
  NodeAssert.equal(
    resolveOpenCodeSkillScope({
      cwd: "/work/project",
      environment: { HOME: "/home/test" },
      path: "provider:bundled-skill",
    }),
    "app",
  );
  NodeAssert.equal(
    resolveOpenCodeSkillScope({
      cwd: "C:\\Users\\Test\\project",
      environment: { USERPROFILE: "C:\\Users\\Test" },
      path: "c:\\users\\test\\.agents\\skills\\personal\\SKILL.md",
    }),
    "user",
  );
  NodeAssert.equal(
    resolveOpenCodeSkillScope({
      cwd: "C:\\Users\\Test\\project",
      environment: { USERPROFILE: "C:\\Users\\Test" },
      path: "C:\\USERS\\TEST\\PROJECT\\.OPENCODE\\SKILLS\\LOCAL\\SKILL.MD",
    }),
    "project",
  );
});
