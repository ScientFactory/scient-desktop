// oxlint-disable effecttsgo/global-date -- Fixed Date values make retrieval timestamps deterministic.
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import type { ScientSourceCandidate } from "@scientfactory/scient-sources";

import type { MetadataRequest } from "./metadataHttp.ts";
import {
  applyResolvedSourceMetadata,
  cslIssuedDate,
  resolveSourceIdentifier,
  titlesAgree,
} from "./SourceIdentifierResolver.ts";

const now = () => new Date("2026-11-10T12:00:00.000Z");

function respond(status: number, body: unknown, finalUrl?: string): MetadataRequest {
  return async (url) => ({
    status,
    body: typeof body === "string" ? body : JSON.stringify(body),
    url: new URL(finalUrl ?? url),
  });
}

const doi = [{ scheme: "doi", value: "https://doi.org/10.1000/ABC.123" }];
const pmid = [{ scheme: "pmid", value: "31452104" }];

const baseCandidate: ScientSourceCandidate = {
  sourceKey: "agent_key",
  type: "other",
  customType: "Guess",
  title: "Agent title",
  creators: [],
  issuedRaw: null,
  issuedYear: null,
  identifiers: [{ scheme: "doi", value: "10.1000/abc" }],
  abstract: "Agent abstract.",
  containerTitle: null,
  publisher: null,
  volume: null,
  issue: null,
  pages: null,
  language: "de",
  url: null,
  tags: ["reading"],
  externalReferences: [],
  fieldProvenance: [
    { field: "title", origin: "agent", sourceField: null },
    { field: "abstract", origin: "agent", sourceField: null },
  ],
  pdfAvailable: false,
  pdfFileName: null,
  pdfAttachmentCount: 0,
};

