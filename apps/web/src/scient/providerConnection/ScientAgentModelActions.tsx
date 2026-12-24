import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";

import { useContext } from "react";

import { ConnectModelsButton } from "./ConnectModelsButton";
import { ModelPickerOverlayContext } from "./ModelPickerOverlayContext";
import { canSignInFromManageCard } from "./modelSetupState";
import { ProviderSignInButton } from "./ProviderSignInButton";
import { ScientAgentAccounts } from "./ScientAgentAccounts";
import { scientAgentAccountOperation, scientAgentAccounts } from "./scientAgentAccountList";

/** Connect models and Sign in for Scient Agent, in the model selector and the composer's note. */
export function ScientAgentModelActions(props: {
  readonly appearance: "setup-action" | "setup-secondary" | "banner";
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly displayName: string;
}) {
  const { environmentId, provider } = props;
  // An open card keeps its button, whatever its sign-in changes.
  const cardOpen = useContext(ModelPickerOverlayContext)?.instanceId === provider.instanceId;
  return (
    <>
      <ConnectModelsButton
        appearance={props.appearance}
        environmentId={environmentId}
        instanceId={provider.instanceId}
        accountContent={
          scientAgentAccounts(provider) !== undefined ||
          scientAgentAccountOperation(provider) !== null ? (
            <ScientAgentAccounts
              key={provider.instanceId}
              environmentId={environmentId}
              provider={provider}
            />
          ) : undefined
        }
      />
      {cardOpen || canSignInFromManageCard(provider) ? (
        <ProviderSignInButton
          appearance={props.appearance === "banner" ? "banner" : "setup"}
          displayName={props.displayName}
          environmentId={environmentId}
          provider={provider}
        />
      ) : null}
    </>
  );
}
