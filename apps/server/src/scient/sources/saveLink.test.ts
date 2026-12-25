// oxlint-disable effecttsgo/node-builtin-import -- Saved-link tests exercise the real project filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import type { ScientSourceIdentifier } from "@scientfactory/scient-sources";
import {
  listScientSourceRecords,
  readScientSourceRecord,
} from "@scientfactory/scient-sources/store";
import { describe, expect, it } from "@effect/vitest";

import type { LinkedWork } from "./linkPreview.ts";
import { saveLinkedWork } from "./saveLink.ts";
import type { ResolveSourceIdentifierBatch } from "./SourceIdentifierAdd.ts";

async function project(): Promise<AsyncDisposable & { readonly root: string }> {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-save-link-"));
  await initializeScientProject({ root });
  return { root, [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }) };
}

const registry: ResolveSourceIdentifierBatch = async (identifiers) =>
  identifiers.map((identifier) =>
    identifier.value === "10.2307/1879431"
      ? {
          status: "found",
          identifier,
          retrievedAt: "2026-12-24T00:00:00.000Z",
          metadata: {
            type: "article",
            title: 'The Market for "Lemons"',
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

  it("says why instead of saving a bare address", async () => {
    await using fixture = await project();
    const unknown = await save(
      fixture.root,
      "https://academic.oup.com/qje/article/84/3/488/1",
      null,
      null,
    );
    expect(unknown).toMatchObject({ outcome: "not-added" });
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
