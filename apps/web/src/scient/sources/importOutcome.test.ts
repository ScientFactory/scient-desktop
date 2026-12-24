import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import type {
  ScientSourceImportOperation,
  ScientSourcesPreflightResult,
} from "@t3tools/contracts/scientSources";

import {
  completedImportCounts,
  describeImport,
  importedSourceIdToReveal,
  preflightImportCounts,
  reviewedImportCounts,
  type ScientSourcesImportOutcome,
} from "./importOutcome";

function operation(items: ScientSourceImportOperation["items"]): ScientSourceImportOperation {
  return {
    formatVersion: 1,
    operationId: "operation-1",
    projectId: "project-1",
    adapter: "local-files",
    actor: "user",
    intake: "local-pdf",
    state: "completed",
    createdAt: "2026-08-13T00:00:00.000Z",
    updatedAt: "2026-08-13T00:00:01.000Z",
    items,
  };
}

function preflight(
  kinds: ReadonlyArray<ScientSourcesPreflightResult["items"][number]["duplicate"]["kind"]>,
): ScientSourcesPreflightResult {
  return {
    items: kinds.map((kind, index) => ({
      candidate: {
        sourceKey: `source-${index}`,
        type: "article",
        customType: null,
        title: `Source ${index}`,
        creators: [],
        issuedRaw: null,
        issuedYear: null,
        identifiers: [],
        abstract: null,
        containerTitle: null,
        publisher: null,
        volume: null,
        issue: null,
        pages: null,
        language: null,
        url: null,
        tags: [],
        externalReferences: [],
        fieldProvenance: [],
        pdfAvailable: false,
        pdfFileName: null,
        pdfAttachmentCount: 0,
      },
      duplicate: {
        kind,
        matchingSourceIds: kind === "new" ? [] : [`existing-${index}`],
        reason: kind,
      },
      metadataDiagnostics: [],
    })),
  };
}

describe("Scient Sources import outcomes", () => {
  it("separates exact duplicates from possible matches during preflight", () => {
    expect(
      preflightImportCounts(
        preflight(["new", "same-origin", "same-identifier", "same-pdf", "possible-metadata-match"]),
      ),
    ).toEqual({ imported: 0, alreadyPresent: 3, reviewRequired: 1, failed: 0 });
  });

  it("keeps unconfirmed possible matches separate in a mixed multi-file import", () => {
    const result = preflight(["new", "same-pdf", "possible-metadata-match"]);
    expect(reviewedImportCounts(result, new Set(["source-0"]))).toEqual({
      imported: 0,
      alreadyPresent: 1,
      reviewRequired: 1,
      failed: 0,
    });
  });

  it("leaves a PDF of a paper already here for the import to count, once it goes in", () => {
    // Sent to the import, which adds it to that source or finds the very file there.
    const result = preflight(["new", "same-identifier", "same-pdf"]);
    expect(reviewedImportCounts(result, new Set(["source-0", "source-1", "source-2"]))).toEqual({
      imported: 0,
      alreadyPresent: 0,
      reviewRequired: 0,
      failed: 0,
    });
  });

  it("reports imported, already-present, review-required, and failed items separately", () => {
    expect(
      completedImportCounts(
        operation([
          {
            itemKey: "imported",
            state: "imported",
            duplicateKind: "new",
            sourceId: "source-imported",
            message: null,
          },
          {
            itemKey: "duplicate",
            state: "skipped",
            duplicateKind: "same-pdf",
            sourceId: null,
            message: "Same PDF",
          },
          {
            itemKey: "review",
            state: "skipped",
            duplicateKind: "possible-metadata-match",
            sourceId: null,
            message: "Possible match",
          },
          {
            itemKey: "failed",
            state: "failed",
            sourceId: null,
            message: "Failed",
          },
        ]),
      ),
    ).toEqual({ imported: 1, alreadyPresent: 1, reviewRequired: 1, failed: 1 });
  });

  it("reveals only a newly imported source and never redirects to an existing duplicate", () => {
    const base = {
      operation: null,
      counts: { imported: 0, alreadyPresent: 1, reviewRequired: 0, failed: 0 },
    } as const;
    const duplicate: ScientSourcesImportOutcome = {
      ...base,
      kind: "already-present",
      sourceId: null,
      existingSourceId: "existing-source",
    };
    const imported: ScientSourcesImportOutcome = {
      ...base,
      kind: "imported",
      sourceId: "new-source",
      existingSourceId: null,
    };

    expect(importedSourceIdToReveal(duplicate)).toBeNull();
    expect(importedSourceIdToReveal(imported)).toBe("new-source");
  });
});

type Item = ScientSourceImportOperation["items"][number];

/** A file import begun from a project of My Library: each source is added to the project. */
function fileImport(items: ReadonlyArray<Item>): ScientSourceImportOperation {
  return {
    formatVersion: 2,
    operationId: "file-1",
    libraryId: "library-1",
    pinInstanceId: "instance-1",
    adapter: "file",
    actor: "user",
    intake: "file",
    state: "completed",
    createdAt: "2026-11-15T09:00:00.000Z",
    updatedAt: "2026-11-15T09:01:00.000Z",
    items,
  };
}

const kitReport = {
  format: "bibtex" as const,
  entryCount: 7,
  importCount: 6,
  alreadyInLibrary: 0,
  remaining: 0,
  unreadableCount: 0,
  unreadable: [],
  sameWork: [
    { citationKey: "lecun2015deep_copy", line: 41, sameAs: "lecun2015deep", identifier: "DOI" },
  ],
  incompleteAuthors: [{ sourceKey: "alphafold", label: "jumper2021alphafold", named: 3 }],
  notKept: [],
  withoutCitationKey: 0,
};

function kitItems(authorList: "completed" | "incomplete"): Item[] {
  return ["vaswani", "lecun", "alphafold", "he", "silver", "goodfellow"].map((itemKey) => ({
    itemKey,
    state: "imported",
    sourceId: `source_${itemKey}`,
    message: null,
    ...(itemKey === "lecun"
      ? {
          citationKeys: [
            { citationKey: "lecun2015deep", outcome: "added" as const },
            { citationKey: "lecun2015deep_copy", outcome: "added" as const },
          ],
        }
      : {}),
    ...(itemKey === "alphafold" ? { authorList } : {}),
  }));
}

describe("what a finished import says it did", () => {
  it("counts what came in from the finished items, not from what the file staged", () => {
    const items = kitItems("completed");
    items[0] = { ...items[0]!, state: "failed", sourceId: null, message: "The disk is full." };
    const receipt = describeImport(
      {
        operation: fileImport(items),
        outcome: null,
        referenceFile: { name: "references.bib", report: kitReport },
        target: "project",
      },
      mSource,
    );
    expect(receipt.headline).toBe("5 references imported and added to this project");
    expect(receipt.notes).toContain("1 could not be imported");
    expect(receipt).toMatchObject({ tone: "error", failures: ["The disk is full."] });
  });
});
