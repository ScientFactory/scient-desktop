import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as Redacted from "effect/Redacted";
import {
  articleAddress,
  additionalCopies,
  citationPdfUrl,
  doiIn,
  isPdf,
  lookUpPaper,
  openAccessPdf,
  paperFileName,
  registeredPdf,
} from "./paperLookup.ts";
import { setRegistryContactEmail } from "../sources/metadataHttp.ts";

describe("paper lookup", () => {
  it("finds a DOI in links and citations, without trailing punctuation", () => {
    expect(doiIn("https://example.org/?doi=10.1000%2Fpaper&ref=x")).toBe("10.1000/paper");
    expect(doiIn("(doi:10.1000/paper(1)).")).toBe("10.1000/paper(1)");
    expect(doiIn("https://doi.org/10.1000/paper(1)?ref=x#abstract")).toBe("10.1000/paper(1)");
    expect(doiIn("https://doi.org/10.1038/s41586-020-2649-2")).toBe("10.1038/s41586-020-2649-2");
    expect(doiIn("Nature 585 (2020), doi:10.1038/S41586-020-2649-2.")).toBe(
      "10.1038/s41586-020-2649-2",
    );
    expect(doiIn("https://www.sciencedirect.com/science/article/pii/S0092867420305687")).toBe(
      undefined,
    );
  });

  it("names the file after the first author, year and title, and accepts only real PDFs", () => {
    expect(
      paperFileName({
        doi: "10.1038/x",
        title: "Array programming with NumPy",
        year: 2020,
        firstAuthor: "Charles R. Harris",
        landingUrl: "https://doi.org/10.1038/x",
        openAccess: [],
      }),
    ).toBe("Harris-2020-Array-programming-with-NumPy.pdf");
    expect(isPdf(new TextEncoder().encode("%PDF-1.7\n"))).toBe(true);
    expect(isPdf(new TextEncoder().encode("<!doctype html>"))).toBe(false);
  });
});

it("reads the PDF address an article page declares", () => {
  const page = "https://journals.example.org/article/1";
  expect(
    citationPdfUrl(
      '<meta name="citation_pdf_url" content="https://journals.example.org/file?id=1&amp;type=printable">',
      page,
    ),
  ).toBe("https://journals.example.org/file?id=1&type=printable");
  expect(citationPdfUrl("<meta content='/1.pdf' name='citation_pdf_url'>", page)).toBe(
    "https://journals.example.org/1.pdf",
  );
  expect(
    citationPdfUrl('<meta name="citation_pdf_url" content="http://a.example/1.pdf">', page),
  ).toBeUndefined();
  expect(citationPdfUrl("<title>No PDF here</title>", page)).toBeUndefined();
});

describe("openAccessPdf", () => {
  const PDF = new TextEncoder().encode("%PDF-1.7 paper");
  const serving = (pages: Record<string, Response>, finalUrl?: string) =>
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        const page = pages[request.url]?.clone() ?? new Response(null, { status: 404 });
        if (finalUrl) Object.defineProperty(page, "url", { value: finalUrl });
        return Effect.succeed(HttpClientResponse.fromWeb(request, page as never));
      }),
    );

  it.effect("distinguishes a missing DOI from an ambiguous resolver failure", () =>
    Effect.gen(function* () {
      const doi = "10.1016/s0140-6736(24)00539-9";
      const query = (response: Response) =>
        articleAddress(doi).pipe(
          Effect.provide(
            serving({
              ["https://doi.org/api/handles/" + doi + "?type=URL"]: response,
            }),
          ),
        );
      const missing = { responseCode: 100, handle: doi.toUpperCase() };
      expect(yield* query(Response.json(missing, { status: 404 }))).toBeNull();
      expect(
        yield* query(Response.json({ ...missing, handle: "10.1000/other" }, { status: 404 })),
      ).toBeUndefined();
      expect(yield* query(Response.json(missing, { status: 503 }))).toBeUndefined();
      expect(yield* query(new Response("not found", { status: 404 }))).toBeUndefined();
    }),
  );

  it.effect("only opens the requested DOI's publisher PDF, including APA's own delivery host", () =>
    Effect.gen(function* () {
      const doi = "10.1037/example";
      const lookup = (id: string, url: string, version = "vor") =>
        registeredPdf(doi, "https://doi.apa.org/doi/" + doi).pipe(
          Effect.provide(
            serving({
              ["https://api.crossref.org/works/" + encodeURIComponent(doi)]: Response.json({
                message: {
                  DOI: id,
                  link: [{ URL: url, "content-type": "unspecified", "content-version": version }],
                },
              }),
            }),
          ),
        );
      const pdf = "https://psycnet.apa.org/journals/article.pdf";
      expect(yield* lookup(doi.toUpperCase(), pdf)).toBe(pdf);
      expect(yield* lookup("10.1037/other", pdf)).toBeUndefined();
      expect(yield* lookup(doi, "https://another.org/file.pdf")).toBeUndefined();
      expect(yield* lookup(doi, "https://me@psycnet.apa.org/file.pdf")).toBeUndefined();
      expect(yield* lookup(doi, pdf, "am")).toBeUndefined();
      expect(yield* lookup(doi, pdf + ".html")).toBeUndefined();
    }),
  );

  it.effect("finds a relative PDF address from the page a link landed on", () =>
    Effect.gen(function* () {
      const html = '<meta name="citation_pdf_url" content="/pdf/1.pdf">';
      const bytes = yield* openAccessPdf({
        pageUrl: "https://doi.org/10.1/x",
        version: "published" as const,
      }).pipe(
        Effect.provide(
          serving(
            {
              "https://doi.org/10.1/x": new Response(html),
              "https://publisher.example/pdf/1.pdf": new Response(PDF),
            },
            "https://publisher.example/articles/1",
          ),
        ),
      );
      expect(bytes && [...bytes]).toEqual([...PDF]);
    }),
  );
});

