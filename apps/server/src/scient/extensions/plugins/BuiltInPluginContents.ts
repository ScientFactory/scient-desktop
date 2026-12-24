import type { ConnectorToolSummary } from "@t3tools/contracts/scient/extensions";
import { skillReleaseKey, type SkillCatalog } from "@scientfactory/scient-skills";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Tool from "effect/ai/Tool";

import { ScientAnnotationsToolkit } from "../../../mcp/toolkits/annotations/tools.ts";
import { ScientBrowserNetworkToolkit } from "../../../mcp/toolkits/browserNetwork/tools.ts";
import { ScientComputeToolkit } from "../../../mcp/toolkits/compute/tools.ts";
import { DeviceToolkit } from "../../../mcp/toolkits/device/tools.ts";
import {
  ScientDocumentRuntimeToolkit,
  ScientDocumentsToolkit,
} from "../../../mcp/toolkits/documents/tools.ts";
import { ScientDocumentJobsToolkit } from "../../../mcp/toolkits/documents/docxTrackedReplaceTool.ts";
import { ScientOverleafToolkit } from "../../../mcp/toolkits/overleaf/tools.ts";
import { PreviewToolkit } from "../../../mcp/toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "../../../mcp/toolkits/previewControls/tools.ts";
import { PullRequestsToolkit } from "../../../mcp/toolkits/pullRequests/tools.ts";
import { ScientReferencesToolkit } from "../../../mcp/toolkits/references/tools.ts";
import { ScientSourcesLibraryToolkit } from "../../../mcp/toolkits/sources/tools.ts";
import { ScientSystematicReviewsLibraryToolkit } from "../../../mcp/toolkits/systematicReviews/tools.ts";
import * as DocumentOfficeToolchain from "../../documents/docxJob/DocumentOfficeToolchain.ts";
import * as DocumentLabRuntime from "../../documents/DocumentLabRuntime.ts";
import { extractToolParameters } from "../connectors/toolParameters.ts";

type BuiltInToolkit = { readonly tools: Readonly<Record<string, Tool.Any>> };

interface BuiltInParts {
  /** The toolkits agents are given for this feature, so its page always lists the same tools. */
  readonly toolkits: ReadonlyArray<BuiltInToolkit>;
  /** Ids of Scient's own skills for this feature. */
  readonly skills: ReadonlyArray<string>;
}

export const BUILT_IN_PLUGIN_PARTS: Readonly<Record<string, BuiltInParts>> = {
  "scient.sources": {
    toolkits: [
      ScientSourcesLibraryToolkit,
      ScientReferencesToolkit,
      ScientSystematicReviewsLibraryToolkit,
      ScientAnnotationsToolkit,
    ],
    skills: ["scient.references", "scient.compare-sources", "scient.systematic-review"],
  },
  "scient.documents": {
    toolkits: [ScientDocumentsToolkit],
    // The Office and PDF file skills are in the catalog only where their runtime is set up.
    skills: [
      "scient.pdf-authoring",
      "scient.latex-authoring",
      "scient.pdf-files",
      "scient.word-docx",
      "scient.excel-xlsx",
      "scient.powerpoint-pptx",
      "scient.document-review",
      "scient.document-template",
    ],
  },
  "scient.overleaf": { toolkits: [ScientOverleafToolkit], skills: ["scient.overleaf-sync"] },
  "scient.compute": {
    toolkits: [ScientComputeToolkit],
    skills: [
      "scient.diagnose-analysis",
      "scient.statistics-review",
      "scient.check-reported-numbers",
      "scient.ml-evaluation-audit",
    ],
  },
  "scient.browser-devices": {
    toolkits: [PreviewToolkit, PreviewControlsToolkit, ScientBrowserNetworkToolkit, DeviceToolkit],
    skills: ["scient.website-account-automation"],
  },
  "scient.pull-requests": { toolkits: [PullRequestsToolkit], skills: [] },
};

/** Toolkits agents get only where their runtime is set up, as `McpHttpServer` registers them. */
export class OptionalBuiltInToolkits extends Context.Reference<
  Effect.Effect<Readonly<Record<string, ReadonlyArray<BuiltInToolkit>>>>
>("t3/scient/extensions/plugins/BuiltInPluginContents/OptionalBuiltInToolkits", {
  defaultValue: () => Effect.succeed({}),
}) {}

export const optionalToolkitsLayer = Layer.effect(
  OptionalBuiltInToolkits,
  Effect.gen(function* () {
    const runtime = yield* DocumentLabRuntime.DocumentLabRuntime;
    const office = yield* DocumentOfficeToolchain.DocumentOfficeToolchain;
    return Effect.all([runtime.status, office.status]).pipe(
      Effect.map(([lab, jobs]) => ({
        "scient.documents": [
          ...(lab.status === "ready" ? [ScientDocumentRuntimeToolkit] : []),
          ...(jobs.status === "ready" ? [ScientDocumentJobsToolkit] : []),
        ],
      })),
    );
  }),
).pipe(Layer.provide([DocumentLabRuntime.layer, DocumentOfficeToolchain.layer]));

function toolSummary(tool: Tool.Any): ConnectorToolSummary {
  const title = Context.getOrUndefined(tool.annotations, Tool.Title);
  const parameters = extractToolParameters(Tool.getJsonSchema(tool), (text) => text);
  return {
    name: tool.name,
    ...(title ? { title } : {}),
    ...(tool.description ? { description: tool.description } : {}),
    ...(parameters ? { parameters } : {}),
    readOnly: Context.get(tool.annotations, Tool.Readonly),
  };
}

/** The Scient skills of one built-in feature that this server has. */
export function builtInPluginSkills(pluginId: string, catalog: SkillCatalog) {
  const ids = BUILT_IN_PLUGIN_PARTS[pluginId]?.skills ?? [];
  return ids.flatMap((id) => catalog.releases.find((release) => release.id === id) ?? []);
}

export function builtInPluginContents(
  pluginId: string,
  catalog: SkillCatalog,
  optional: ReadonlyArray<BuiltInToolkit> = [],
) {
  return {
    apps: [],
    mcpServers: [],
    tools: [...(BUILT_IN_PLUGIN_PARTS[pluginId]?.toolkits ?? []), ...optional].flatMap((toolkit) =>
      Object.values(toolkit.tools).map(toolSummary),
    ),
    skills: builtInPluginSkills(pluginId, catalog).map((release) => ({
      id: skillReleaseKey(release),
      releaseKey: skillReleaseKey(release),
      name: release.name,
      description: release.description,
      documentAvailable: true,
      enabled: true,
    })),
    commands: [],
    agents: [],
  };
}
