import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

/** Chats without a project live in the hidden scratch project, so their drafts carry its id. */
export function isProjectlessDraft(
  session: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  projectByKey: ReadonlyMap<string, { readonly isScratch?: true }>,
): boolean {
  return projectByKey.get(`${session.environmentId}:${session.projectId}`)?.isScratch === true;
}