describe("lookUpPaper", () => {
  const doi = "10.1000/x";
  const work = { doi: `https://doi.org/${doi}`, title: "A paper", locations: [] };
  const unpaywall = {
    oa_locations: [
      { url_for_pdf: "https://repo.example/accepted.pdf", version: "acceptedVersion" },
      { url: "https://journal.example/x", version: "publishedVersion" },
    ],
  };
  /** Answers OpenAlex and Unpaywall, keeping each request's address and parameters. */
  const registries = (openAlex: Response) => {
    const asked: Array<{ url: string; params: Record<string, string> }> = [];
    const layer = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        asked.push({
          url: request.url,
          params: Object.fromEntries(
            [...request.urlParams].map(([key, value]) => [
              key,
              Redacted.isRedacted(value) ? `redacted:${Redacted.value(value)}` : value,
            ]),
          ),
        });
        const body = request.url.startsWith("https://api.openalex.org/")
          ? openAlex.clone()
          : new Response(JSON.stringify(unpaywall));
        return Effect.succeed(HttpClientResponse.fromWeb(request, body as never));
      }),
    );
    return { asked, layer };
  };

  it.effect(
    "uses print pages only for the requested DOI and ignores a different catalogue work",
    () =>
      Effect.gen(function* () {
        for (const id of [doi, "10.1000/other"]) {
          const { layer } = registries(
            new Response(
              JSON.stringify({ ...work, doi: id, biblio: { first_page: "20", last_page: "29" } }),
            ),
          );
          const paper = yield* lookUpPaper({ doi }).pipe(Effect.provide(layer));
          expect(paper?.doi).toBe(doi);
          expect(paper?.pageRange).toBe(id === doi ? "20-29" : undefined);
        }
      }),
  );

  it.effect("sends the user's OpenAlex key and asks Unpaywall only for a free copy it lacks", () =>
    Effect.gen(function* () {
      const { asked, layer } = registries(new Response(JSON.stringify(work)));
      const keys = {
        openAlex: Redacted.make("oa-key"),
        unpaywallEmail: Redacted.make("me@example.org"),
      };
      const paper = yield* lookUpPaper({ doi }, keys).pipe(Effect.provide(layer));
      const copies = yield* additionalCopies(paper!, keys).pipe(Effect.provide(layer));
      expect(asked[0]).toEqual({
        url: `https://api.openalex.org/works/doi:${doi}`,
        params: { api_key: "redacted:oa-key" },
      });
      expect(asked[1]).toEqual({
        url: `https://api.unpaywall.org/v2/${doi}`,
        params: { email: "redacted:me@example.org" },
      });
      expect(copies).toEqual([
        { pageUrl: "https://journal.example/x", version: "published" },
        { pdfUrl: "https://repo.example/accepted.pdf", version: "accepted" },
      ]);
    }),
  );

  it.effect(
    "sends the Library's contact email to OpenAlex and, without its own, to Unpaywall",
    () =>
      Effect.gen(function* () {
        setRegistryContactEmail("lab@example.org");
        const { asked, layer } = registries(new Response(null, { status: 503 }));
        const paper = yield* lookUpPaper({ doi }).pipe(Effect.provide(layer));
        yield* additionalCopies(paper!, {}).pipe(Effect.provide(layer));
        expect(asked.map(({ params }) => params)).toEqual([
          { mailto: "redacted:lab@example.org" },
          { email: "redacted:lab@example.org" },
        ]);
      }).pipe(Effect.ensuring(Effect.sync(() => setRegistryContactEmail(null)))),
  );

  it.effect("keeps a second repository when the journal link already failed", () =>
    Effect.gen(function* () {
      const { layer } = registries(
        new Response(
          JSON.stringify({
            ...work,
            locations: [
              {
                is_oa: true,
                landing_page_url: "https://journal.example/x",
                version: "publishedVersion",
              },
            ],
          }),
        ),
      );
      const paper = yield* lookUpPaper({ doi }).pipe(Effect.provide(layer));
      const copies = yield* additionalCopies(paper!, {
        unpaywallEmail: Redacted.make("me@example.org"),
      }).pipe(Effect.provide(layer));
      expect(copies).toEqual([
        { pdfUrl: "https://repo.example/accepted.pdf", version: "accepted" },
      ]);
    }),
  );

  it.effect("asks no one else without an Unpaywall email", () =>
    Effect.gen(function* () {
      const { asked, layer } = registries(new Response(null, { status: 503 }));
      const paper = yield* lookUpPaper({ doi }).pipe(Effect.provide(layer));
      expect(yield* additionalCopies(paper!, {}).pipe(Effect.provide(layer))).toEqual([]);
      expect(asked.map(({ url, params }) => [url, params])).toEqual([
        [`https://api.openalex.org/works/doi:${doi}`, {}],
      ]);
      expect(paper?.openAccess).toEqual([]);
    }),
  );
});
