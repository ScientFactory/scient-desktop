import { it, expect } from "vite-plus/test";
import { htmlMetadata, pageTags, providerMetadata, pubmedArticle } from "./linkMetadata.ts";
import { previewTarget } from "@t3tools/shared/scientLinkTarget";

const url = new URL("https://cook.com/a/page");
it("extracts structured details, decodes entities and resolves relative artwork", () => {
  const value = htmlMetadata(
    `<title>Fallback</title>
 <meta content="Lemon &amp; basil" property="og:title"><meta property="og:image" content="/art.jpg">
 <script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":"Recipe","name":"Pasta","totalTime":"PT20M","recipeYield":"4 servings"}]}</script>`,
    url,
  );
  expect(value).toMatchObject({
    kind: "Recipe",
    title: "Lemon & basil",
    details: ["20 min", "4 servings"],
    imageUrl: "https://cook.com/art.jpg",
  });
});
it("preserves scholarly metadata across malformed structured data", () => {
  expect(
    htmlMetadata(
      `<meta name="citation_title" content="Methods"><meta name="citation_journal_title" content="Journal"><meta name="citation_author" content="Page MJ"><meta name="citation_author" content="Smith"><meta name="citation_doi" content="10.1234/a"><script type="application/ld+json">{`,
      url,
    ),
  ).toMatchObject({ kind: "Article", doi: "10.1234/a", details: ["Page MJ et al.", "Journal"] });
  expect(htmlMetadata("<title>Just a moment…</title>", url)).toBeNull();
});
it("keeps private and action URLs local, strips fragments and routes identifiers", () => {
  for (const address of [
    "http://localhost",
    "https://foo.local/page",
    "https://name:pass@host.org",
    "https://host.org/invite/abcd",
    "https://host.org/?key=abc",
    "https://127.0.0.1/",
    "https://host.org/%",
  ])
    expect(previewTarget(address)).toBeNull();
  expect(previewTarget("https://cook.com/a/page?utm_source=xyz#secret")?.original).toBe(url.href);
  expect(previewTarget("https://youtu.be/jNQXAC9IVRw?t=4")?.kind).toBe("youtube");
  expect(previewTarget("https://doi.org/10.1136/bmj.n71")?.kind).toBe("doi");
  expect(previewTarget("https://pubmed.ncbi.nlm.nih.gov/123/")?.kind).toBe("pubmed");
});

it("keeps long article slugs and formats Crossref titles", () => {
  expect(
    previewTarget("https://example.net/severe_acute_respiratory_syndrome_coronavirus_2")?.kind,
  ).toBe("html");
  expect(
    providerMetadata(
      "doi",
      JSON.stringify({
        message: {
          title: ["H<sub>2</sub>O &amp; ice"],
          DOI: "10.1234/a",
          type: "proceedings-article",
        },
      }),
      "10.1234/a",
    ),
  ).toMatchObject({ title: "H2O & ice", kind: "Conference paper" });
});

it("separates journal articles from general posts and drops promotional paper artwork", () => {
  const text =
    '<title>Study</title><meta property="og:image" content="/promo.png"><meta name="description" content="Long abstract">';
  expect(
    htmlMetadata(text + '<meta name="citation_journal_title" content="Scientific Reports">', url),
  ).toMatchObject({ publication: { venue: "Scientific Reports" }, imageUrl: "", description: "" });
  const blog = htmlMetadata(text + '<meta property="og:type" content="article">', url);
  expect(blog?.kind).toBe("Article");
  expect(blog?.publication).toBeUndefined();
  expect(
    providerMetadata(
      "doi",
      JSON.stringify({ message: { DOI: "10.1234/post", title: ["Blog"], type: "dataset" } }),
      "10.1234/post",
    )?.publication,
  ).toBeUndefined();
});

