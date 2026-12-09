import {
  MANAGED_RUNTIME_POLICY,
  ManagedGrokRuntime,
  resolveReviewedGrokArtifact,
} from "@scientfactory/provider-runtime";
import type { GrokSettings } from "@t3tools/provider-grok/settings";

import { makeNativeManagedRuntimeResolution } from "./ManagedProviderRuntimeActions.ts";

export const makeGrokManagedRuntimeResolution = makeNativeManagedRuntimeResolution<GrokSettings>(
  "GrokManagedRuntime.makeResolution",
  {
    defaultBinary: "grok",
    name: "Grok",
    slug: "grok",
    makeRuntime: (baseDir) => new ManagedGrokRuntime(baseDir),
    resolveArtifact: resolveReviewedGrokArtifact,
    contractRevision: MANAGED_RUNTIME_POLICY.grok.revision,
    sourceLabel: "Official xAI Grok Build release",
    homePath: (_settings, environment) => environment.HOME?.trim() || null,
  },
);
