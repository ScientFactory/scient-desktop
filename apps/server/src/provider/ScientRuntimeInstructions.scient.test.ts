import { ProviderInstanceId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { makeClaudeQueryOptions } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { buildCodexTurnStartParams } from "../orchestration-v2/Adapters/CodexAdapter.ts";
import type { McpCapability } from "../mcp/McpInvocationContext.ts";
import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";
import { buildScientAwareness } from "./ScientAwareness.ts";
import { CLAUDE_SCIENT_TOOL_PROJECTION } from "./ScientToolProjection.ts";
import { buildOmpScientGuidance } from "./omp/OmpScientGuidance.ts";

it.effect.each([false, true])(
  `advertises PR monitoring only with the Scient tool session (connected=%s)`,
  (connected) =>
    Effect.gen(function* () {
      const claude = makeClaudeQueryOptions({
        modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "default" },
        nativeThreadId: "test",
        resume: false,
        cwd: null,
        ...(connected
          ? { mcpServers: { scient: { type: "http" as const, url: "http://localhost/mcp" } } }
          : {}),
      }).systemPrompt;
      assert.isTrue(typeof claude === "object" && "append" in claude);
      const codex = yield* buildCodexTurnStartParams({
        nativeThreadId: "test",
        codexInput: [],
        runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "default" },
        hasT3Mcp: connected,
      });
      const omp = buildOmpScientGuidance({
        target: { name: "Scient Agent" },
        capabilities: connected ? new Set(["pull-requests", "issues", "orchestration"]) : undefined,
      });
      for (const text of [
        omp,
        typeof claude === "object" && "append" in claude ? claude.append : "",
        codex.additionalContext?.["t3_code_runtime"]?.value,
      ]) {
        assert.include(text, "<runtime_info>");
        assert.equal(text?.includes("watch_pull_request"), connected);
        assert.equal(text?.includes("watch_workflow_run"), connected);
        assert.equal(text?.includes("link_issue"), connected);
      }
      if (connected) {
        assert.include(omp, "configured model");
        assert.notInclude(omp, "your current model, unless");
      }
    }),
);

it("keeps skill names in the turn catalog, including when an agent has all tools", () => {
  const capabilities = new Set<McpCapability>([
    "orchestration",
    "device",
    "preview",
    "compute",
    "pull-requests",
    "issues",
    "accounts",
    "documents:build",
    "skills:read",
    "skills:write",
    "sources:read",
    "sources:write",
  ]);
  const codex = Object.values(
    buildCodexAdditionalContext(
      { model: "gpt-6.1-sol", modelName: "GPT-6.1 Sol", reasoningEffort: "high" },
      capabilities,
    ),
  ).map((entry) => entry.value);
  for (const entry of codex)
    assert.isAtMost(Buffer.byteLength(entry), CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES);
  const claude = makeClaudeQueryOptions({
    modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "default" },
    nativeThreadId: "test",
    resume: false,
    cwd: null,
    mcpServers: { scient: { type: "http", url: "http://localhost/mcp" } },
    scientAwareness: buildScientAwareness(capabilities, CLAUDE_SCIENT_TOOL_PROJECTION),
  }).systemPrompt;
  for (const prompt of [
    buildOmpScientGuidance({ target: { name: "Scient Agent" }, capabilities }),
    codex.join("\n"),
    typeof claude === "object" && "append" in claude ? claude.append : "",
  ]) {
    for (const name of ["references", "connector-authoring", "overleaf-sync"]) {
      assert.notInclude(prompt, "`" + name + "`");
    }
    for (const tool of [
      "scient_skill_load",
      "scient_sources_quote_check",
      "scient_overleaf_status",
      "scient_connector_list",
      "scient_accounts_list",
      "scient_account_request",
      "scient_compute_run",
      "watch_pull_request",
    ]) {
      assert.include(prompt, tool);
    }
  }
});

it("asks for skill discovery before reference checks only with skill access", () => {
  const withSkills = buildScientAwareness(new Set(["sources:read", "skills:read"]));
  const withoutSkills = buildScientAwareness(new Set(["sources:read"]));
  assert.include(withSkills, "consult the skill list");
  assert.notInclude(withoutSkills, "consult the skill list");
  assert.include(withoutSkills, "scient_sources_list");
});
