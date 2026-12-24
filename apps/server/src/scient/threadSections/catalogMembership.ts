import type { EnvironmentId, ProjectId, ThreadSectionId } from "@t3tools/contracts/baseSchemas";
import { GENERAL_SECTION_GROUP_ID } from "@t3tools/shared/threadSectionCatalog";

import type { ActiveShellIndexEntry } from "../../orchestration-v2/ProjectionStore.ts";

export function catalogMembership(
  environmentId: EnvironmentId,
  sectionIds: ReadonlySet<ThreadSectionId>,
  // The live shell index excludes archived/deleted threads and retains all ages of settled threads.
  threads: ReadonlyArray<
    Pick<ActiveShellIndexEntry, "projectId" | "sectionId" | "settledOverride">
  >,
) {
  const membership = new Map<
    string,
    Map<
      ProjectId,
      {
        environmentId: EnvironmentId;
        projectId: ProjectId;
        activeCount: number;
        settledCount: number;
      }
    >
  >();
  for (const thread of threads) {
    const id =
      thread.sectionId != null && sectionIds.has(thread.sectionId)
        ? thread.sectionId
        : GENERAL_SECTION_GROUP_ID;
    let projects = membership.get(id);
    if (projects === undefined) membership.set(id, (projects = new Map()));
    let project = projects.get(thread.projectId);
    if (project === undefined) {
      project = { environmentId, projectId: thread.projectId, activeCount: 0, settledCount: 0 };
      projects.set(thread.projectId, project);
    }
    if (thread.settledOverride === "settled") project.settledCount++;
    else project.activeCount++;
  }
  return (sectionId: string) =>
    [...(membership.get(sectionId)?.values() ?? [])].toSorted((a, b) =>
      a.projectId.localeCompare(b.projectId),
    );
}
