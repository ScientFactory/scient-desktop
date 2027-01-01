// oxlint-disable effecttsgo/node-builtin-import -- This test exercises the real project filesystem boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import {
  editableMetadataFromRecord,
  type ScientSourceCandidate,
} from "@scientfactory/scient-sources";
import {
  importScientSource,
  updateScientSourceMetadata,
  listScientSourceRecords,
  readScientSourceStagedMaterial,
  stagedScientSourcePdfAbsolutePath,
  writeScientSourceStagedMaterial,
} from "@scientfactory/scient-sources/store";
import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  advanceSourceImport,
  applyRefreshedSourceMetadata,
  beginLocalPdfImport,
  uploadLocalPdfSource,
  updateSourceNote,
} from "./ScientSourcesCoordinator.ts";

const fixtures: string[] = [];

const candidate: ScientSourceCandidate = {
  sourceKey: "PREVIEW1",
  type: "article",
  customType: null,
  title: "Previewable source",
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
  externalReferences: [
    {
      system: "zotero",
      libraryId: "0",
      itemKey: "PREVIEW1",
      itemVersion: 1,
      rawItemType: "journalArticle",
    },
  ],
  fieldProvenance: [],
  pdfAvailable: true,
  pdfFileName: "paper.pdf",
  pdfAttachmentCount: 1,
};

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

