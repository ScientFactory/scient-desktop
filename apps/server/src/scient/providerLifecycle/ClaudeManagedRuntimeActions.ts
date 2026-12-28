import {
  MANAGED_RUNTIME_POLICY,
  ManagedClaudeRuntime,
  resolveReviewedClaudeArtifact,
} from "@scientfactory/provider-runtime";
import type { ClaudeSettings } from "@t3tools/contracts/settings";

import { makeNativeManagedRuntimeResolution } from "./ManagedProviderRuntimeActions.ts";

export const makeClaudeManagedRuntimeResolution =
  makeNativeManagedRuntimeResolution<ClaudeSettings>("ClaudeManagedRuntime.makeResolution", {
    defaultBinary: "claude",
    name: "Claude",
    slug: "claude",
    makeRuntime: (baseDir) => new ManagedClaudeRuntime(baseDir),
    resolveArtifact: resolveReviewedClaudeArtifact,
    contractRevision: MANAGED_RUNTIME_POLICY.claudeAgent.revision,
    sourceLabel: "Official Anthropic Claude Code release",
    homePath: (settings, environment) =>
      settings.homePath.trim() || environment.CLAUDE_CONFIG_DIR?.trim() || null,
  });