it("looks up recognized PDF metadata without changing the original or fetching arbitrary PDFs", () => {
  for (const [pdf, lookup] of [
    ["https://arxiv.org/pdf/1706.03762v2.pdf", "https://arxiv.org/abs/1706.03762v2"],
    [
      "https://pmc.ncbi.nlm.nih.gov/articles/PMC10063605/pdf/example.pdf",
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pmc&retmode=json&id=10063605",
    ],
    [
      "https://www.nature.com/articles/s41586-021-03819-2.pdf",
      "https://api.crossref.org/works/10.1038/s41586-021-03819-2",
    ],
    [
      "https://www.science.org/doi/pdf/10.1126/science.1058040",
      "https://api.crossref.org/works/10.1126/science.1058040",
    ],
  ] as const) {
    const target = previewTarget(pdf);
    expect(target?.original).toBe(pdf);
    expect(target?.url.href).toBe(lookup);
  }
  expect(previewTarget("https://example.com/menu.pdf")).toBeNull();
  expect(previewTarget("https://arxiv.org/pdf/1706.03762?key=private")).toBeNull();
});

it("prefers paper figures over a shared banner and recognizes structured article images", () => {
  const html =
    '<title>Study</title><meta name="citation_journal_title" content="Journal"><meta property="og:image" content="/pmc-card-share.jpg">';
  expect(
    htmlMetadata(
      html +
        '<img src="/logo.png"><figure><a><img data-src="figure-1.jpg" src="placeholder.gif"></a></figure>',
      url,
    )?.imageUrl,
  ).toBe("https://cook.com/a/figure-1.jpg");
  expect(htmlMetadata(html, url)?.imageUrl).toBe("");
  expect(
    htmlMetadata(
      html +
        '<script type="application/ld+json">{"@type":"ScholarlyArticle","name":"Study","image":{"contentUrl":"/result.jpg"}}</script>',
      url,
    )?.imageUrl,
  ).toBe("https://cook.com/result.jpg");
  expect(htmlMetadata(html.replace("pmc-card-share", "study-Fig1"), url)?.imageUrl).toBe(
    "https://cook.com/study-Fig1.jpg",
  );
});

