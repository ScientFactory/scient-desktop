import {
  MANAGED_RUNTIME_POLICY,
  ManagedPiRuntime,
  resolveReviewedPiArtifact,
} from "@scientfactory/provider-runtime";
import type { PiSettings } from "@t3tools/provider-pi/settings";

import { makeNativeManagedRuntimeResolution } from "./ManagedProviderRuntimeActions.ts";

export const makePiManagedRuntimeResolution = makeNativeManagedRuntimeResolution<PiSettings>(
  "PiManagedRuntime.makeResolution",
  {
    defaultBinary: "pi",
    name: "Pi",
    slug: "pi",
    makeRuntime: (baseDir) => new ManagedPiRuntime(baseDir),
    resolveArtifact: resolveReviewedPiArtifact,
    contractRevision: MANAGED_RUNTIME_POLICY.pi.revision,
    sourceLabel: "Official Pi release",
    homePath: (_settings, environment) => environment.HOME?.trim() || null,
  },
);