describe("resolveSourceIdentifier", () => {
  it("uses the matching Crossref work when DOI negotiation fails and keeps collective authors and eLocators", async () => {
    const request: MetadataRequest = async (url, headers) => {
      if (url.hostname === "doi.org") throw new Error("upstream timed out");
      expect(url.hostname).toBe("api.crossref.org");
      return respond(200, {
        message: {
          DOI: "10.1000/ABC.123",
          type: "journal-article",
          title: ["Trial report"],
          author: [{ family: "Day" }, { name: "Study Group" }],
          "container-title": ["Journal"],
          "article-number": "e308",
        },
      })(url, headers);
    };
    const result = await resolveSourceIdentifier(doi, { request, now });
    if (result?.status !== "found") throw new Error("Expected DOI metadata");
    expect(applyResolvedSourceMetadata(baseCandidate, result).fieldProvenance).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "creators",
          origin: "crossref",
          sourceField: "works/{doi}/author",
        }),
        expect.objectContaining({
          field: "pages",
          origin: "crossref",
          sourceField: "works/{doi}/article-number",
        }),
      ]),
    );
    expect(result).toMatchObject({
      status: "found",
      metadata: {
        title: "Trial report",
        creators: [{ familyName: "Day" }, { literalName: "Study Group" }],
        containerTitle: "Journal",
        pages: "e308",
      },
    });
  });

  it("stops after a complete response, definitive absence or denied send", async () => {
    for (const [status, expected] of [
      [200, "found"],
      [404, "not-found"],
      [0, "unavailable"],
    ] as const) {
      const request = vi.fn(
        respond(status, {
          title: "Title",
          type: "journal-article",
          author: [{ name: "Team" }],
          "container-title": "Journal",
        }),
      );
      const result = await resolveSourceIdentifier(doi, { request });
      expect(result?.status).toBe(expected);
      expect(request).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps a titled DOI response at the deadline while the optional lookup is pending", async () => {
    const result = await resolveSourceIdentifier(doi, {
      deadlineMs: 50,
      request: async (url, headers) =>
        url.hostname === "doi.org"
          ? respond(200, { title: "Known", type: "journal-article" })(url, headers)
          : new Promise<never>(() => {}),
    });
    expect(result).toMatchObject({ status: "found", metadata: { title: "Known" } });
  });
  it("does not verify a different DOI returned by either registry", async () => {
    const other = { DOI: "10.1000/other", title: "Another work" };
    const result = await resolveSourceIdentifier(doi, {
      request: respond(200, { ...other, message: other }),
    });
    expect(result?.status).toBe("unavailable");
  });

  it("keeps a DOI's page range and fills only missing article fields from the same work", async () => {
    const base = {
      DOI: "10.1000/abc.123",
      type: "journal-article",
      title: "Trial report",
      page: "2-5",
      "article-number": "e2",
    };
    const request: MetadataRequest = async (url, headers) =>
      respond(
        200,
        url.hostname === "doi.org"
          ? base
          : {
              message: {
                ...base,
                page: "2",
                author: [{ name: "Study Group" }],
                "container-title": ["Journal"],
              },
            },
      )(url, headers);
    const result = await resolveSourceIdentifier(doi, { request });
    if (result?.status !== "found") throw new Error("Expected DOI metadata");
    expect(applyResolvedSourceMetadata(baseCandidate, result).fieldProvenance).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "containerTitle",
          origin: "crossref",
          sourceField: "works/{doi}/container-title",
        }),
        expect.objectContaining({ field: "pages", origin: "doi", sourceField: "page" }),
      ]),
    );
    expect(result).toMatchObject({
      status: "found",
      metadata: {
        pages: "2-5",
        creators: [{ literalName: "Study Group" }],
        containerTitle: "Journal",
      },
    });
  });

  it("maps doi.org CSL-JSON into source metadata", async () => {
    const request = vi.fn<MetadataRequest>(
      respond(200, {
        type: "article-journal",
        title: ["Measured outcomes in a cohort"],
        author: [
          { given: "Ada", family: "Lovelace" },
          { literal: "The Cohort Consortium" },
          { given: "" },
        ],
        issued: { "date-parts": [[2021, 3, 5]] },
        DOI: "10.1000/abc.123",
        ISSN: ["1234-5678"],
        "container-title": "Journal of Measurements",
        volume: 12,
        page: "1-9",
      }),
    );

    const resolution = await resolveSourceIdentifier(doi, { request, now });

    expect(request.mock.calls[0]?.[0].href).toBe("https://doi.org/10.1000/abc.123");
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      Accept: "application/vnd.citationstyles.csl+json",
    });
    expect(resolution).toEqual({
      status: "found",
      identifier: { scheme: "doi", value: "10.1000/abc.123" },
      retrievedAt: "2026-11-10T12:00:00.000Z",
      metadata: {
        type: "article",
        title: "Measured outcomes in a cohort",
        creators: [
          { creatorType: "author", givenName: "Ada", familyName: "Lovelace", literalName: null },
          {
            creatorType: "author",
            givenName: null,
            familyName: null,
            literalName: "The Cohort Consortium",
          },
        ],
        issuedRaw: "2021-03-05",
        issuedYear: 2021,
        identifiers: [
          { scheme: "doi", value: "10.1000/abc.123" },
          { scheme: "issn", value: "1234-5678" },
        ],
        abstract: null,
        abstractSections: [],
        containerTitle: "Journal of Measurements",
        publisher: null,
        volume: "12",
        issue: null,
        pages: "1-9",
        language: null,
        url: "https://doi.org/10.1000/abc.123",
        editorialNotices: [],
      },
    });
  });

  it.each([
    {
      name: "doi.org reports the DOI unregistered",
      request: respond(404, ""),
      status: "not-found",
    },
    {
      name: "the agency behind doi.org answers 404",
      request: respond(404, "", "https://api.crossref.org/works/10.1000/abc.123"),
      status: "unavailable",
    },
    {
      name: "the request fails",
      request: (() => Promise.reject(new Error("offline"))) satisfies MetadataRequest,
      status: "unavailable",
    },
  ])("returns $status when $name", async ({ request, status }) => {
    await expect(resolveSourceIdentifier(doi, { request, now })).resolves.toEqual({
      status,
      identifier: { scheme: "doi", value: "10.1000/abc.123" },
    });
  });

  it("treats a malformed DOI as not found without asking the registry", async () => {
    const request = vi.fn<MetadataRequest>();
    await expect(
      resolveSourceIdentifier([{ scheme: "doi", value: "not-a-doi" }], { request }),
    ).resolves.toEqual({ status: "not-found", identifier: { scheme: "doi", value: "not-a-doi" } });
    expect(request).not.toHaveBeenCalled();
  });

  it("reads a Crossref title with inline markup as plain text", async () => {
    // Recorded from doi.org (Crossref CSL) for 10.1128/mmbr.00226-24 on 2026-11-11, shortened.
    const resolution = await resolveSourceIdentifier(
      [{ scheme: "doi", value: "10.1128/mmbr.00226-24" }],
      {
        request: respond(200, {
          type: "journal-article",
          title: "Cell wall hydrolases of\n                    <i>Escherichia coli</i>",
          DOI: "10.1128/mmbr.00226-24",
          "container-title": "Microbiology and Molecular Biology Reviews",
        }),
      },
    );
    expect(resolution?.status === "found" && resolution.metadata.title).toBe(
      "Cell wall hydrolases of Escherichia coli",
    );
    // doi.org's content negotiation spells the type differently from Crossref's own API.
    expect(resolution?.status === "found" && resolution.metadata.type).toBe("article");
  });

  it("calls a deposit at arXiv a preprint, as the DOI registry calls it an article", async () => {
    const resolution = await resolveSourceIdentifier(
      [{ scheme: "doi", value: "10.48550/arXiv.1706.03762" }],
      {
        request: respond(200, {
          type: "article",
          title: "Attention Is All You Need",
          DOI: "10.48550/ARXIV.1706.03762",
        }),
      },
    );
    expect(resolution?.status === "found" && resolution.metadata.type).toBe("preprint");
  });

  it("keeps a registry's own name for a type Scient has none for", async () => {
    const resolution = await resolveSourceIdentifier([{ scheme: "doi", value: "10.5555/iso.1" }], {
      request: respond(200, { type: "standard", title: "A standard", DOI: "10.5555/iso.1" }),
    });
    if (resolution?.status !== "found") throw new Error("Expected the DOI to resolve.");
    const candidate = applyResolvedSourceMetadata(
      {
        sourceKey: "pdf",
        type: "other",
        customType: null,
        title: null,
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
        pdfAvailable: true,
        pdfFileName: "standard.pdf",
        pdfAttachmentCount: 1,
      },
      resolution,
    );
    expect([candidate.type, candidate.customType]).toEqual(["other", "standard"]);
  });

  it("maps a PubMed summary into source metadata", async () => {
    const request = vi.fn<MetadataRequest>(
      respond(200, {
        result: {
          uids: ["31452104"],
          "31452104": {
            title: "A trial of measured outcomes.",
            authors: [{ name: "Lovelace A" }, { name: "Trial Collaborative Group" }],
            pubdate: "2019 Aug 26",
            fulljournalname: "The Journal of Trials",
            volume: "4",
            lang: ["eng"],
            articleids: [
              { idtype: "pubmed", value: "31452104" },
              { idtype: "doi", value: "10.1000/trial" },
            ],
          },
        },
      }),
    );

    const resolution = await resolveSourceIdentifier(pmid, { request, now });

    expect(request.mock.calls[0]?.[0].href).toContain("esummary.fcgi?db=pubmed&id=31452104");
    expect(resolution).toMatchObject({
      status: "found",
      identifier: { scheme: "pmid", value: "31452104" },
      metadata: {
        type: "article",
        title: "A trial of measured outcomes.",
        creators: [
          { givenName: "A", familyName: "Lovelace", literalName: null },
          { givenName: null, familyName: null, literalName: "Trial Collaborative Group" },
        ],
        issuedRaw: "2019 Aug 26",
        issuedYear: 2019,
        identifiers: [
          { scheme: "pmid", value: "31452104" },
          { scheme: "doi", value: "10.1000/trial" },
        ],
        containerTitle: "The Journal of Trials",
        language: "eng",
        url: "https://pubmed.ncbi.nlm.nih.gov/31452104/",
      },
    });
  });

  it.each([
    { name: "has no entry for it", body: { result: { uids: [] } } },
    {
      name: "reports an error entry",
      body: { result: { "31452104": { error: "cannot get document summary" } } },
    },
  ])("returns not-found when PubMed $name", async ({ body }) => {
    await expect(resolveSourceIdentifier(pmid, { request: respond(200, body) })).resolves.toEqual({
      status: "not-found",
      identifier: { scheme: "pmid", value: "31452104" },
    });
  });
});

