import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  completeScientOnboarding,
  dismissScientOnboarding,
  EMPTY_SCIENT_ONBOARDING_STATE,
  EMPTY_SCIENT_PERSONALIZATION_PROFILE,
  SCIENT_ONBOARDING_STORAGE_KEY,
  SCIENT_PERSONALIZATION_STORAGE_KEY,
  ScientOnboardingStateSchema,
  ScientPersonalizationProfileSchema,
  startScientOnboarding,
  type ScientPersonalizationProfile,
} from "./model";

const nowIso = () => new Date().toISOString();

export function useScientOnboardingStorage() {
  const [state, setState] = useLocalStorage(
    SCIENT_ONBOARDING_STORAGE_KEY,
    EMPTY_SCIENT_ONBOARDING_STATE,
    ScientOnboardingStateSchema,
  );
  const start = () => {
    setState((current) => startScientOnboarding(current, nowIso()));
  };
  const dismiss = () => {
    setState((current) => dismissScientOnboarding(current, nowIso()));
  };
  const complete = () => {
    setState((current) => completeScientOnboarding(current, nowIso()));
  };
  return { state, start, dismiss, complete };
}

export function useScientWorkProfile() {
  const [profile, setProfile] = useLocalStorage(
    SCIENT_PERSONALIZATION_STORAGE_KEY,
    EMPTY_SCIENT_PERSONALIZATION_PROFILE,
    ScientPersonalizationProfileSchema,
  );

  const saveProfile = (
    next: Pick<ScientPersonalizationProfile, "workKinds" | "fieldOrTopic" | "fields" | "roles">,
  ) => {
    const at = nowIso();
    setProfile({
      schemaVersion: 1,
      workKinds: next.workKinds,
      fieldOrTopic: next.fieldOrTopic.trim(),
      updatedAt: at,
      fields: next.fields ?? [],
      roles: next.roles ?? [],
      askedAt: at,
    });
  };

  return { profile, saveProfile };
}
