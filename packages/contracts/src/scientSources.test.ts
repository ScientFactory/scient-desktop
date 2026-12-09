import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  ScientSourceAttachmentPreviewResult,
  ScientSourceMetadataUpdateRequest,
  ScientSourceRemovalRequest,
  ScientSourceRemovalResult,
} from "./scientSources.ts";

const decodeScientSourceRemovalRequest = Schema.decodeUnknownSync(ScientSourceRemovalRequest);
const decodeScientSourceRemovalResult = Schema.decodeUnknownSync(ScientSourceRemovalResult);

const decodeScientSourceAttachmentPreviewResult = Schema.decodeUnknownSync(
  ScientSourceAttachmentPreviewResult,
);
const decodeScientSourceMetadataUpdateRequest = Schema.decodeUnknownSync(
  ScientSourceMetadataUpdateRequest,
);

describe("Scient sources contracts", () => {
  it("returns a signed preview URL without a host filesystem path", () => {
    const decoded = decodeScientSourceAttachmentPreviewResult({
      relativeUrl: "/api/assets/source-token/abcdef.pdf",
      expiresAt: 1_786_000_000_000,
      absolutePath: "/project/.scient/sources/files/sha256/ab/abcdef.pdf",
    });
    expect(decoded).toEqual({
      relativeUrl: "/api/assets/source-token/abcdef.pdf",
      expiresAt: 1_786_000_000_000,
    });
    expect(decoded).not.toHaveProperty("absolutePath");
  });

  it("round-trips bounded editable metadata without accepting protected source fields", () => {
    const decoded = decodeScientSourceMetadataUpdateRequest({
      root: "/project",
      sourceId: "source_123",
      expectedRevision: 2,
      metadata: {
        type: "article",
        title: "Corrected title",
        creators: [],
        issuedRaw: "2026",
        issuedYear: 2026,
        identifiers: [{ scheme: "doi", value: "10.1000/test" }],
        abstract: null,
        containerTitle: "Journal",
        publisher: null,
        volume: null,
        issue: null,
        pages: null,
        language: "en",
        url: null,
        tags: [],
      },
    });

    expect(decoded).toMatchObject({ sourceId: "source_123", expectedRevision: 2 });
    expect(decoded.metadata).not.toHaveProperty("attachments");
    expect(decoded.metadata).not.toHaveProperty("externalReferences");
  });

  it("requires optimistic concurrency and reports attachment cleanup", () => {
    expect(
      decodeScientSourceRemovalRequest({
        root: "/project",
        sourceId: "source_123",
        expectedRevision: 3,
      }),
    ).toEqual({ root: "/project", sourceId: "source_123", expectedRevision: 3 });
    expect(
      decodeScientSourceRemovalResult({
        outcome: "removed",
        sourceId: "source_123",
        revision: 3,
        removedAttachmentCount: 1,
        retainedAttachmentCount: 0,
      }),
    ).toMatchObject({ outcome: "removed", revision: 3, removedAttachmentCount: 1 });
  });
});
