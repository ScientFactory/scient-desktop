import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Logger from "effect/Logger";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { Tool } from "effect/ai";

import { scientTools } from "../../mcp/ScientOperationCatalog.ts";
import {
  listScientSkillsForInvocation,
  ScientSkillsToolkitHandlersLive,
} from "../../mcp/toolkits/skills/handlers.ts";
import { ScientSkillsToolkit } from "../../mcp/toolkits/skills/tools.ts";
import { SCIENT_CORE_AWARENESS } from "../../provider/ScientAwareness.ts";
import { prepareScientSkillTurn } from "../skills/ScientSkillInvocation.ts";
import { AgentInvocationContext } from "./AgentInvocationContext.ts";
import { capabilityBudgetFixture as fixtures } from "./AgentCapabilityBudget.testkit.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it.live(
  "adds zero automatic catalog bytes and preserves rare and explicit access at 28, 100 and 500 entries",
  () =>
    Effect.gen(function* () {
      const built = yield* ScientSkillsToolkit;
      const execute = <Name extends keyof typeof ScientSkillsToolkit.tools>(
        name: Name,
        input: Parameters<typeof built.handle<Name>>[1],
      ) =>
        built
          .handle(name, input)
          .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));
      const coreBytes = Buffer.byteLength(SCIENT_CORE_AWARENESS);
      expect(coreBytes).toBeLessThan(2_000);
      for (const count of [28, 100, 500]) {
        const fixture = fixtures(count);
        const ordinary = prepareScientSkillTurn(
          "Explain this function.",
          fixture.skills,
          fixture.releases,
        );
        expect(ordinary.input).toBe("Explain this function.");
        expect(ordinary.skillScope.skills).toHaveLength(count);
        const rareName = fixture.skills.at(-1)!.name;
        expect(ordinary.input).not.toContain(rareName);
        const selected = prepareScientSkillTurn(
          `Use $${rareName} for this task.`,
          fixture.skills.map((skill) =>
            skill.name === rareName ? { ...skill, invocationPolicy: "explicit" as const } : skill,
          ),
          fixture.releases,
          undefined,
          [rareName],
        );
        expect(selected.input).toContain(`\`${rareName}\` (selected by the user`);
        expect(selected.input).not.toContain("additional skills");
        expect(Buffer.byteLength(selected.input!)).toBeLessThan(600);
        const invocation = AgentInvocationContext.of({
          providerSessionId: "budget-fixture",
          providerInstanceId: ProviderInstanceId.make("budget-provider"),
          environmentId: EnvironmentId.make("budget-environment"),
          threadId: ThreadId.make("budget-thread"),
          issuedAt: 1,
          capabilities: new Set(["skills:read"]),
          skillScope: ordinary.skillScope,
        });
        const found = yield* execute("scient_skills_list", { query: rareName }).pipe(
          Effect.provideService(AgentInvocationContext, invocation),
        );
        if (!("skills" in found.result)) throw new Error("Expected Skill discovery success");
        expect(found.result.skills.map((skill) => skill.name)).toEqual([rareName]);
        const loaded = yield* execute("scient_skill_load", { name: rareName }).pipe(
          Effect.provideService(AgentInvocationContext, invocation),
        );
        if (!("instructions" in loaded.result)) throw new Error("Expected Skill load success");
        expect(loaded.result.instructions).toBe(
          fixture.releases.get(fixture.skills.at(-1)!.releaseKey)!.instructions,
        );
        // Agents ask for more than a page holds; the tool caps each page instead of refusing.
        const names: string[] = [];
        let offset: number | null = 0;
        while (offset !== null) {
          const from: number = offset;
          const { result } = yield* execute("scient_skills_list", {
            offset: from,
            limit: 100,
          }).pipe(Effect.provideService(AgentInvocationContext, invocation));
          if (!("skills" in result)) throw new Error("Expected Skill discovery success");
          expect(result.skills).toHaveLength(Math.min(50, count - from));
          names.push(...result.skills.map((skill) => skill.name));
          offset = result.nextOffset;
        }
        expect(names).toEqual(fixture.skills.map((skill) => skill.name));
        expect(new Set(names).size).toBe(names.length);
        const fallbackNames: string[] = [];
        offset = 0;
        while (offset !== null) {
          const page: Effect.Success<ReturnType<typeof listScientSkillsForInvocation>> =
            yield* listScientSkillsForInvocation({
              query: "unmatched query",
              offset,
              limit: 20,
            }).pipe(Effect.provideService(AgentInvocationContext, invocation));
          expect(page.skills.length).toBeLessThanOrEqual(20);
          expect(page.total).toBe(count);
          expect(page.hint).toContain("showing available skills");
          fallbackNames.push(...page.skills.map((skill) => skill.name));
          offset = page.nextOffset;
        }
        expect(fallbackNames).toEqual(names);
        yield* Effect.logInfo({
          fixture: "skill-orientation",
          count,
          coreBytes,
          providerInputBytes: Buffer.byteLength(ordinary.input!),
          automaticOrientationBytes: 0,
          loadedInstructionBytes: Buffer.byteLength(loaded.result.instructions),
          discoveryResultBytes: Buffer.byteLength(encode(found.result)),
          loadedResultBytes: Buffer.byteLength(encode(loaded.result)),
          combinedCoreInputSchemasAndResultsBytes:
            coreBytes +
            Buffer.byteLength(ordinary.input!) +
            Buffer.byteLength(
              encode(
                scientTools.map((tool) => ({
                  name: tool.name,
                  description: Tool.getDescription(tool),
                  inputSchema: Tool.getJsonSchema(tool),
                })),
              ),
            ) +
            Buffer.byteLength(encode(found.result)) +
            Buffer.byteLength(encode(loaded.result)),
        });
      }
    }).pipe(
      Effect.provide(
        Layer.merge(
          ScientSkillsToolkitHandlersLive,
          Logger.layer([Logger.consoleJson], { mergeWithExisting: false }),
        ),
      ),
    ),
);