it("asks a registry about papers whose publishers refuse automated readers", () => {
  for (const [address, doi] of [
    ["https://www.nature.com/articles/s41586-021-03819-2", "10.1038/s41586-021-03819-2"],
    ["https://www.nature.com/articles/nature12373/figures/1", "10.1038/nature12373"],
    ["https://www.bmj.com/content/372/bmj.n71", "10.1136/bmj.n71"],
    ["https://www.bmj.com/content/372/bmj.n71.full.pdf", "10.1136/bmj.n71"],
    ["https://www.nejm.org/doi/full/10.1056/NEJMoa2034577", "10.1056/NEJMoa2034577"],
    ["https://www.science.org/doi/10.1126/science.1058040", "10.1126/science.1058040"],
    [
      "https://journals.plos.org/plosmedicine/article?id=10.1371/journal.pmed.0020124",
      "10.1371/journal.pmed.0020124",
    ],
    [
      "https://www.frontiersin.org/articles/10.3389/fpsyg.2020.00001/full",
      "10.3389/fpsyg.2020.00001",
    ],
    [
      "https://www.biorxiv.org/content/10.1101/2020.12.01.405340v2.full",
      "10.1101/2020.12.01.405340",
    ],
    [
      "https://academic.oup.com/brain/article/doi/10.1093/brain/awz123/5613451",
      "10.1093/brain/awz123",
    ],
    [
      "https://link.springer.com/content/pdf/10.1007/s00134-020-05991-x.pdf",
      "10.1007/s00134-020-05991-x",
    ],
  ] as const) {
    const target = previewTarget(address);
    expect([address, target?.kind, target?.id]).toEqual([address, "doi", doi]);
  }
  // The query is this article's only name, so the saved address keeps it.
  expect(
    previewTarget(
      "https://journals.plos.org/plosmedicine/article?id=10.1371/journal.pmed.0020124&token=x",
    )?.original,
  ).toBe("https://journals.plos.org/plosmedicine/article?id=10.1371/journal.pmed.0020124");
  // Whichever key names it, and whatever its characters, the kept address names the same article.
  for (const address of [
    "https://journals.example.org/article?doi=10.1234/a",
    "https://journals.example.org/article?doi=10.1234/b&utm_source=x",
    "https://journals.example.org/article?id=10.1234%2Fa%2Bb%26c",
    "https://journals.example.org/article?doi=10.48550/arXiv.2401.00001",
  ]) {
    const target = previewTarget(address)!;
    expect([address, previewTarget(target.original)]).toEqual([address, target]);
  }
  // Punctuation after a DOI belongs to the sentence, to the Library and so to the card.
  for (const address of [
    "https://journals.example.org/article?doi=10.1234/a%3B",
    "https://doi.org/10.1234/a.",
    "https://doi.org/10.1234/a).",
  ])
    expect([address, previewTarget(address)?.id]).toEqual([address, "10.1234/a"]);
  for (const doi of [
    "10.1234/abc(42)",
    "10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O",
  ])
    expect(previewTarget("https://doi.org/" + encodeURI(doi))?.id).toBe(doi);
  // In a query a last slash is the DOI's own.
  expect(previewTarget("https://journals.example.org/article?doi=10.1234%2Fabc%2F")?.id).toBe(
    "10.1234/abc/",
  );
  expect(previewTarget("https://journals.example.org/article?doi=10.1234/a")?.original).not.toBe(
    previewTarget("https://journals.example.org/article?doi=10.1234/b")?.original,
  );
  // A PDF address is never requested; the article page can still lend its figure.
  expect(previewTarget("https://www.science.org/doi/pdf/10.1126/science.1058040")?.page).toBe(
    undefined,
  );
  expect(previewTarget("https://www.cell.com/cell/fulltext/S0092-8674(20)30229-4")).toMatchObject({
    kind: "pii",
    id: "S0092867420302294",
  });
  expect(previewTarget("https://doi.org/10.48550/arXiv.1706.03762")?.url.href).toBe(
    "https://arxiv.org/abs/1706.03762",
  );
});

it("knows a paper by its address alone, so it can be saved when its details do not arrive", () => {
  for (const [address, kind, id] of [
    [
      "https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(20)30183-5/fulltext",
      "pii",
      "S0140673620301835",
    ],
    // Before Elsevier's identifiers began with S.
    [
      "https://www.sciencedirect.com/science/article/pii/0304405X7690026X",
      "pii",
      "0304405X7690026X",
    ],
    [
      "https://www.sciencedirect.com/science/article/pii/S0092867420302294?via%3Dihub",
      "pii",
      "S0092867420302294",
    ],
    [
      "https://www.sciencedirect.com/science/article/pii/B9780123747143000011",
      "pii",
      "B9780123747143000011",
    ],
    ["https://jamanetwork.com/journals/jama/fullarticle/2762130", "jama", "2762130"],
    ["https://academic.oup.com/nar/article/49/D1/D480/6006196", "oup", "nar/49/D1/D480"],
    ["https://www.jstor.org/stable/1879431", "doi", "10.2307/1879431"],
    [
      "https://papers.ssrn.com/sol3/papers.cfm?abstract_id=2477899&download=yes",
      "doi",
      "10.2139/ssrn.2477899",
    ],
    [
      "https://www.semanticscholar.org/paper/Attention/204e3073870fae3d05bcbc2f6a8e263d9b72e776",
      "semantic-scholar",
      "204e3073870fae3d05bcbc2f6a8e263d9b72e776",
    ],
    ["https://arxiv.org/abs/1706.03762", "html", ""],
    [
      "https://proceedings.neurips.cc/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html",
      "html",
      "",
    ],
    ["https://proceedings.mlr.press/v37/ioffe15.html", "html", ""],
    ["https://aclanthology.org/N19-1423/", "html", ""],
    ["https://aclanthology.org/2020.acl-main.463/", "html", ""],
    ["https://www.mdpi.com/2072-6643/12/4/1181", "html", ""],
    ["https://pubmed.ncbi.nlm.nih.gov/32015507/", "pubmed", "32015507"],
  ] as const)
    expect([address, previewTarget(address)]).toEqual([
      address,
      expect.objectContaining({ kind, id, paper: true }),
    ]);
  expect(
    previewTarget("https://papers.ssrn.com/sol3/papers.cfm?abstract_id=2477899&download=yes")
      ?.original,
  ).toBe("https://papers.ssrn.com/sol3/papers.cfm?abstract_id=2477899");
  // Pages of the same sites that are not papers, and sites that say nothing about themselves.
  for (const address of [
    "https://arxiv.org/list/cs.CL/recent",
    "https://aclanthology.org/venues/acl/",
    "https://proceedings.mlr.press/v37/",
    "https://www.jstor.org/journal/quarjecon",
    "https://jamanetwork.com/journals/jama",
    "https://www.thelancet.com/journals/lancet/home",
    "https://ieeexplore.ieee.org/document/7780459",
    "https://example.net/blog/a-post",
    // Software and data: a paper only if its registry says so.
    "https://doi.org/10.5281/zenodo.3509134",
  ])
    expect([address, previewTarget(address)?.paper]).toEqual([address, undefined]);
});

