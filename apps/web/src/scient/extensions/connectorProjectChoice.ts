import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";

import { useAtomCommand } from "../../state/use-atom-command";
import { useActionLock } from "./extensionActions";
import { useExtensionsEnvironment } from "./ExtensionsPage";
import { updateConnector } from "./extensionsState";

/**
 * Makes this connection the one a project uses for its service: the project gets it, and the
 * service's other connections stop reaching that project. Shares the connector's action lock, so
 * it waits for, and holds off, the connector's other changes.
 */
export function useConnectorProjectChoice(connector: ConnectorSummary) {
  const { environmentId } = useExtensionsEnvironment();
  const connectorId = connector.connectorId;
  // The same item key as `useConnectorActions`, so both share one lock and one feedback line.
  const lock = useActionLock(`connector:${connectorId}`);
  const update = useAtomCommand(updateConnector, { reportFailure: true });
  return (projectId: ProjectId, account: ConnectorSummary | null = connector) =>
    lock.run("availability", () =>
      update({
        environmentId,
        input: {
          connectorId: account?.connectorId ?? connectorId,
          projectChoice: { projectId, chosen: account !== null },
        },
      }),
    );
}
