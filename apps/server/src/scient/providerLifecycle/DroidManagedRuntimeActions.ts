import {
  MANAGED_RUNTIME_POLICY,
  ManagedDroidRuntime,
  resolveReviewedDroidArtifact,
} from "@scientfactory/provider-runtime";
import type { DroidSettings } from "@t3tools/contracts/settings";

import { makeNativeManagedRuntimeResolution } from "./ManagedProviderRuntimeActions.ts";

export const makeDroidManagedRuntimeResolution = makeNativeManagedRuntimeResolution<DroidSettings>(
  "DroidManagedRuntime.makeResolution",
  {
    defaultBinary: "droid",
    name: "Droid",
    slug: "droid",
    makeRuntime: (baseDir) => new ManagedDroidRuntime(baseDir),
    resolveArtifact: resolveReviewedDroidArtifact,
    contractRevision: MANAGED_RUNTIME_POLICY.droid.revision,
    sourceLabel: "Official Factory Droid release",
    homePath: (_settings, environment) => environment.HOME?.trim() || null,
  },
);