describe("cslIssuedDate", () => {
  it.each([
    { issued: { "date-parts": [[2021, 13, null]] }, expected: { raw: "2021", year: 2021 } },
    { issued: { raw: "Spring 1999" }, expected: { raw: "Spring 1999", year: 1999 } },
  ])("reads $issued", ({ issued, expected }) => {
    expect(cslIssuedDate(issued)).toEqual(expected);
  });
});

describe("titlesAgree", () => {
  it.each([
    {
      claimed: "Deep <i>learning</i> for café networks",
      resolved: "Deep learning for cafe networks: a review",
      agree: true,
    },
    {
      claimed: "Protein folding in yeast cells",
      resolved: "Protein expression in mammalian neurons",
      agree: false,
    },
    { claimed: "On the", resolved: "Measured outcomes", agree: false },
    { claimed: "CO2 transport", resolved: "CO<sub>2</sub> transport.", agree: true },
    { claimed: "CO 2 transport", resolved: "CO<sub>2</sub> transport.", agree: true },
    { claimed: "CO2 transport", resolved: "H<sub>2</sub> transport.", agree: false },
    { claimed: "Dose: 1.0 mg", resolved: "Dose: 10 mg", agree: false },
  ])("$claimed vs $resolved -> $agree", ({ claimed, resolved, agree }) => {
    expect(titlesAgree(claimed, resolved)).toBe(agree);
  });
});

