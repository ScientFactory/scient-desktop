import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEffect, useRef, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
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
import { useRecordScientAnalytics } from "../analytics/client";
import { hasSavedScientPreferences, profileChoices, type ScientWorkKind } from "./model";
import {
  resolveResumableScientOnboardingStep,
  resolveScientOnboardingJourney,
  shouldDismissScientOnboardingOnManualExit,
  type ScientOnboardingStep,
} from "./policy";
import {
  GettingStartedAgentStep,
  GettingStartedPreferencesStep,
  GettingStartedStartStep,
  ScientGettingStartedShell,
} from "./ScientGettingStartedView";
import { useScientOnboardingStorage } from "./storage";
import { ScientProjectImportAction } from "./ScientProjectImportAction";

/** `profile` asks only "How will you use Scient?", once, of someone already past onboarding. */
export function ScientGettingStartedFlow(props: {
  readonly mode: "automatic" | "manual" | "profile";
}) {
  const navigate = useNavigate();
  const messages = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const serverProviders = useAtomValue(primaryServerProvidersAtom);
  const sessionState = useEnvironmentSessionState(primaryEnvironmentId);
  const {
    state: onboardingState,
    profile,
    start: startOnboarding,
    move: moveOnboarding,
    dismiss: dismissOnboarding,
    complete: completeOnboarding,
    saveProfile,
    skipProfileQuestion,
  } = useScientOnboardingStorage();
  const recordAnalytics = useRecordScientAnalytics();
  const [manualStep, setManualStep] = useState<ScientOnboardingStep>("agent");
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [workKinds, setWorkKinds] = useState<ReadonlyArray<ScientWorkKind>>(profile.workKinds);
  const [otherSelected, setOtherSelected] = useState(profile.fieldOrTopic.trim().length > 0);
  const [otherWork, setOtherWork] = useState(profile.fieldOrTopic);
  const [fields, setFields] = useState(() => profileChoices(profile).fields);
  const [roles, setRoles] = useState(() => profileChoices(profile).roles);

  const instanceEntries = deriveProviderInstanceEntries(serverProviders);
  const providerReady = instanceEntries.some(isProviderInstancePickerReady);
  const preferencesSaved = hasSavedScientPreferences(profile);
  // Omit work already done at entry, then keep Back stable while setup state changes.
  const [journey] = useState<ReadonlyArray<ScientOnboardingStep>>(() =>
    props.mode === "profile"
      ? ["preferences"]
      : resolveScientOnboardingJourney({
          mode: props.mode,
          providerReady,
          preferencesSaved,
        }),
  );
  const activeStep =
    props.mode === "profile"
      ? "preferences"
      : props.mode === "manual"
        ? manualStep
        : resolveResumableScientOnboardingStep({
            journey,
            lastStep: onboardingState.lastStep,
          });
  const activeIndex = Math.max(0, journey.indexOf(activeStep));
  const previousStep = activeIndex > 0 ? journey[activeIndex - 1] : null;
  const nextStep = journey[activeIndex + 1] ?? null;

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
      label: definition.label,
      detail:
        [
          definition.vendorLabel,
          definition.accountLabel === undefined ? undefined : messages(definition.accountLabel),
        ]
          .filter((part) => part !== undefined)
          .join(" · ") || null,
      status: providerOnboardingStatusLabel(entry ?? undefined, messages),
      ready: entry ? isProviderInstancePickerReady(entry) : false,
      actionable: operateAccess === "granted",
      entry,
    };
  });
  const selectedEntry = selectedEntryId
    ? (instanceEntries.find((entry) => entry.instanceId === selectedEntryId) ?? null)
    : null;

  const moveToStep = (step: ScientOnboardingStep) => {
    setSelectedEntryId(null);
    if (props.mode === "manual") {
      setManualStep(step);
    } else {
      moveOnboarding(step);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the onboarding store's step in step with the active step in automatic mode
  useEffect(() => {
    if (props.mode !== "automatic") return;
    if (onboardingState.status === "unseen") {
      startOnboarding(activeStep);
      return;
    }
    if (onboardingState.lastStep !== activeStep) moveOnboarding(activeStep);
  }, [
    activeStep,
    moveOnboarding,
    onboardingState.lastStep,
    onboardingState.status,
    props.mode,
    startOnboarding,
  ]);

  const skip = () => {
    if (props.mode === "profile") {
      skipProfileQuestion();
      return;
    }
    if (props.mode === "automatic") {
      // Skipping past "How will you use Scient?" counts as being asked.
      if (journey.slice(activeIndex).includes("preferences")) skipProfileQuestion();
      dismissOnboarding();
      return;
    }
    if (shouldDismissScientOnboardingOnManualExit(onboardingState.status)) {
      dismissOnboarding();
    }
    void navigate({ to: "/" });
  };

  const goBack = () => {
    if (selectedEntryId !== null) {
      setSelectedEntryId(null);
      return;
    }
    if (previousStep) moveToStep(previousStep);
  };

  const goNext = () => {
    if (nextStep) moveToStep(nextStep);
  };

  const finishBefore = async (operation: () => void | Promise<void>) => {
    completeOnboarding();
    if (props.mode === "manual") await navigate({ to: "/" });
    await operation();
  };

  const addProject = () => {
    void finishBefore(() => openCommandPalette({ open: "add-project" }));
  };

  // The last step is a real draft. Opening it never sends a message or starts a model.
  const { scratchWorkspaceRootFor, openScratchDraft } = useScratchProject();
  const attempted = useRef(false);
  const [draftFailed, setDraftFailed] = useState(false);
  const useChat =
    activeStep === "start" &&
    providerReady &&
    primaryEnvironmentId !== null &&
    !!scratchWorkspaceRootFor(primaryEnvironmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route the final setup step to the actual draft once the server advertises scratch support
  useEffect(() => {
    if (!useChat || !primaryEnvironmentId || attempted.current) return;
    attempted.current = true;
    void openScratchDraft(primaryEnvironmentId)
      .then((opened) => {
        if (opened) completeOnboarding();
        else setDraftFailed(true);
      })
      .catch(() => setDraftFailed(true));
  });
  if (!primaryEnvironmentId || (useChat && !draftFailed)) return null;

  const canGoBack = selectedEntryId !== null || previousStep !== null;

  return (
    <ScientGettingStartedShell
      canGoBack={canGoBack}
      currentStep={activeStep}
      journey={journey}
      onBack={goBack}
      onSkip={skip}
    >
      {/* A first launch opens here; an update restart instead ends where its workspace returns. */}
      <DesktopWorkspaceReadiness
        environmentId={primaryEnvironmentId}
        initialized
        projectRestored={false}
        startupOnly
      />
      {activeStep === "agent" ? (
        <GettingStartedAgentStep
          canContinue={providerReady}
          choices={choices}
          environmentId={primaryEnvironmentId}
          onContinue={goNext}
          onSelect={(choice) => {
            if (!choice.entry) {
              void navigate({ to: "/settings/providers" });
              return;
            }
            if (choice.ready) {
              goNext();
              return;
            }
            setSelectedEntryId(choice.entry.instanceId);
          }}
          selectedEntry={selectedEntry}
        />
      ) : activeStep === "preferences" ? (
        <GettingStartedPreferencesStep
          onContinue={() => {
            const fieldOrTopic = otherSelected ? otherWork.trim() : "";
            saveProfile({
              workKinds,
              fieldOrTopic,
              fields,
              roles,
            });
            // The existing analytics event has one field and one role.
            const [field] = fields;
            const [role] = roles;
            recordAnalytics({
              name: "install.profile_observed",
              properties: {
                workKinds: workKinds.join(","),
                ...(field === undefined ? {} : { field }),
                ...(role === undefined ? {} : { role }),
                ...(fieldOrTopic === "" ? {} : { otherWork: fieldOrTopic }),
              },
            });
            goNext();
          }}
          fields={fields}
          onFieldsChange={setFields}
          onRolesChange={setRoles}
          roles={roles}
          onOtherSelectedChange={setOtherSelected}
          onOtherWorkChange={setOtherWork}
          onToggleWorkKind={(kind) =>
            setWorkKinds((current) =>
              current.includes(kind)
                ? current.filter((candidate) => candidate !== kind)
                : [...current, kind],
            )
          }
          otherSelected={otherSelected}
          otherWork={otherWork}
          workKinds={workKinds}
        />
      ) : (
        <GettingStartedStartStep
          onAddProject={addProject}
          importAction={<ScientProjectImportAction onImported={completeOnboarding} />}
        />
      )}
    </ScientGettingStartedShell>
  );
}
