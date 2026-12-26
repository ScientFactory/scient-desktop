import type { AgentMcpServer } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { AddConnectorDialog } from "./AddConnectorDialog";
import { AddLocalConnectorDialog } from "./AddLocalConnectorDialog";
import { callbackOriginOf, serverTransportText } from "./extensionsView";
import { newNamedValue } from "./NamedValueRows";

const isReference = (value: string) => value.includes("${");

/**
 * Adds a server an agent loads from its own config as a connector. Its keys stay with the agent,
 * and a connector fills in no `${NAME}`, so both are typed here.
 */
export function AddAgentServerDialog({
  environmentId,
  server,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: AgentMcpServer;
  readonly onClose: () => void;
}) {
  const callbackOrigin = callbackOriginOf(useEnvironmentHttpBaseUrl(environmentId));
  const { transport } = server;
  if (transport === undefined) return null;
  const onOpenChange = (open: boolean) => {
    if (!open) onClose();
  };
  const values = (transport.type === "http" ? transport.headers : transport.env).map((entry) =>
    newNamedValue({
      name: entry.name,
      value: isReference(entry.value) ? "" : entry.value,
      secret: entry.sensitive || isReference(entry.value),
    }),
  );
  // The agent's Authorization header is the connector's own key.
  const authorized = values.some((entry) => /^authorization$/i.test(entry.name));
  return transport.type === "http" ? (
    <AddConnectorDialog
      open
      onOpenChange={onOpenChange}
      environmentId={environmentId}
      entry={null}
      callbackOrigin={callbackOrigin}
      initialUrl={transport.url}
      initialName={server.name}
      initialHeaders={values.filter((entry) => !/^authorization$/i.test(entry.name))}
      startWithKey={authorized}
    />
  ) : (
    <AddLocalConnectorDialog
      open
      onOpenChange={onOpenChange}
      environmentId={environmentId}
      entry={null}
      command={{
        name: server.name,
        commandLine: serverTransportText(transport),
        variables: values,
      }}
    />
  );
}