it("takes only the article an address names from a PubMed search", () => {
  const work = (uid: string, doi: string, pii: string, pages = "D480-D489") => ({
    uid,
    title: `Article ${uid}`,
    fulljournalname: "Journal",
    volume: "49",
    issue: "D1",
    pages,
    articleids: [
      { idtype: "doi", value: doi },
      { idtype: "pii", value: pii },
    ],
  });
  const answer = (...works: ReturnType<typeof work>[]) =>
    JSON.stringify({
      result: {
        uids: works.map((x) => x.uid),
        ...Object.fromEntries(works.map((x) => [x.uid, x])),
      },
    });
  const oup = previewTarget("https://academic.oup.com/nar/article/49/D1/D480/6006196")!;
  // The same volume and page in another Oxford journal, then the right one.
  expect(
    pubmedArticle(
      answer(work("1", "10.1093/brain/awz1", "x"), work("2", "10.1093/nar/gkaa1100", "y")),
      oup,
    )?.title,
  ).toBe("Article 2");
  expect(pubmedArticle(answer(work("1", "10.1093/nar/a", "x", "D48-D50")), oup)).toBeNull();
  // Two notices that start on one page: neither is taken, whichever comes first.
  const notices = [work("1", "10.1093/nar/gkaa1", "x"), work("2", "10.1093/nar/gkaa2", "y")];
  expect(pubmedArticle(answer(...notices), oup)).toBeNull();
  expect(pubmedArticle(answer(...notices.toReversed()), oup)).toBeNull();
  const jama = previewTarget("https://jamanetwork.com/journals/jama/fullarticle/2762130")!;
  // Other publishers number their articles too.
  expect(pubmedArticle(answer(work("1", "10.1186/s1", "2762130")), jama)).toBeNull();
  expect(pubmedArticle(answer(work("1", "10.1001/jama.2020.2648", "2762130")), jama)?.doi).toBe(
    "10.1001/jama.2020.2648",
  );
  const cell = previewTarget("https://www.cell.com/cell/fulltext/S0092-8674(20)30229-4")!;
  expect(
    pubmedArticle(answer(work("1", "10.1016/j.cell.2020.02.052", "S0092-8674(20)30229-4")), cell)
      ?.title,
  ).toBe("Article 1");
});