it.live(
  "records eager schema growth honestly instead of treating a short prompt as lazy tool delivery",
  () =>
    Effect.gen(function* () {
      const schemas = scientTools.map((tool) => ({
        name: tool.name,
        description: Tool.getDescription(tool),
        inputSchema: Tool.getJsonSchema(tool),
      }));
      const size = (count: number) =>
        Buffer.byteLength(
          encode(
            Array.from({ length: count }, (_, index) => ({
              ...schemas[index % schemas.length],
              name: `fixture_${index}`,
            })),
          ),
        );
      expect(size(500)).toBeGreaterThan(size(100) * 4);
      expect(size(100)).toBeGreaterThan(size(31) * 2);
      expect(scientTools).toHaveLength(111);
      expect(schemas.map((tool) => tool.name).sort()).toEqual([
        "preview_network",
        "scient_account_add",
        "scient_account_browser_session",
        "scient_account_check",
        "scient_account_credentials",
        "scient_account_fill",
        "scient_account_find_profile",
        "scient_account_manage",
        "scient_account_request",
        "scient_account_sign_in",
        "scient_accounts_list",
        "scient_annotations_add",
        "scient_annotations_read",
        "scient_annotations_remove",
        "scient_annotations_restore",
        "scient_annotations_update",
        "scient_browser_profiles",
        "scient_compute_control",
        "scient_compute_inventory",
        "scient_compute_output",
        "scient_compute_run",
        "scient_compute_run_file",
        "scient_compute_sessions",
        "scient_compute_setup",
        "scient_compute_variables",
        "scient_connector_add",
        "scient_connector_check",
        "scient_connector_control",
        "scient_connector_copy",
        "scient_connector_list",
        "scient_connector_save",
        "scient_connector_setup",
        "scient_data_materialize_view",
        "scient_data_preview_view",
        "scient_data_profile",
        "scient_data_save_view",
        "scient_document_export",
        "scient_document_runtime",
        "scient_docx_tracked_replace",
        "scient_handoff_summary_read",
        "scient_latex_build",
        "scient_notebook_edit",
        "scient_notebook_read",
        "scient_notebook_run",
        "scient_notebook_stop",
        "scient_overleaf_connect",
        "scient_overleaf_kept_copies",
        "scient_overleaf_manage",
        "scient_overleaf_preview",
        "scient_overleaf_status",
        "scient_overleaf_sync",
        "scient_overleaf_token",
        "scient_overleaf_undo",
        "scient_paper_get",
        "scient_papers_queue",
        "scient_papers_status",
        "scient_pdf_build",
        "scient_podcast_cancel",
        "scient_podcast_create",
        "scient_podcast_edit",
        "scient_podcast_list",
        "scient_podcast_read",
        "scient_podcast_start",
        "scient_podcast_status",
        "scient_references_check",
        "scient_references_resolve",
        "scient_results_check",
        "scient_results_compare",
        "scient_results_export",
        "scient_results_list",
        "scient_results_markdown",
        "scient_results_run",
        "scient_results_verify",
        "scient_skill_load",
        "scient_skill_read",
        "scient_skill_read_resource",
        "scient_skill_save",
        "scient_skills_list",
        "scient_sources_add",
        "scient_sources_attach_pdf",
        "scient_sources_bibliography",
        "scient_sources_bulk_update",
        "scient_sources_check",
        "scient_sources_cite",
        "scient_sources_collections",
        "scient_sources_detach_pdf",
        "scient_sources_export",
        "scient_sources_get",
        "scient_sources_import_file",
        "scient_sources_list",
        "scient_sources_note_update",
        "scient_sources_organize",
        "scient_sources_quote_check",
        "scient_sources_read_text",
        "scient_sources_remove",
        "scient_sources_restore",
        "scient_sources_revert",
        "scient_sources_save_page",
        "scient_sources_search",
        "scient_sources_systematic_review_update",
        "scient_sources_systematic_reviews",
        "scient_sources_update",
        "scient_sources_zotero_browse",
        "scient_sources_zotero_import",
        "scient_sources_zotero_refresh",
        "scient_sources_zotero_send",
        "scient_transcription_cancel",
        "scient_transcription_engines",
        "scient_transcription_list",
        "scient_transcription_start",
        "scient_transcription_status",
      ]);
      yield* Effect.logInfo({
        fixture: "eager-input-schemas",
        actualBytes: Buffer.byteLength(encode(schemas)),
        synthetic31Bytes: size(31),
        synthetic100Bytes: size(100),
        synthetic500Bytes: size(500),
      });
    }).pipe(Effect.provide(Logger.layer([Logger.consoleJson], { mergeWithExisting: false }))),
);