describe("applyResolvedSourceMetadata", () => {
  it("drops conflicting catalogue pagination and respects registry locators", async () => {
    const candidate: ScientSourceCandidate = {
      ...baseCandidate,
      identifiers: doi,
      title: "History of urban architecture",
      pages: "357-362",
      fieldProvenance: [{ field: "pages", origin: "openalex", sourceField: "biblio" }],
    };
    const apply = async (fields: Record<string, string>, source = candidate) => {
      const result = await resolveSourceIdentifier(doi, {
        request: respond(200, {
          DOI: "10.1000/abc.123",
          title: candidate.title,
          author: [{ family: "Ahmed" }],
          "container-title": "History",
          ...fields,
        }),
      });
      if (result?.status !== "found") throw new Error("Missing registry record");
      return applyResolvedSourceMetadata(source, result);
    };
    const conflict = await apply({ title: "Geology of the western Andes" });
    expect(conflict.pages).toBeNull();
    expect(conflict.fieldProvenance.some((entry) => entry.field === "pages")).toBe(false);
    expect((await apply({ page: "401" })).pages).toBe("401");
    expect((await apply({ "article-number": "e352" })).pages).toBe("e352");
    const imported = { ...candidate, pages: "1-8", fieldProvenance: [] };
    expect((await apply({ "article-number": "e352" }, imported)).pages).toBe("e352");
  });

  it("keeps the agent's language, tags and abstract where the registry has none", () => {
    const candidate = baseCandidate;
    const identifier = { scheme: "doi", value: "10.1000/abc" };
    const applied = applyResolvedSourceMetadata(candidate, {
      status: "found",
      identifier,
      retrievedAt: "2026-11-10T12:00:00.000Z",
      metadata: {
        type: "article",
        title: "Registry title",
        creators: [],
        issuedRaw: null,
        issuedYear: null,
        identifiers: [identifier],
        abstract: null,
        abstractSections: [],
        containerTitle: null,
        publisher: null,
        volume: null,
        issue: null,
        pages: null,
        language: "en",
        url: "https://doi.org/10.1000/abc",
      },
    });

    expect(applied).toMatchObject({
      type: "article",
      customType: null,
      title: "Registry title",
      abstract: "Agent abstract.",
      language: "de",
      tags: ["reading"],
      url: "https://doi.org/10.1000/abc",
    });
    expect(applied.fieldProvenance).toEqual([
      { field: "abstract", origin: "agent", sourceField: null },
      {
        field: "type",
        origin: "doi",
        sourceField: "type",
        sourceIdentifier: identifier,
        retrievedAt: "2026-11-10T12:00:00.000Z",
      },
      {
        field: "title",
        origin: "doi",
        sourceField: "title",
        sourceIdentifier: identifier,
        retrievedAt: "2026-11-10T12:00:00.000Z",
      },
      {
        field: "url",
        origin: "doi",
        sourceField: "URL",
        sourceIdentifier: identifier,
        retrievedAt: "2026-11-10T12:00:00.000Z",
      },
    ]);
  });
});