it("offers chapters and books for saving, and names a chapter's book instead of its series", () => {
  const record = (type: string, containers: string[]) =>
    providerMetadata(
      "doi",
      JSON.stringify({
        message: { DOI: "10.1007/x", type, title: ["U-Net"], "container-title": containers },
      }),
      "10.1007/x",
    );
  expect(
    record("book-chapter", ["Lecture Notes in Computer Science", "MICCAI 2015"]),
  ).toMatchObject({ kind: "Chapter", publication: { venue: "MICCAI 2015" } });
  expect(record("monograph", [])).toMatchObject({ kind: "Book", publication: { venue: "" } });
  expect(record("dataset", [])?.publication).toBeUndefined();
});

it("keeps the tags a page describes itself with, for saving it", () => {
  expect(
    pageTags(
      '<meta name="citation_author" content="Vaswani, Ashish"><meta name="citation_author" content="Shazeer"><meta property="og:title" content="Attention"><meta name="viewport" content="width=1">',
    ),
  ).toEqual([
    { name: "citation_author", content: "Vaswani, Ashish" },
    { name: "citation_author", content: "Shazeer" },
    { name: "og:title", content: "Attention" },
  ]);
});

it("reads known sites through their public interfaces, and handles without email addresses", () => {
  for (const [address, kind, id] of [
    ["https://m.youtube.com/watch?v=aircAruvnKk&feature=share", "youtube", "aircAruvnKk"],
    ["https://www.youtube.com/shorts/aircAruvnKk", "youtube", "aircAruvnKk"],
    ["https://news.ycombinator.com/item?id=1", "hackernews", "1"],
    ["https://www.npmjs.com/package/@tanstack/react-query", "npm", "@tanstack/react-query"],
    ["https://en.m.wikipedia.org/wiki/Token", "wikipedia", "Token"],
    ["https://medium.com/@karpathy/software-2-0-a64152b37c35", "html", ""],
    ["https://cdn.example.net/react@18.2.0/index.html", "html", ""],
  ] as const)
    expect(previewTarget(address)).toMatchObject({ kind, id });
  for (const address of [
    "https://example.net/people/someone@school.edu",
    "https://news.ycombinator.com/item?id=1x",
  ])
    expect(previewTarget(address)).toBeNull();
});

it("describes registry records, and rejects an answer about something else", () => {
  const json = JSON.stringify({
    message: {
      DOI: "10.1234/A",
      title: ["Methods"],
      author: [{ family: "Page" }],
      published: { "date-parts": [[2021]] },
    },
  });
  expect(providerMetadata("doi", json, "10.1234/a")).toMatchObject({
    title: "Methods",
    details: ["Page", "2021"],
  });
  expect(providerMetadata("doi", json, "10.1234/b")).toBeNull();
  expect(
    providerMetadata(
      "youtube",
      JSON.stringify({ title: "A film", author_name: "Creator" }),
      "video",
    ),
  ).toMatchObject({ kind: "Video", details: ["Creator"] });
  const pmc = JSON.stringify({
    result: {
      "10063605": {
        uid: "10063605",
        title: "Tubulins in <i>tardigrades</i>.",
        fulljournalname: "Scientific Reports",
        pubdate: "2023 Mar 30",
        authors: [{ name: "Novotna K" }, { name: "Baltzis A" }],
        articleids: [{ idtype: "doi", value: "10.1038/s41598-023-31992-z" }],
      },
    },
  });
  expect(providerMetadata("pmc", pmc, "10063605")).toMatchObject({
    title: "Tubulins in tardigrades",
    publication: { venue: "Scientific Reports" },
    details: ["Novotna et al.", "Scientific Reports", "2023"],
    doi: "10.1038/s41598-023-31992-z",
  });
  const pii = JSON.stringify({
    message: {
      items: [
        {
          DOI: "10.1016/j.cell.2020.02.052",
          type: "journal-article",
          title: ["ACE2"],
          "container-title": ["Cell"],
          "alternative-id": ["S0092867420302294"],
        },
      ],
    },
  });
  expect(providerMetadata("pii", pii, "S0092867420302294")).toMatchObject({
    publication: { venue: "Cell" },
    doi: "10.1016/j.cell.2020.02.052",
  });
  expect(providerMetadata("pii", pii, "S0000000000000000")).toBeNull();
  const preprint = JSON.stringify({
    message: {
      DOI: "10.1101/2020.12.01.405340",
      type: "posted-content",
      subtype: "preprint",
      title: ["A preprint"],
      institution: [{ name: "bioRxiv" }],
    },
  });
  expect(providerMetadata("doi", preprint, "10.1101/2020.12.01.405340")).toMatchObject({
    kind: "Preprint",
    publication: { venue: "bioRxiv" },
  });
  const software = JSON.stringify({
    data: {
      attributes: {
        doi: "10.5281/zenodo.3509134",
        titles: [{ title: "pandas" }],
        creators: [{ name: "The pandas development team" }],
        publisher: "Zenodo",
        publicationYear: 2026,
        types: { resourceTypeGeneral: "Software" },
      },
    },
  });
  const record = providerMetadata("datacite", software, "10.5281/zenodo.3509134");
  expect(record).toMatchObject({
    kind: "Software",
    details: ["The pandas development team", "Zenodo", "2026"],
  });
  // Library actions are for papers.
  expect(record?.publication).toBeUndefined();
  expect(
    providerMetadata("hackernews", JSON.stringify({ title: "Y Combinator", score: 57 }), "1"),
  ).toMatchObject({ details: ["57 points"] });
});

