import { expect, it } from "@effect/vitest";

import type { McpCapability } from "../mcp/McpInvocationContext.ts";
import { scientMcpInstructions } from "../mcp/ScientMcpProtocol.ts";
import {
  BUILT_IN_SKILL_DEFAULT_ACTIVE_BY_ID,
  BUILT_IN_SKILL_RELEASES,
} from "../scient/skills/BuiltInSkillReleases.ts";
import { prepareScientSkillTurn } from "../scient/skills/ScientSkillInvocation.ts";
import { buildCodexAdditionalContext } from "./CodexDeveloperInstructions.ts";
import { buildScientAwareness } from "./ScientAwareness.ts";
import { SCIENT_ORCHESTRATION_INSTRUCTIONS } from "./ScientProviderInstructions.ts";
import budget from "./agentContextBudget.scient.json" with { type: "json" };

// Every capability with an awareness block, so a session granted all of them is measured.
const ALL_AWARENESS_CAPABILITIES: ReadonlySet<McpCapability> = new Set([
  "preview",
  "compute",
  "device",
  "documents:build",
  "skills:read",
  "sources:read",
  "accounts",
]);

const ALL_GREETING_CAPABILITIES: ReadonlySet<McpCapability> = new Set([
  ...ALL_AWARENESS_CAPABILITIES,
  "whatsapp",
  "transcription",
  "orchestration",
  "pull-requests",
  "issues",
  "worktree",
]);

const utf8Bytes = (text: string) => Buffer.byteLength(text, "utf8");

// The agent-context-budget workflow compares this file with main's. AgentContextBudget.test.ts
// measures its first three values; this test measures the rest.
it("Scient agent context matches the committed budget", () => {
  const {
    claudeSystemAppendBytes: _claude,
    codexAdditionalContextBytes: _codex,
    mcpToolListJsonBytes: _tools,
    eagerComputeToolListJsonBytes: _eagerCompute,
    ...own
  } = budget;
  const activeBuiltIns = BUILT_IN_SKILL_RELEASES.filter(
    (release) => BUILT_IN_SKILL_DEFAULT_ACTIVE_BY_ID.get(release.id) !== false,
  );
  const builtInDescriptors = activeBuiltIns.map((release) => ({
    releaseKey: `${release.id}@${release.version}#${release.digest}`,
    id: release.id,
    name: release.name,
    description: release.description,
    origin: release.origin,
    activationScope: "user" as const,
    invocationPolicy: release.defaultInvocationPolicy,
  }));
  const builtInReleases = new Map(
    activeBuiltIns.map(
      (release) => [`${release.id}@${release.version}#${release.digest}`, release] as const,
    ),
  );
  const firstTurnSkillMap = prepareScientSkillTurn(
    "Help with this manuscript.",
    builtInDescriptors,
    builtInReleases,
    {
      skillListToolName: "scient_skills_list",
      skillLoadToolName: "scient_skill_load",
      includeCatalogMarker: true,
      catalogIndex: "full",
    },
  );
  const warmTurnSkillMap = prepareScientSkillTurn(
    "Help with this manuscript.",
    builtInDescriptors,
    builtInReleases,
    {
      skillListToolName: "scient_skills_list",
      skillLoadToolName: "scient_skill_load",
      includeCatalogMarker: true,
      catalogIndex: "unchanged",
    },
  );

  const measured = {
    scientAwarenessAllCapabilitiesBytes: utf8Bytes(
      buildScientAwareness(ALL_AWARENESS_CAPABILITIES),
    ),
    scientMcpInstructionsAllCapabilitiesBytes: utf8Bytes(
      scientMcpInstructions(ALL_GREETING_CAPABILITIES),
    ),
    scientOrchestrationBytes: utf8Bytes(SCIENT_ORCHESTRATION_INSTRUCTIONS),
    scientSkillMapFirstTurnBytes: utf8Bytes(firstTurnSkillMap.runtimeInstruction ?? ""),
    scientSkillMapWarmTurnBytes: utf8Bytes(warmTurnSkillMap.runtimeInstruction ?? ""),
    codexAdditionalContextAllCapabilitiesBytes: utf8Bytes(
      Object.values(
        buildCodexAdditionalContext(
          { model: "gpt-6.1-sol", modelName: "GPT-6.1 Sol", reasoningEffort: "high" },
          ALL_AWARENESS_CAPABILITIES,
        ),
      )
        .map((entry) => entry.value)
        .join(""),
    ),
  };

  expect(measured).toEqual(own);
});
