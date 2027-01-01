import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { textedCodeReader } from "../../native/smsCodes";
import { accountsEnvironment } from "../../state/accounts";
import { useEnvironmentQuery } from "../../state/query";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { type WaitingCodeStep, waitingCodeSteps } from "./textedCodes";

/**
 * Counts the code steps waiting on every server the phone knows, whatever Home shows or which
 * screen is open, so the phone listens unasked only when one code step waits across all of them.
 */
export function TextedCodeSteps() {
  const environments = useWorkspaceEnvironments();
  if (textedCodeReader === null) return null;
  return environments.map((environment) => (
    <EnvironmentCodeSteps
      key={environment.environmentId}
      environmentId={environment.environmentId}
      connected={environment.connectionState === "connected"}
    />
  ));
}

function EnvironmentCodeSteps(props: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const { environmentId, connected } = props;
  const { data } = useEnvironmentQuery(
    connected ? accountsEnvironment.snapshot({ environmentId, input: {} }) : null,
  );
  // A server not connected, or not loaded yet, may have a sign-in waiting: its steps are unknown.
  const steps = connected && data ? JSON.stringify(waitingCodeSteps(environmentId, data)) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shares this server's waiting code steps with the app-wide reader
  useEffect(() => {
    textedCodeReader?.report(
      environmentId,
      steps === null ? undefined : (JSON.parse(steps) as ReadonlyArray<WaitingCodeStep>),
    );
  }, [environmentId, steps]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops a server the phone no longer knows from the app-wide reader
  useEffect(() => () => textedCodeReader?.forget(environmentId), [environmentId]);

  return null;
}
