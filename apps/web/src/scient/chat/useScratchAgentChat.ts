import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { readPreparedConnection, useEnvironmentScope } from "../../state/session";
import { recordScientAnalytics } from "../analytics/client";

/**
 * Opens a new chat, outside any project, with a first message written for the user. They read
 * it, can add to it, and send it; the default agent then does the work. Resolves whether a chat
 * opened and rejects when opening threw; either way the outcome is recorded under `feature`.
 */
export function useScratchAgentChat<Purpose extends string>(
  environmentId: EnvironmentId,
  feature: string,
) {
  const newThread = useNewThreadHandler();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  if (!canOperate || scratchWorkspaceRootFor(environmentId) === null) return undefined;
  const record = (purpose: Purpose, outcome: "ok" | "error") =>
    recordScientAnalytics(readPreparedConnection(environmentId), {
      name: "feature.used",
      properties: { feature, variant: purpose, outcome },
    });
  return async (prompt: string, purpose: Purpose): Promise<boolean> => {
    try {
      const project = await openScratchProject(environmentId);
      const opened = project
        ? await newThread(scopeProjectRef(project.environmentId, project.id), { prompt })
        : null;
      record(purpose, opened ? "ok" : "error");
      return opened !== null;
    } catch (error) {
      record(purpose, "error");
      throw error;
    }
  };
}
