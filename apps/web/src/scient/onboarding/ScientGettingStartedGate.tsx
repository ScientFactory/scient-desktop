import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState, type ReactNode } from "react";

import { draftEnvironmentsSettledAtom } from "../drafts/draftEnvironmentsSettled";
import { resolvePrimaryOperateAccess } from "../../components/settings/ProviderSettingsPanel.logic";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useThreadShells,
} from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentSessionState } from "../../state/session";
import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
} from "../../providerInstances";
import { primaryServerConfigAtom, primaryServerProvidersAtom } from "../../state/server";
import { ScientGettingStartedFlow } from "./ScientGettingStartedFlow";
import { resolveScientOnboardingEntry } from "./policy";
import { useScientOnboardingStorage } from "./storage";

export function ScientGettingStartedGate(props: { readonly fallback: ReactNode }) {
  const projects = useProjects();
  const threads = useThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const projectsSettled = useAtomValue(draftEnvironmentsSettledAtom);
  const hasExistingActivity = projects.length > 0 || threads.length > 0;
  // Don't begin first-run setup from an empty cache while a real project may still arrive.
  const shellBootstrapped = bootstrapped && (hasExistingActivity || projectsSettled);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryServerConfig = useAtomValue(primaryServerConfigAtom);
  const sessionState = useEnvironmentSessionState(primaryEnvironmentId);
  const providers = useAtomValue(primaryServerProvidersAtom);
  const { state, complete } = useScientOnboardingStorage();
  const [presentationActive, setPresentationActive] = useState(false);
  const operateAccess = resolvePrimaryOperateAccess({
    isPrimary: true,
    hasDesktopBridge: typeof window !== "undefined" && Boolean(window.desktopBridge),
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });
  const decision = resolveScientOnboardingEntry({
    status: state.status,
    shellBootstrapped,
    primaryEnvironmentReady: primaryEnvironmentId !== null && primaryServerConfig !== null,
    operateAccess,
    hasExistingActivity,
    providerReady: deriveProviderInstanceEntries(providers).some(isProviderInstancePickerReady),
    presentationActive,
  });

  if (decision === "present" && !presentationActive) setPresentationActive(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- completes onboarding through the onboarding store when the gate decision requires it
  useEffect(() => {
    if (decision === "complete-silently") complete();
  }, [complete, decision]);

  if (decision === "wait") return null;
  if (decision === "present") return <ScientGettingStartedFlow mode="automatic" />;
  return props.fallback;
}
