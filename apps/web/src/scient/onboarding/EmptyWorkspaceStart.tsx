import { AuthOrchestrationOperateScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { ChatLoadingState } from "~/components/ChatLoadingState";
import { NoProjectsHero } from "~/components/NoProjectsHero";
import { useScratchProject } from "~/hooks/useScratchProject";
import { usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentSessionState } from "~/state/session";

/** Preparing Scratch publishes a project. The index then owns the single automatic
 * navigation, exactly as it does on a later visit with Scratch already present. */
export function EmptyWorkspaceStart() {
  const router = useRouter();
  const primary = usePrimaryEnvironment();
  const { openScratchProject, scratchEnvironmentId, scratchWorkspaceRootFor } = useScratchProject();
  // Don't silently create a project on a linked machine if the primary is offline.
  const target = primary
    ? scratchWorkspaceRootFor(primary.environmentId)
      ? primary.environmentId
      : null
    : scratchEnvironmentId(null);
  const session = useEnvironmentSessionState(target);
  const canOpen =
    !session.hasError &&
    session.data !== null &&
    sessionGrantsScope(session.data, AuthOrchestrationOperateScope);
  const attempted = useRef<typeof target>(null);
  const [failed, setFailed] = useState<typeof target>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request Scratch once from the server and expose a manual retry if preparation fails
  useEffect(() => {
    if (
      !target ||
      !canOpen ||
      attempted.current === target ||
      router.state.location.pathname !== "/"
    )
      return;
    attempted.current = target;
    void openScratchProject(target)
      .then((project) => {
        if (!project) setFailed(target);
      })
      .catch(() => setFailed(target));
  }, [target, canOpen, openScratchProject, router]);

  if (target === null && primary?.connection.phase === "connected" && primary.serverConfig === null)
    return <ChatLoadingState />;
  if (target && failed !== target && (canOpen || (!session.data && !session.hasError)))
    return <ChatLoadingState />;
  return <NoProjectsHero />;
}
