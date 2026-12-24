import type { ConnectorSummary, McpServerConfig } from "@t3tools/contracts";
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
  const { environmentId, callbackOrigin } = useExtensionsEnvironment();
  const move = useAtomCommand(moveSettingsServer, { reportFailure: false });
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState<ConnectorSummary | null>(null);
  const { transport } = server;
  const mayAskToSignIn =
    transport.type === "http" && !transport.headers.some((header) => header.sensitive);
  const ownClient = transport.type === "http" && transport.oauth !== undefined;
  const submit = async () => {
    setMoving(true);
    setError(null);
    const result = await move({ environmentId, input: { name, server } });
    setMoving(false);
    if (result._tag !== "Success") return setError(commandFailureMessage(result, messages));
    if (result.value.nextStep === "sign-in-required") setNeedsSignIn(result.value.connector);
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
            ) : (
              <>
                <p>
                  <T>
                    Scient keeps its keys, and every agent that supports connectors can use it,
                    under the same name. It stays in settings, turned off, so you can go back.
                  </T>
                </p>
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
            <Button disabled={moving} onClick={() => void submit()}>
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
