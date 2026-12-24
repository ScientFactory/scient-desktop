import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { isProjectlessDraft } from "./projectlessDraft";

const environmentId = EnvironmentId.make("local");
const scratchProjectId = ProjectId.make("scratch");
const paperProjectId = ProjectId.make("paper");
const projectByKey = new Map<string, { readonly isScratch?: true }>([
  [`${environmentId}:${scratchProjectId}`, { isScratch: true }],
  [`${environmentId}:${paperProjectId}`, {}],
]);

it("treats a draft in the scratch project as projectless, so it keeps the sidebar empty state", () => {
  expect(isProjectlessDraft({ environmentId, projectId: scratchProjectId }, projectByKey)).toBe(
    true,
  );
});

it("keeps counting drafts in real or not-yet-loaded projects", () => {
  expect(isProjectlessDraft({ environmentId, projectId: paperProjectId }, projectByKey)).toBe(
    false,
  );
  expect(
    isProjectlessDraft({ environmentId, projectId: ProjectId.make("unknown") }, projectByKey),
  ).toBe(false);
});