describe("ScientSourcesCoordinator", () => {
  it("imports a local PDF through the same durable source operation model", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-source-local-"));
    fixtures.push(root);
    await initializeScientProject({ root });
    const pdfPath = NodePath.join(root, "A_local-study.pdf");
    await NodeFSP.writeFile(pdfPath, "%PDF-1.7\nlocal source\n", "utf8");

    const uploaded = await uploadLocalPdfSource({
      root,
      sourcePath: pdfPath,
      fileName: "A_local-study.pdf",
    });
    expect(uploaded.item).toMatchObject({
      candidate: {
        type: "other",
        title: "A local study",
        externalReferences: [],
        pdfAvailable: true,
      },
      duplicate: { kind: "new" },
    });

    const operationId = NodeCrypto.randomUUID();
    const operation = await beginLocalPdfImport({
      root,
      operationId,
      itemKeys: [uploaded.item.candidate.sourceKey],
      possibleMetadataMatchOverrides: [],
    });
    expect(operation.adapter).toBe("local-files");

    const completed = await advanceSourceImport({ root, operationId });
    expect(completed).toMatchObject({
      state: "completed",
      adapter: "local-files",
      items: [{ state: "imported", duplicateKind: "new" }],
    });
    const records = await listScientSourceRecords(root);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      title: "A local study",
      externalReferences: [],
      attachments: [{ kind: "pdf", fileName: "A_local-study.pdf" }],
      origin: { actor: "user", intake: "local-pdf", review: "none" },
    });
    await expect(
      readScientSourceStagedMaterial(root, uploaded.item.candidate.sourceKey),
    ).rejects.toThrow();
  });

  it("adds the PDF of a paper already here to that source, and nothing for the same file again", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-source-attach-"));
    fixtures.push(root);
    await initializeScientProject({ root });
    // Filed earlier by arXiv's DOI, which its registry calls an article, without a PDF.
    const filed = await importScientSource({
      root,
      operationId: NodeCrypto.randomUUID(),
      candidate: {
        ...candidate,
        sourceKey: "filed",
        title: "Attention Is All You Need",
        identifiers: [{ scheme: "doi", value: "10.48550/arXiv.1706.03762" }],
        externalReferences: [],
        pdfAvailable: false,
        pdfFileName: null,
        pdfAttachmentCount: 0,
      },
    });
    const pdfPath = NodePath.join(root, "1706.03762.pdf");
    await NodeFSP.writeFile(pdfPath, "%PDF-1.7\nattention\n", "utf8");
    const importPdf = async () => {
      const { item } = await uploadLocalPdfSource({
        root,
        sourcePath: pdfPath,
        fileName: "1706.03762.pdf",
      });
      // As its arXiv stamp names it (read in the adapter's own test).
      const material = await readScientSourceStagedMaterial(root, item.candidate.sourceKey);
      await writeScientSourceStagedMaterial(root, {
        ...material,
        candidate: {
          ...material.candidate,
          type: "preprint",
          title: "Attention Is All You Need",
          identifiers: [{ scheme: "arxiv", value: "1706.03762" }],
        },
      });
      const operationId = NodeCrypto.randomUUID();
      let operation = await beginLocalPdfImport({
        root,
        operationId,
        itemKeys: [item.candidate.sourceKey],
        possibleMetadataMatchOverrides: [],
      });
      while (operation.state === "running") {
        operation = await advanceSourceImport({ root, operationId });
      }
      return operation.items;
    };

    expect(await importPdf()).toMatchObject([
      {
        state: "skipped",
        duplicateKind: "same-identifier",
        sourceId: filed.record?.sourceId,
        attachedPdf: true,
      },
    ]);
    const [withPdf] = await listScientSourceRecords(root);
    expect(withPdf?.attachments).toMatchObject([{ kind: "pdf", fileName: "1706.03762.pdf" }]);

    const [again] = await importPdf();
    expect(again).toMatchObject({ state: "skipped", sourceId: filed.record?.sourceId });
    expect(again).not.toHaveProperty("attachedPdf");
    const records = await listScientSourceRecords(root);
    expect(records).toHaveLength(1);
    expect(records[0]?.attachments).toHaveLength(1);
  });

  it("refuses a staged PDF that changed after the researcher reviewed it", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-source-changed-"));
    fixtures.push(root);
    await initializeScientProject({ root });
    const pdfPath = NodePath.join(root, "reviewed.pdf");
    await NodeFSP.writeFile(pdfPath, "%PDF-1.7\nreviewed content\n", "utf8");

    const uploaded = await uploadLocalPdfSource({
      root,
      sourcePath: pdfPath,
      fileName: "reviewed.pdf",
    });
    const material = await readScientSourceStagedMaterial(root, uploaded.item.candidate.sourceKey);
    await NodeFSP.writeFile(
      await stagedScientSourcePdfAbsolutePath(root, material),
      "%PDF-1.7\nchanged content\n",
      "utf8",
    );

    const operationId = NodeCrypto.randomUUID();
    await beginLocalPdfImport({
      root,
      operationId,
      itemKeys: [uploaded.item.candidate.sourceKey],
      possibleMetadataMatchOverrides: [],
    });
    const completed = await advanceSourceImport({ root, operationId });

    expect(completed).toMatchObject({
      state: "completed",
      items: [
        {
          state: "failed",
          message: "The source PDF changed after review. Select it again before importing.",
        },
      ],
    });
    await expect(listScientSourceRecords(root)).resolves.toEqual([]);
    await expect(
      readScientSourceStagedMaterial(root, uploaded.item.candidate.sourceKey),
    ).resolves.toMatchObject({ sourceKey: uploaded.item.candidate.sourceKey });
  });

  it("refreshes only evidence-backed, non-empty metadata in one revision", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-source-refresh-"));
    fixtures.push(root);
    await initializeScientProject({ root });
    const imported = await importScientSource({
      root,
      operationId: NodeCrypto.randomUUID(),
      candidate: {
        ...candidate,
        title: "PEDS_20174087 1..3",
        abstract: "Keep this abstract.",
        fieldProvenance: [
          { field: "title", origin: "local-pdf", sourceField: "filename" },
          { field: "abstract", origin: "crossref", sourceField: "abstract" },
        ],
      },
    });
    const record = imported.record;
    if (!record) throw new Error("Expected an imported record.");
    const noted = await updateSourceNote({
      root,
      sourceId: record.sourceId,
      expectedRevision: record.revision,
      note: "Keep this note.",
    });
    const notedRecord = noted.record;

    const result = await applyRefreshedSourceMetadata({
      root,
      record: notedRecord,
      candidate: {
        ...candidate,
        title: "Timing and Location of Emergency Department Revisits",
        creators: [
          {
            creatorType: "author",
            givenName: "Daniel",
            familyName: "Goldman",
            literalName: null,
          },
        ],
        abstract: null,
        fieldProvenance: [
          { field: "title", origin: "local-pdf", sourceField: "document-info/title" },
          { field: "creators", origin: "doi", sourceField: "author" },
          { field: "abstract", origin: "doi", sourceField: "abstract" },
        ],
      },
    });

    expect(result).toMatchObject({
      outcome: "refreshed",
      record: {
        revision: 3,
        title: "Timing and Location of Emergency Department Revisits",
        creators: [{ familyName: "Goldman" }],
        abstract: "Keep this abstract.",
        note: "Keep this note.",
      },
    });
    expect(result.record.fieldProvenance).toEqual([
      { field: "abstract", origin: "crossref", sourceField: "abstract" },
      { field: "title", origin: "local-pdf", sourceField: "document-info/title" },
      { field: "creators", origin: "doi", sourceField: "author" },
    ]);
    expect((await listScientSourceRecords(root))[0]).toMatchObject({
      revision: 3,
      title: "Timing and Location of Emergency Department Revisits",
      abstract: "Keep this abstract.",
      note: "Keep this note.",
    });
  });

  it("refreshes untouched fields while preserving edits and deliberate removals", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-refresh-edits-"));
    fixtures.push(root);
    await initializeScientProject({ root });
    const { record: initial } = await importScientSource({
      root,
      operationId: NodeCrypto.randomUUID(),
      candidate: { ...candidate, abstract: "Remove this text" },
    });
    if (!initial) throw new Error("Missing record");
    const { record } = await updateScientSourceMetadata({
      root,
      sourceId: initial.sourceId,
      expectedRevision: initial.revision,
      metadata: {
        ...editableMetadataFromRecord(initial),
        title: "Corrected title",
        issuedYear: 2001,
        issuedRaw: "2001",
        abstract: null,
      },
    });
    const result = await applyRefreshedSourceMetadata({
      root,
      record,
      candidate: {
        ...candidate,
        issuedRaw: "2002",
        issuedYear: 2002,
        abstract: "Removed text",
        volume: "12",
        fieldProvenance: ["title", "issuedRaw", "issuedYear", "abstract", "volume"].map(
          (field) => ({ field, origin: "doi", sourceField: field }),
        ),
      },
    });
    expect(result.changedFields).toEqual(["volume"]);
    expect(result.record).toMatchObject({
      title: "Corrected title",
      issuedYear: 2001,
      issuedRaw: "2001",
      abstract: null,
      volume: "12",
    });
    expect(result.record.fieldProvenance).toEqual(
      expect.arrayContaining([...record.fieldProvenance]),
    );
  });

  it("can correct initial agent guesses and add registry identifiers even after a note", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-refresh-input-"));
    fixtures.push(root);
    await initializeScientProject({ root });
    const doi = { scheme: "doi", value: "10.1000/abc" };
    const { record } = await importScientSource({
      root,
      operationId: NodeCrypto.randomUUID(),
      candidate: {
        ...candidate,
        issuedYear: 1990,
        issuedRaw: "1990",
        identifiers: [doi],
        fieldProvenance: ["issuedYear", "issuedRaw", "identifiers", "identifiers.0"].map(
          (field) => ({ field, origin: "agent", sourceField: null }),
        ),
      },
    });
    if (!record) throw new Error("Missing record");
    const noted = await updateSourceNote({
      root,
      sourceId: record.sourceId,
      expectedRevision: record.revision,
      note: "Keep this note.",
    });
    const identifiers = [doi, { scheme: "pmid", value: "12345678" }];
    const result = await applyRefreshedSourceMetadata({
      root,
      record: noted.record,
      candidate: {
        ...candidate,
        issuedYear: 2020,
        issuedRaw: "2020",
        identifiers,
        fieldProvenance: ["issuedYear", "issuedRaw", "identifiers"].map((field) => ({
          field,
          origin: "doi",
          sourceField: field,
        })),
      },
    });
    expect(result.record).toMatchObject({ issuedYear: 2020, issuedRaw: "2020", identifiers });
  });

  it("does not apply a filled refresh field that has no provenance", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-source-refresh-"));
    fixtures.push(root);
    await initializeScientProject({ root });
    const imported = await importScientSource({
      root,
      operationId: NodeCrypto.randomUUID(),
      candidate: {
        ...candidate,
        title: "Keep the sourced title",
        fieldProvenance: [{ field: "title", origin: "user", sourceField: null }],
      },
    });
    const record = imported.record;
    if (!record) throw new Error("Expected an imported record.");

    const result = await applyRefreshedSourceMetadata({
      root,
      record,
      candidate: {
        ...candidate,
        title: "Unsourced overwrite",
        fieldProvenance: [],
      },
    });

    expect(result).toMatchObject({
      outcome: "unchanged",
      record: { revision: 1, title: "Keep the sourced title" },
    });
  });
});
