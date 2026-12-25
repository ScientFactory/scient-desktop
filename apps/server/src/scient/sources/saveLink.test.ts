// oxlint-disable effecttsgo/node-builtin-import -- Saved-link tests exercise the real project filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import type { ScientSourceIdentifier } from "@scientfactory/scient-sources";
import {
  importScientSource,
  listScientSourceRecords,
  readScientSourceRecord,
} from "@scientfactory/scient-sources/store";
import { describe, expect, it } from "@effect/vitest";

import { previewTarget } from "@t3tools/shared/scientLinkTarget";

import type { LinkedWork } from "./linkPreview.ts";
import { matchingSource } from "./linkSource.ts";
import { saveLinkedWork } from "./saveLink.ts";
import {
  identifierOnlyCandidate,
  type ResolveSourceIdentifierBatch,
} from "./SourceIdentifierAdd.ts";

async function project(): Promise<AsyncDisposable & { readonly root: string }> {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-save-link-"));
  await initializeScientProject({ root });
  return { root, [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }) };
}

const registered: Record<string, string> = {
  "10.2307/1879431": 'The Market for "Lemons"',
  "1706.03762": "Attention Is All You Need",
  "10.1234/sea": "Temperature records of the deep sea",
  "10.1234/untitled": "  ",
};
const registry: ResolveSourceIdentifierBatch = async (identifiers) =>
  identifiers.map((identifier) =>
    identifier.value in registered
      ? {
          status: "found",
          identifier,
          retrievedAt: "2026-12-24T00:00:00.000Z",
          metadata: {
            type: "article",
            title: registered[identifier.value]!,
            creators: [
              {
                creatorType: "author",
                givenName: "George A.",
                familyName: "Akerlof",
                literalName: null,
              },
            ],
            issuedRaw: "1970",
            issuedYear: 1970,
            identifiers: [identifier],
            abstract: null,
            abstractSections: [],
            containerTitle: "The Quarterly Journal of Economics",
            publisher: null,
            volume: null,
            issue: null,
            pages: null,
            language: null,
            url: null,
          },
        }
      : { status: "unavailable", identifier },
  );

const save = (
  root: string,
  url: string,
  title: string | null,
  identifier: ScientSourceIdentifier | null,
  tags: LinkedWork["tags"] = [],
) =>
  saveLinkedWork({
    root,
    page: { url, title, selection: null, meta: [] },
    actor: "user",
    enrich: false,
    resolveIdentifiers: registry,
    readWork: async () => ({ identifier, tags }),
  });

