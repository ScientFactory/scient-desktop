import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { settingsMoveReach } from "@t3tools/shared/settingsServerDelivery";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { useEnvironment } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConnectorSignInButton } from "./ConnectorRecoveryAction";
import { ActionError, commandFailureMessage } from "./ExtensionsFeedback";
import { useExtensionsEnvironment } from "./ExtensionsPage";
import { moveSettingsServer } from "./extensionsState";

/** Asks before a settings server becomes a connector, and offers its sign-in when it needs one. */
export function MoveSettingsServerDialog({
  name,
  server,
  onClose,
}: {
  readonly name: string;
  readonly server: McpServerConfig;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, callbackOrigin, inventory, providers } = useExtensionsEnvironment();
  const settings = useEnvironment(environmentId)?.serverConfig?.settings;
  const reach =
    settings && inventory
      ? settingsMoveReach(server, settings, providers, inventory.providerSupport)
      : null;
  const blocked = !reach || reach.stops.length > 0;
  const move = useAtomCommand(moveSettingsServer, { reportFailure: false });
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState<ConnectorSummary | null>(null);
  const { transport } = server;
  const mayAskToSignIn =
    transport.type === "http" && !transport.headers.some((header) => header.sensitive);
  const ownClient = transport.type === "http" && transport.oauth !== undefined;
  const submit = async () => {
    if (blocked) return;
    setMoving(true);
    setError(null);
    const result = await move({
      environmentId,
      input: { name, server, newAgents: reach.newAgents },
    });
    setMoving(false);
    if (result._tag !== "Success") return setError(commandFailureMessage(result, messages));
    if (result.value.connector.enabled && result.value.nextStep === "sign-in-required")
      setNeedsSignIn(result.value.connector);
    else onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open || moving ? undefined : onClose())}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {needsSignIn ? gt`Sign in to ${{ name }}` : gt`Move ${{ name }} to connectors`}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3 text-sm">
            {needsSignIn ? (
              <p>
                <T>Moved. Sign in to finish. Agents receive it after you sign in.</T>
              </p>
            ) : !reach ? (
              <p>
                <T>Checking your agents…</T>
              </p>
            ) : reach.stops.length ? (
              <p>{gt`This server stays in settings because these agents would lose access: ${{ agents: reach.stops.join(", ") }}`}</p>
            ) : (
              <>
                <p>
                  {reach.starts.length
                    ? gt`No agent loses access. When the connector is on, these agents may also get it: ${{ agents: reach.starts.join(", ") }}`
                    : gt`The same agents can use this server.`}
                </p>
                <p>
                  <T>
                    Tool names may change. Agents may ask for approval again. The original stays off
                    in settings with its keys.
                  </T>
                </p>
                {!server.enabled ? (
                  <p>
                    <T>The connector will stay off.</T>
                  </p>
                ) : null}
                {transport.type === "stdio" ? (
                  <p>
                    <T>
                      The command will run in the project folder with Scient's own environment.
                      Scient stops it after 30 minutes without use, or when more than 8 chats use
                      it, and starts it again when needed. What it kept in memory is then lost.
                    </T>
                  </p>
                ) : (
                  <p>
                    <T>Scient stops a call when the server sends nothing for 5 minutes.</T>
                  </p>
                )}
                {mayAskToSignIn ? (
                  <p>
                    <T>
                      If it asks for a sign-in, you sign in once more in Scient. Agents can't use it
                      until then.
                    </T>
                  </p>
                ) : null}
                {ownClient && callbackOrigin !== null ? (
                  <p className="[overflow-wrap:anywhere]">
                    {gt`First add this redirect address to your sign-in app: ${{ address: `${callbackOrigin}/oauth/connectors/callback` }}`}
                  </p>
                ) : null}
              </>
            )}
            <ActionError message={error} />
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={moving} onClick={onClose}>
            {needsSignIn ? gt`Later` : gt`Cancel`}
          </Button>
          {needsSignIn ? (
            <ConnectorSignInButton
              environmentId={environmentId}
              connectorId={needsSignIn.connectorId}
              displayName={needsSignIn.displayName}
              asButton
            />
          ) : (
            <Button disabled={moving || blocked} onClick={() => void submit()}>
              {moving
                ? gt`Moving…`
                : gt({ context: "verb, moves an MCP server to connectors" })`Move`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