it("names authors one way, whatever the registry's style", () => {
  const crossref = (family: string) =>
    providerMetadata(
      "doi",
      JSON.stringify({
        message: { DOI: "10.1/a", title: ["T"], author: [{ family }, { family: "Crick" }] },
      }),
      "10.1/a",
    )?.details[0];
  expect(crossref("WATSON")).toBe("Watson et al.");
  expect(crossref("van der Berg")).toBe("van der Berg et al.");
  const pubmed = (name: string, authtype = "Author") =>
    providerMetadata(
      "pubmed",
      JSON.stringify({
        result: {
          1: {
            uid: "1",
            title: "T",
            fulljournalname: "Science (New York, N.Y.)",
            authors: [{ name, authtype }],
          },
        },
      }),
      "1",
    )?.details;
  expect(pubmed("Novotná Floriančičová K")).toEqual(["Novotná Floriančičová", "Science"]);
  expect(pubmed("NIHR Group UK", "CollectiveName")?.[0]).toBe("NIHR Group UK");
  expect(
    htmlMetadata(
      '<meta name="citation_title" content="T"><meta name="citation_author" content="Vaswani, Ashish"><meta name="citation_author" content="Shazeer, Noam">',
      new URL("https://arxiv.org/abs/1706.03762"),
    )?.details,
  ).toEqual(["Vaswani et al."]);
});

it("drops words that say nothing about the page", () => {
  const read = (html: string, address: string) => htmlMetadata(html, new URL(address));
  expect(read("<title>X</title>", "https://x.com/NASA")).toBeNull();
  expect(read("<title>Tildes</title>", "https://tildes.net/")?.title).toBe("Tildes");
  expect(
    read(
      '<title>Home \\ Anthropic</title><meta property="og:title" content="Home">',
      "https://www.anthropic.com/",
    )?.title,
  ).toBe("Home \\ Anthropic");
  expect(
    read(
      '<meta property="og:title" content="Explore live radio"><meta property="og:description" content="Explore live radio.">',
      "https://radio.garden/",
    )?.description,
  ).toBe("");
  expect(
    read(
      '<script type="application/ld+json">{"@type":"Recipe","name":"Cookies","totalTime":"PT30M","recipeYield":["48","48 cookies"]}</script>',
      "https://cook.com/a",
    )?.details,
  ).toEqual(["30 min", "48 cookies"]);
});