describe("saving a link to the Library", () => {
  it("saves a paper's full record from its address alone, and once", async () => {
    await using fixture = await project();
    const url = "https://www.jstor.org/stable/1879431";
    const doi = { scheme: "doi", value: "10.2307/1879431" };
    const saved = await save(fixture.root, url, null, doi);
    expect(saved).toMatchObject({ outcome: "added" });
    if (saved.outcome !== "added") return;
    await expect(readScientSourceRecord(fixture.root, saved.sourceId)).resolves.toMatchObject({
      title: 'The Market for "Lemons"',
      containerTitle: "The Quarterly Journal of Economics",
      creators: [{ familyName: "Akerlof" }],
      verification: { state: "verified" },
    });
    expect(await save(fixture.root, url, null, doi)).toMatchObject({
      outcome: "existing",
      sourceId: saved.sourceId,
    });
  });

  it("saves nothing when the address names another paper than the card showed", async () => {
    await using fixture = await project();
    const url = "https://www.jstor.org/stable/1879431";
    const doi = { scheme: "doi", value: "10.2307/1879431" };
    const shown = "Blood pressure in young adults";
    // The registry's record of the address is another work.
    expect(await save(fixture.root, url, shown, doi)).toMatchObject({
      outcome: "not-added",
      message: expect.stringContaining("Lemons"),
    });
    await expect(listScientSourceRecords(fixture.root)).resolves.toEqual([]);
    // So is the Library's, which a card would not have offered as this paper either.
    const held = await save(fixture.root, url, 'The market for "lemons"', doi);
    expect(held).toMatchObject({ outcome: "added" });
    const records = await listScientSourceRecords(fixture.root);
    expect(matchingSource(records, { url, doi: doi.value, title: shown })).toBeNull();
    expect(await save(fixture.root, url, shown, doi)).toMatchObject({
      outcome: "not-added",
      reason: "identifier-mismatch",
      matchingSourceIds: [records[0]?.sourceId],
    });
    await expect(listScientSourceRecords(fixture.root)).resolves.toHaveLength(1);

    // A page may state two papers, and the DOI of the one its card did not show.
    const page = "https://papers.example.org/sea";
    const mixed = [
      { name: "dc.title", content: "Temperature records of the deep sea" },
      { name: "citation_title", content: shown },
      { name: "citation_doi", content: "10.1234/sea" },
    ];
    // While the registry cannot say whose DOI it is, nothing is kept under it.
    const unchecked = [...mixed.slice(0, 2), { name: "citation_doi", content: "10.1234/offline" }];
    expect(await save(fixture.root, page, shown, null, unchecked)).toMatchObject({
      outcome: "not-added",
    });
    const kept = await save(fixture.root, page, shown, null, mixed);
    expect(kept).toMatchObject({ outcome: "added" });
    if (kept.outcome !== "added") return;
    await expect(readScientSourceRecord(fixture.root, kept.sourceId)).resolves.toMatchObject({
      title: shown,
      identifiers: [],
    });
    // Later that address shows something else: the paper saved under it is not that.
    expect(await save(fixture.root, page, "A survey of alpine lichens", null)).toMatchObject({
      outcome: "not-added",
      reason: "identifier-mismatch",
      matchingSourceIds: [kept.sourceId],
    });
    // A chapter's page may state its book's ISBN; an untitled book cannot bear out the title.
    const isbn = { scheme: "isbn", value: "9780262033848" };
    const book = await importScientSource({
      root: fixture.root,
      operationId: "untitled-book",
      candidate: identifierOnlyCandidate([isbn], "user"),
      actor: "user",
    });
    const chapter = await save(fixture.root, "https://books.example.org/1", null, null, [
      { name: "citation_title", content: "Getting Started" },
      { name: "citation_isbn", content: isbn.value },
    ]);
    expect(chapter).toMatchObject({ outcome: "added" });
    expect(chapter).not.toMatchObject({ sourceId: book.record?.sourceId });
    // A DOI the page's own title bears out is the paper.
    const sea = await save(fixture.root, "https://papers.example.org/s", null, null, [
      { name: "citation_title", content: "Temperature records of the deep sea" },
      { name: "citation_doi", content: "10.1234/sea" },
    ]);
    expect(sea).toMatchObject({ outcome: "added" });
    if (sea.outcome !== "added") return;
    await expect(readScientSourceRecord(fixture.root, sea.sourceId)).resolves.toMatchObject({
      identifiers: [{ scheme: "doi", value: "10.1234/sea" }],
      verification: { state: "verified" },
    });
  });

  it("finds a paper saved from a link under every address of the same work", async () => {
    await using fixture = await project();
    const saved: string[] = [];
    for (const [address, title, others] of [
      [
        "https://doi.org/10.48550/arXiv.1706.03762",
        "Attention Is All You Need",
        ["https://arxiv.org/html/1706.03762v2", "https://arxiv.org/pdf/1706.03762"],
      ],
      [
        "https://www.jstor.org/stable/1879431#metadata",
        'The Market for "Lemons"',
        ["https://doi.org/10.2307/1879431"],
      ],
      [
        "https://journals.example.org/article?doi=10.1234/sea&utm_source=x",
        "Temperature records of the deep sea",
        [],
      ],
    ] as const) {
      // What the card sends: the address as the app keeps it, and no title when none arrived.
      const url = previewTarget(address)!.original;
      const result = await saveLinkedWork({
        root: fixture.root,
        page: { url, title: null, selection: null, meta: [] },
        actor: "user",
        enrich: false,
        resolveIdentifiers: registry,
      });
      expect([address, result]).toEqual([address, expect.objectContaining({ outcome: "added" })]);
      if (result.outcome !== "added") continue;
      saved.push(result.sourceId);
      const records = await listScientSourceRecords(fixture.root);
      for (const again of [address, ...others])
        expect([
          again,
          matchingSource(records, { url: previewTarget(again)!.original, doi: "", title })
            ?.sourceId,
        ]).toEqual([again, result.sourceId]);
    }
    expect(new Set(saved).size).toBe(3);
  });

  it("says why instead of saving a bare address", async () => {
    await using fixture = await project();
    const unknown = await save(
      fixture.root,
      "https://academic.oup.com/qje/article/84/3/488/1",
      null,
      null,
    );
    expect(unknown).toMatchObject({ outcome: "not-added" });
    expect(
      await save(fixture.root, "https://www.youtube.com/watch?v=jNQXAC9IVRw", "   ", null),
    ).toMatchObject({ outcome: "not-added" });
    const untitled = { scheme: "doi", value: "10.1234/untitled" };
    expect(
      await save(fixture.root, "https://doi.org/10.1234/untitled", null, untitled),
    ).toMatchObject({ outcome: "not-added", message: expect.stringContaining("no title") });
    const refused = await save(fixture.root, "https://www.semanticscholar.org/paper/x", null, {
      scheme: "s2",
      value: "204e3073870fae3d05bcbc2f6a8e263d9b72e776",
    });
    expect(refused).toMatchObject({
      outcome: "not-added",
      message: expect.stringContaining("Accounts & secrets"),
    });
    await expect(listScientSourceRecords(fixture.root)).resolves.toEqual([]);
  });

  it("keeps the authors and venue a page without an identifier states", async () => {
    await using fixture = await project();
    const saved = await save(
      fixture.root,
      "https://proceedings.mlr.press/v37/ioffe15.html",
      // The card may have opened before the page answered.
      null,
      null,
      [
        { name: "citation_title", content: "Batch Normalization" },
        { name: "citation_author", content: "Ioffe, Sergey" },
        { name: "citation_conference_title", content: "ICML" },
      ],
    );
    expect(saved).toMatchObject({ outcome: "added" });
    if (saved.outcome !== "added") return;
    await expect(readScientSourceRecord(fixture.root, saved.sourceId)).resolves.toMatchObject({
      title: "Batch Normalization",
      creators: [{ familyName: "Ioffe" }],
      containerTitle: "ICML",
    });
  });
});
