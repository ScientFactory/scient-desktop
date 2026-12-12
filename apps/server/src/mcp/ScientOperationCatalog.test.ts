import { expect, it } from "@effect/vitest";
import { hasOperationCapabilities, makeOperationRegistry } from "@scientfactory/operations";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import { makeScientOperationCatalog, scientOperationCatalog } from "./ScientOperationCatalog.ts";
import { ScientOperation } from "./ScientOperationTool.ts";
import { ScientAnnotationsToolkit } from "./toolkits/annotations/tools.ts";
import { ScientLiteratureWatchToolkit } from "./toolkits/literatureWatch/tools.ts";
import { ScientReferencesToolkit } from "./toolkits/references/tools.ts";
import { ScientSourcesToolkit } from "./toolkits/sources/tools.ts";
import { ScientSystematicReviewsToolkit } from "./toolkits/systematicReviews/tools.ts";

const ScientSourcesListTool = ScientSourcesToolkit.tools.scient_sources_list;

it("preserves automatic Sources writes independently of the Browser grant", () => {
  const baseline = new Set(["documents:build", "sources:read", "sources:write"] as const);
  const available = scientOperationCatalog
    .list()
    .filter((operation) => hasOperationCapabilities(operation, baseline));
  // The three document builds, runtime discovery, the Word job, eight Overleaf tools, Sources,
  // reference checks, systematic reviews, annotations and the Compute inventory.
  const sources = [
    ...Object.values(ScientSourcesToolkit.tools),
    ...Object.values(ScientReferencesToolkit.tools),
    ...Object.values(ScientSystematicReviewsToolkit.tools),
    ...Object.values(ScientLiteratureWatchToolkit.tools),
    ...Object.values(ScientAnnotationsToolkit.tools),
  ];
  expect(available).toHaveLength(3 + 1 + 1 + 8 + sources.length + 1);
  expect(available).toContain(scientOperationCatalog.get("documents.runtime"));
  expect(available).toContain(scientOperationCatalog.get("documents.docx.trackedReplace"));
  for (const tool of sources) {
    const operation = scientOperationCatalog.forTool(tool.name)!;
    expect(available).toContain(operation);
    expect(operation.requiredCapabilities.includes("sources:write")).toBe(
      !Context.get(tool.annotations, Tool.Readonly),
    );
  }
});

it("rejects ambiguous IDs, duplicate transport names and tools without operation ownership", () => {
  expect(() =>
    makeOperationRegistry([
      scientOperationCatalog.get("sources.list")!,
      scientOperationCatalog.get("sources.list")!,
    ]),
  ).toThrow("Duplicate Scient operation");
  expect(() => makeScientOperationCatalog([ScientSourcesListTool, ScientSourcesListTool])).toThrow(
    "Duplicate Scient tool",
  );
  const unowned = Tool.make("unowned", { parameters: Schema.Struct({}) });
  expect(() => makeScientOperationCatalog([unowned])).toThrow(
    "Missing Scient operation definition",
  );
  expect(() =>
    makeScientOperationCatalog([
      ScientSourcesListTool,
      unowned.annotate(ScientOperation, {
        id: "sources.list",
        scope: "workspace",
        requiredCapabilities: ["sources:read"],
      }),
    ]),
  ).toThrow("Duplicate Scient operation");
  expect(() =>
    makeOperationRegistry([{ id: "", scope: "thread", requiredCapabilities: [] }]),
  ).toThrow("require an ID");
});
