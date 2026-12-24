import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { resolveScientSkillListInput } from "./scientSkillListInput";

const projectId = ProjectId.make("project-1");
const threadId = ThreadId.make("thread-1");

describe("resolveScientSkillListInput", () => {
  it("uses project context without a provisional thread ID for drafts", () => {
    expect(resolveScientSkillListInput({ routeKind: "draft", threadId, projectId })).toEqual({
      projectId,
    });
  });
});
