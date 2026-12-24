import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { PlugIcon } from "lucide-react";

import { ComposerBannerStack } from "../../components/chat/ComposerBannerStack";
import { Button } from "../../components/ui/button";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { ConnectModelsButton } from "./ConnectModelsButton";
import { ModelPickerOverlayContext, type ModelPickerOverlay } from "./ModelPickerOverlayContext";
import { agentIsMissing, canSignInFromManageCard } from "./modelSetupState";
import { ProviderSignInButton } from "./ProviderSignInButton";
import { ScientAgentModelActions } from "./ScientAgentModelActions";

interface ComposerModelSetupNoteProps {
  readonly environmentId: EnvironmentId;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly selectedEntry: ProviderInstanceEntry | undefined;
  /** Which provider's setup card is open; the note stays until it closes. */
  readonly overlay: ModelPickerOverlay;
  readonly onChooseProvider: () => void;
}

/** Shown after a send that nothing could answer. The draft stays in the composer. */
export function ComposerModelSetupNote(props: ComposerModelSetupNoteProps) {
  return (
    <ComposerBannerStack
      items={[
        {
          id: "scient-model-setup",
          variant: "info",
          icon: <PlugIcon />,
          title: (
            <span role="status">
              <T>Connect a model to send your message.</T>
            </span>
          ),
          actions: (
            <ModelPickerOverlayContext value={props.overlay}>
              <ModelSetupActions {...props} />
            </ModelPickerOverlayContext>
          ),
        },
      ]}
    />
  );
}

function ModelSetupActions(props: ComposerModelSetupNoteProps) {
  const gt = useGT();
  const { environmentId, overlay } = props;
  // Signing in changes the provider, so an open card keeps its own provider and button.
  const entry =
    overlay.instanceId === null
      ? props.selectedEntry
      : props.entries.find((candidate) => candidate.instanceId === overlay.instanceId);
  const chooseProvider = (
    <Button onClick={props.onChooseProvider} size="xs" type="button" variant="ghost">
      {gt`Choose your AI`}
    </Button>
  );
  if (entry === undefined) return chooseProvider;
  const key = `${environmentId}:${entry.instanceId}`;
  const provider = entry.snapshot;
  // A missing agent is installed from the provider picker, where another can also be chosen.
  if (overlay.instanceId === null && agentIsMissing(provider)) return chooseProvider;
  if (provider.driver === "scient") {
    return (
      <ScientAgentModelActions
        key={key}
        appearance="banner"
        displayName={entry.displayName}
        environmentId={environmentId}
        provider={provider}
      />
    );
  }
  if (provider.driver === "omp") {
    return (
      <ConnectModelsButton
        appearance="banner"
        environmentId={environmentId}
        instanceId={entry.instanceId}
      />
    );
  }
  return canSignInFromManageCard(provider) || overlay.instanceId !== null ? (
    <ProviderSignInButton
      key={key}
      appearance="banner"
      displayName={entry.displayName}
      environmentId={environmentId}
      provider={provider}
    />
  ) : null;
}
