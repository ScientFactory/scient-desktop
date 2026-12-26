import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { VaultSecretRef } from "@t3tools/contracts/scient/secrets";
import { connectorKeyFits } from "@t3tools/shared/scientConnectorKeys";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { SecretInput } from "~/components/settings/SecretInput";
import { useAtomCommand } from "~/state/use-atom-command";
import { keyOptions } from "../accounts/ApiKeyAccountPicker";
import { SavedKeyPicker } from "../accounts/SavedKeyPicker";
import { useAccounts } from "../accounts/useAccounts";
import { commandFailureMessage, ErrorNote } from "./ExtensionsFeedback";
import { updateConnector } from "./extensionsState";

/** A key connector's Accounts key, which can be switched or added here instead of re-adding it. */
export function ConnectorAccountKey({
  environmentId,
  connector,
}: {
  readonly environmentId: EnvironmentId;
  readonly connector: ConnectorSummary;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { data: snapshot, canWrite } = useAccounts(environmentId);
  const update = useAtomCommand(updateConnector, { reportFailure: false });
  const [error, setError] = useState<string | null>(null);
  const auth = connector.auth;
  if (!snapshot || auth.type !== "credential" || !URL.canParse(connector.url)) return null;
  // The service keeps the key it has when it refuses another, so only this says it was refused.
  const change = async (
    key: { readonly credentialValue: string } | { readonly credentialRef: VaultSecretRef },
  ) => {
    setError(null);
    const result = await update({
      environmentId,
      input: { connectorId: connector.connectorId, ...key },
    });
    setError(commandFailureMessage(result, messages));
  };
  const origin = new URL(connector.url).origin;
  // Accounts can't name a plain-http address: such a service takes a typed key, checked first.
  if (!origin.startsWith("https://"))
    return (
      <>
        <ErrorNote message={error} />
        <SecretInput
          size="sm"
          configured
          value=""
          disabled={!canWrite}
          aria-label={gt`Key for ${{ name: connector.displayName }}`}
          onCommit={(value) => {
            if (value.trim()) void change({ credentialValue: value.trim() });
          }}
        />
      </>
    );
  const options = keyOptions(
    snapshot,
    { kind: "connector", id: connector.connectorId },
    (account) =>
      connectorKeyFits(account, {
        ...auth,
        connectorId: connector.connectorId,
        url: connector.url,
      }),
    undefined,
    auth.accountId,
  );
  const refused = snapshot.keyRefusals?.some(
    ({ use }) => use.kind === "connector" && use.id === connector.connectorId,
  );
  return (
    <>
      {error !== null ? (
        <ErrorNote message={error} />
      ) : refused ? (
        <span className="text-xs text-destructive-foreground">{gt`Key refused`}</span>
      ) : null}
      <SavedKeyPicker
        environmentId={environmentId}
        snapshot={snapshot}
        canWrite={canWrite}
        size="sm"
        aria-label={gt`Key for ${{ name: connector.displayName }}`}
        emptyLabel={gt`Choose a key`}
        options={options}
        value={auth.accountId ?? ""}
        add={{
          name: connector.displayName,
          sites: [origin],
          ...(auth.strategy === "header"
            ? { auth: { type: "header", name: auth.headerName ?? "Authorization" } }
            : {}),
        }}
        onPick={(accountId) => {
          if (accountId && accountId !== auth.accountId)
            void change({ credentialRef: VaultSecretRef.make(`account:${accountId}:token`) });
        }}
      />
    </>
  );
}
