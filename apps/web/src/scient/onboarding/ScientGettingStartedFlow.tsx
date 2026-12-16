import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { DesktopWorkspaceReadiness } from "../../components/desktop/DesktopWorkspaceReadiness";
import { DRIVER_OPTIONS } from "../../components/settings/providerDriverMeta";
import { resolvePrimaryOperateAccess } from "../../components/settings/ProviderSettingsPanel.logic";
import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentSessionState } from "../../state/session";
import { primaryServerProvidersAtom } from "../../state/server";
import { providerOnboardingStatusLabel } from "../providerConnection/ProviderOnboardingPicker";
import { shouldDismissScientOnboardingOnManualExit } from "./policy";
import {
  GettingStartedAgentStep,
  gettingStartedProviderCopy,
  ScientGettingStartedShell,
} from "./ScientGettingStartedView";
import { useScientOnboardingStorage } from "./storage";

export function ScientGettingStartedFlow(props: { readonly mode: "automatic" | "manual" }) {
  const navigate = useNavigate();
  const messages = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const serverProviders = useAtomValue(primaryServerProvidersAtom);
  const sessionState = useEnvironmentSessionState(primaryEnvironmentId);
  const {
    state: onboardingState,
    start: startOnboarding,
    dismiss: dismissOnboarding,
    complete: completeOnboarding,
  } = useScientOnboardingStorage();
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);

  const instanceEntries = deriveProviderInstanceEntries(serverProviders);
  const providerReady = instanceEntries.some(isProviderInstancePickerReady);
  const operateAccess = resolvePrimaryOperateAccess({
    isPrimary: true,
    hasDesktopBridge: typeof window !== "undefined" && Boolean(window.desktopBridge),
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });

  const entryByDriver = (() => {
    const entries = new Map<string, ProviderInstanceEntry>();
    for (const entry of instanceEntries) {
      const existing = entries.get(entry.driverKind);
      if (!existing || entry.isDefault) entries.set(entry.driverKind, entry);
    }
    return entries;
  })();
  const choices = DRIVER_OPTIONS.map((definition) => {
    const entry = entryByDriver.get(definition.value) ?? null;
    return {
      driverKind: definition.value,
      icon: definition.icon,
      ...gettingStartedProviderCopy(definition, messages),
      status: providerOnboardingStatusLabel(entry ?? undefined, messages),
      ready: entry ? isProviderInstancePickerReady(entry) : false,
      actionable: operateAccess === "granted",
      entry,
    };
  });
  const selectedEntry = selectedEntryId
    ? (instanceEntries.find((entry) => entry.instanceId === selectedEntryId) ?? null)
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- record presentation in the local onboarding store
  useEffect(() => {
    if (
      props.mode === "automatic" &&
      (onboardingState.status === "unseen" || onboardingState.lastStep !== "agent")
    )
      startOnboarding();
  }, [onboardingState.lastStep, onboardingState.status, props.mode, startOnboarding]);

  const skip = () => {
    if (props.mode === "automatic") {
      dismissOnboarding();
      return;
    }
    if (shouldDismissScientOnboardingOnManualExit(onboardingState.status)) {
      dismissOnboarding();
    }
    void navigate({ to: "/" });
  };

  const finish = () => {
    completeOnboarding();
    if (props.mode === "manual") void navigate({ to: "/" });
  };

  if (!primaryEnvironmentId) return null;

  return (
    <ScientGettingStartedShell
      canGoBack={selectedEntryId !== null}
      onBack={() => setSelectedEntryId(null)}
      onSkip={skip}
    >
      {/* A first launch opens here; an update restart instead ends where its workspace returns. */}
      <DesktopWorkspaceReadiness
        environmentId={primaryEnvironmentId}
        initialized
        projectRestored={false}
        startupOnly
      />
      <GettingStartedAgentStep
        canContinue={providerReady}
        onReturnToList={() => setSelectedEntryId(null)}
        choices={choices}
        environmentId={primaryEnvironmentId}
        onContinue={finish}
        onSelect={(choice) => {
          if (!choice.entry) {
            void navigate({ to: "/settings/providers" });
            return;
          }
          setSelectedEntryId(choice.entry.instanceId);
        }}
        selectedEntry={selectedEntry}
      />
    </ScientGettingStartedShell>
  );
}
