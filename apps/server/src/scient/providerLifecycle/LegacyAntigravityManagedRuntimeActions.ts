import {
  MANAGED_RUNTIME_POLICY,
  ManagedAntigravityRuntime,
  resolveReviewedAntigravityArtifact,
} from "@scientfactory/provider-runtime";
import type { AntigravitySettings } from "@t3tools/contracts/settings";

import { makeNativeManagedRuntimeResolution } from "./ManagedProviderRuntimeActions.ts";

export const makeAntigravityManagedRuntimeResolution =
  makeNativeManagedRuntimeResolution<AntigravitySettings>(
    "AntigravityManagedRuntime.makeResolution",
    {
      defaultBinary: "agy",
      name: "Antigravity",
      slug: "antigravity",
      makeRuntime: (baseDir) => new ManagedAntigravityRuntime(baseDir),
      resolveArtifact: resolveReviewedAntigravityArtifact,
      contractRevision: MANAGED_RUNTIME_POLICY.antigravity.revision,
      sourceLabel: "Official Google Antigravity CLI release",
      homePath: (_settings, environment) => environment.HOME?.trim() || null,
    },
  );
