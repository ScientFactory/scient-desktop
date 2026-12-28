import { useGT } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderConnectionAccount } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";

import { ScientAgentIcon } from "../../components/Icons";
import { ManagedRuntimeComposerSetup } from "./ManagedRuntimeComposerSetup";
import { ProviderRuntimeSection } from "./ProviderRuntimeSection";
import { ScientAgentAccounts } from "./ScientAgentAccounts";
import { ScientAgentModelActions } from "./ScientAgentModelActions";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";

/** Scient Agent can be installed by Scient, and signs in to model accounts from here. */
export function ScientAgentInlineSetup(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly managedRuntimePresentedExternally?: boolean;
  readonly onRepairSucceeded?: () => void;
  readonly composerController?: ProviderLifecycleController;
  readonly signedOutAccount?: ProviderConnectionAccount | undefined;
}) {
  const gt = useGT();
  if (props.composerController) {
    return (
      <ManagedRuntimeComposerSetup
        key={props.provider.instanceId}
        controller={props.composerController}
        displayName={props.displayName}
        environmentId={props.environmentId}
        icon={ScientAgentIcon}
        modelSetupHint={gt`Sign in to a model account or add a custom model in Settings > Providers.`}
        provider={props.provider}
        signedOutAccount={props.signedOutAccount}
        renderModelSetupAction={(appearance) => (
          <ScientAgentModelActions
            appearance={appearance}
            displayName={props.displayName}
            environmentId={props.environmentId}
            provider={props.provider}
          />
        )}
      />
    );
  }
  return (
    <>
      {props.managedRuntimePresentedExternally ? null : (
        <ProviderRuntimeSection
          compact
          environmentId={props.environmentId}
          provider={props.provider}
          displayName={props.displayName}
          onActionSucceeded={(action) => {
            if (action === "repair") props.onRepairSucceeded?.();
          }}
        />
      )}
      <ScientAgentAccounts
        key={props.provider.instanceId}
        environmentId={props.environmentId}
        provider={props.provider}
      />
    </>
  );
}
