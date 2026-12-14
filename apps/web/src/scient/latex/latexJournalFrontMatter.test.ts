import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { titleEntries, typedPiece, typeInTitleField } from "./latexTitleBlock.testkit";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument,
  type LatexFrontMatterEntry,
} from "./latexVisualDocument";

// Front matter is a view of what the document declares: one title block at the start of the
// declarations, each declaration once, in source order, as written, with nothing the class
// would add. Each line changes only its own declaration's bytes.

const document = (body: string, documentClass: string, preamble = "") =>
  `\\documentclass{${documentClass}}\n${preamble ? `${preamble}\n` : ""}\\begin{document}\n${body}\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\r?\n/gu, "\r\n");

function nodes(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(nodes)];
}

const blocks = (source: string) => projectLatexVisualDocument(source).content.content!;
const all = (source: string) => blocks(source).flatMap(nodes);
const title = (source: string) => all(source).find((node) => node.attrs?.kind === "title")!;
/** An entry with the text its pieces show, editable when it is one text field. */
const shown = (entry: LatexFrontMatterEntry) => ({
  ...entry,
  text: entry.pieces.map((piece) => piece.text).join(""),
  editable: entry.pieces.length === 1 && entry.pieces[0]!.editable,
});
/** The lines under the title: its entries but the titles. */
const entries = (source: string) =>
  titleEntries(title(source))
    .filter((entry) => entry.name !== "title")
    .map(shown);
/** What the `nth` title declaration shows. */
const titleText = (source: string, nth = 0) => {
  const titles = titleEntries(title(source)).filter((entry) => entry.name === "title");
  return titles[nth]?.pieces.map((piece) => piece.text).join("");
};

/** Applies `action` to the whole document and returns the accepted source, or null when refused. */
function edit(source: string, action: (doc: JSONContent) => void) {
  const projection = projectLatexVisualDocument(source);
  const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
  expect(applyLatexVisualDocumentChange(source, projection, structuredClone(doc))?.source).toBe(
    source,
  );
  action(doc);
  const change = applyLatexVisualDocumentChange(source, projection, doc);
  if (change) expect(applyDocumentSourcePatches(source, change.edit.patches)).toBe(change.source);
  return change?.source ?? null;
}

/** Types into a keyword line's or concept's only text field, as the view does. */
const typeInLine =
  (environment: string, text: (current: string) => string) => (doc: JSONContent) => {
    const line = nodes(doc).find((node) => node.attrs?.environment === environment)!;
    const pieces = line.attrs!.pieces as LatexFrontMatterEntry["pieces"];
    expect(pieces.filter((piece) => piece.editable)).toHaveLength(1);
    line.attrs!.pieces = pieces.map((piece) =>
      piece.editable ? typedPiece(piece, text(piece.text)) : piece,
    );
    line.attrs!.body = (line.attrs!.pieces as LatexFrontMatterEntry["pieces"])
      .map((piece) => piece.text)
      .join("");
  };

/**
 * Changes one text field of one line under the title: the line by its place, the field by its
 * place or the text it shows.
 */
const editEntry =
  (index: number, text: string, piece: number | string = 0) =>
  (doc: JSONContent) => {
    const block = nodes(doc).find((node) => node.attrs?.kind === "title")!;
    const line = titleEntries(block).filter((entry) => entry.name !== "title")[index];
    block.attrs!.frontMatter = titleEntries(block).map((entry) => {
      if (entry !== line) return entry;
      const place =
        typeof piece === "number"
          ? piece
          : entry.pieces.findIndex((item) => item.editable && item.text === piece);
      return {
        ...entry,
        pieces: entry.pieces.map((item, where) =>
          where === place ? typedPiece(item, text) : item,
        ),
      };
    });
  };

function bothEndings(body: string, run: (body: string) => void) {
  run(body);
  run(crlf(body));
}

const revtex = String.raw`\preprint{APS/123-QED}
\title{Magnon gap}
\thanks{Funded by the council.}%
\author{Ann Author}
\altaffiliation[Also at ]{Physics Department, XYZ University.}%
\author{Bo Author}
\email{bo@example.org}
\affiliation{%
 First institution\\
 Second line}
\collaboration{MUSO Collaboration}%\noaffiliation
\date{\today}
\begin{abstract}
We find a gap.
\end{abstract}
\maketitle
Body.`;

describe("REVTeX front matter", () => {
  it("draws every declaration once, in source order, above the abstract", () => {
    bothEndings(revtex, (body) => {
      const source = document(body, "revtex4-2");
      const kinds = blocks(source).map((node) =>
        node.type === "latexRichPreview"
          ? `${node.attrs?.kind}:${node.attrs?.environment ?? ""}`
          : node.type,
      );
      // The title block opens the declarations; the abstract follows it, before \maketitle.
      expect(kinds.slice(0, 2)).toEqual(["title:", "documentCommand:preprint"]);
      expect(kinds.indexOf("latexScientific")).toBeGreaterThan(0);
      expect(kinds.indexOf("latexScientific")).toBeLessThan(
        kinds.indexOf("documentCommand:maketitle"),
      );
      expect(all(source).some((node) => node.type === "latexRawBlock")).toBe(false);
      expect(
        entries(source).map(({ name, text, editable, mark }) => [name, text, editable, mark]),
      ).toEqual([
        ["thanks", "Funded by the council.", true, undefined],
        ["author", "Ann Author", true, undefined],
        // The optional argument is neither drawn nor edited.
        ["altaffiliation", "Physics Department, XYZ University.", true, undefined],
        ["author", "Bo Author", true, undefined],
        ["email", "bo@example.org", true, undefined],
        // A comment prints nothing: a locked piece, and the text after it a field.
        ["affiliation", "First institution\nSecond line", false, undefined],
        ["collaboration", "MUSO Collaboration", true, undefined],
        // \today is a command: shown as written.
        ["date", "\\today", false, undefined],
      ]);
      // A comment and a line break are locked pieces; the text around them are fields.
      expect(entries(source)[5]!.pieces).toEqual([
        { text: "", editable: true },
        { text: "", editable: false },
        { text: "First institution", editable: true },
        { text: "\n", editable: false },
        { text: "Second line", editable: true },
      ]);
    });
  });

  it("changes only the bytes of the line that was edited", () => {
    bothEndings(revtex, (body) => {
      const source = document(body, "revtex4-2");
      expect(edit(source, editEntry(3, "Bo B. Author"))).toBe(
        document(body.replace("{Bo Author}", "{Bo B. Author}"), "revtex4-2"),
      );
      expect(edit(source, editEntry(6, "MUSE Collaboration"))).toBe(
        document(body.replace("MUSO", "MUSE"), "revtex4-2"),
      );
      expect(edit(source, editEntry(2, "Physics Department, ABC University."))).toBe(
        document(body.replace("XYZ", "ABC"), "revtex4-2"),
      );
      expect(edit(source, editEntry(5, "Second line, Lab", "Second line"))).toBe(
        document(body.replace("Second line}", "Second line, Lab}"), "revtex4-2"),
      );
    });
  });

  it("refuses a locked line and a second line changed at once", () => {
    const source = document(revtex, "revtex4-2");
    expect(edit(source, editEntry(5, "Elsewhere", 1))).toBeNull();
    expect(
      edit(source, (doc) => {
        editEntry(1, "Ann B. Author")(doc);
        editEntry(3, "Bo B. Author")(doc);
      }),
    ).toBeNull();
  });

  it("keeps an edited title when a later paragraph changes", () => {
    const source = document(revtex, "revtex4-2");
    const projection = projectLatexVisualDocument(source);
    const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
    typeInTitleField(
      nodes(doc).find((node) => node.attrs?.kind === "title")!,
      "title",
      "Magnon gaps",
    );
    const first = applyLatexVisualDocumentChange(source, projection, doc)!;
    expect(first.source).toBe(
      document(revtex.replace("{Magnon gap}", "{Magnon gaps}"), "revtex4-2"),
    );
    // The editor keeps its own nodes, with the title block's older source.
    const next = structuredClone(doc);
    nodes(next).find((node) => node.text === "Body.")!.text = "Body text.";
    expect(applyLatexVisualDocumentChange(first.source, first.projection, next)?.source).toBe(
      document(
        revtex.replace("{Magnon gap}", "{Magnon gaps}").replace("Body.", "Body text."),
        "revtex4-2",
      ),
    );
  });
});

describe("Elsevier front matter", () => {
  const body = String.raw`\begin{frontmatter}
\title{Heartbeat classification}
\author[a]{Fatima El Idrissi\corref{c1}}
\ead{fz@example.ma}
\author[a,b]{Jonas Becker}
\cortext[c1]{Corresponding author}
\address[a]{Mohammed V University, Rabat}
\affiliation[b]{organization={University of Freiburg},city={Freiburg},country={Germany}}
\begin{abstract}
Classifiers are overconfident.
\end{abstract}
\end{frontmatter}
Body.`;

  it("draws the frontmatter environment's declarations as written, with no marks", () => {
    const source = document(body, "elsarticle");
    expect(titleText(source)).toBe("Heartbeat classification");
    expect(all(source).some((node) => node.type === "latexRawBlock")).toBe(false);
    expect(
      entries(source).map(({ name, text, mark, editable }) => [name, text, mark, editable]),
    ).toEqual([
      // A note reference is a locked piece of source beside the name.
      ["author", "Fatima El Idrissi\\corref{c1}", undefined, false],
      ["ead", "fz@example.ma", undefined, true],
      ["author", "Jonas Becker", undefined, true],
      ["cortext", "Corresponding author", undefined, true],
      ["address", "Mohammed V University, Rabat", undefined, true],
      [
        "affiliation",
        "organization={University of Freiburg},city={Freiburg},country={Germany}",
        undefined,
        false,
      ],
    ]);
    // Each value is a field; the keys and braces stay as written.
    expect(entries(source)[5]!.pieces.filter((piece) => piece.editable)).toEqual([
      { text: "University of Freiburg", editable: true },
      { text: "Freiburg", editable: true },
      { text: "Germany", editable: true },
    ]);
  });

  it("edits a labelled author or address and leaves its label as written", () => {
    const labelled =
      "\\begin{frontmatter}\n\\title{T}\n\\author[2]{Ann}\n\\author[1]{Bo}\n\\address[2]{East}\n\\address[1]{West}\n\\end{frontmatter}";
    bothEndings(labelled, (body) => {
      const source = document(body, "elsarticle");
      expect(entries(source).map(({ text, mark }) => [text, mark])).toEqual([
        ["Ann", undefined],
        ["Bo", undefined],
        ["East", undefined],
        ["West", undefined],
      ]);
      expect(edit(source, editEntry(0, "Ann Lee"))).toBe(
        document(body.replace("{Ann}", "{Ann Lee}"), "elsarticle"),
      );
      expect(edit(source, editEntry(3, "North West"))).toBe(
        document(body.replace("{West}", "{North West}"), "elsarticle"),
      );
    });
  });

  it("saves typing in a lone author inside the frontmatter environment", () => {
    for (const after of ["", "\n\\ead{a@example.org}"])
      bothEndings(
        `\\begin{frontmatter}\n\\title{T}\n\\author{Ann}${after}\n\\end{frontmatter}\nBody.`,
        (body) => {
          const source = document(body, "elsarticle");
          const typed = edit(source, (doc) =>
            typeInTitleField(
              nodes(doc).find((node) => node.attrs?.kind === "title")!,
              "author",
              "AnnX",
            ),
          );
          expect(typed).toBe(source.replace("{Ann}", "{AnnX}"));
        },
      );
  });

  it("checks a second edit against the bytes the first one saved", () => {
    bothEndings(
      "\\begin{frontmatter}\n\\title{T}\n\\author{Ann}\n\\end{frontmatter}\nBody.",
      (body) => {
        const source = document(body, "elsarticle");
        const author = (doc: JSONContent, text: string) => {
          typeInTitleField(
            nodes(doc).find((node) => node.attrs?.kind === "title")!,
            "author",
            text,
          );
        };
        const projection = projectLatexVisualDocument(source);
        const doc = structuredClone(projection.content);
        author(doc, "AnnX");
        const first = applyLatexVisualDocumentChange(source, projection, doc)!;
        expect(first.source).toBe(source.replace("{Ann}", "{AnnX}"));
        // The editor shows the saved projection, then the next edit is made.
        const next = structuredClone(first.projection.content);
        author(next, "AnnXX");
        expect(applyLatexVisualDocumentChange(first.source, first.projection, next)?.source).toBe(
          source.replace("{Ann}", "{AnnXX}"),
        );
      },
    );
  });

  it("edits a line inside the frontmatter environment narrowly", () => {
    bothEndings(body, (body) => {
      const source = document(body, "elsarticle");
      // The mark stays as written; only the name's or the address's own text changes.
      expect(edit(source, editEntry(2, "Jonas M. Becker"))).toBe(
        document(body.replace("{Jonas Becker}", "{Jonas M. Becker}"), "elsarticle"),
      );
      expect(edit(source, editEntry(4, "Mohammed V University, Rabat, Morocco"))).toBe(
        document(body.replace("Rabat}", "Rabat, Morocco}"), "elsarticle"),
      );
      // The name beside a note reference is a field; the reference stays as written.
      expect(edit(source, editEntry(0, "Fatima Idrissi"))).toBe(
        document(body.replace("{Fatima El Idrissi", "{Fatima Idrissi"), "elsarticle"),
      );
      expect(edit(source, editEntry(5, "Freiburg im Breisgau", "Freiburg"))).toBe(
        document(body.replace("city={Freiburg}", "city={Freiburg im Breisgau}"), "elsarticle"),
      );
      expect(
        edit(source, (doc) => {
          typeInTitleField(
            nodes(doc).find((node) => node.attrs?.kind === "title")!,
            "title",
            (text) => `${text} now`,
          );
        }),
      ).toBe(document(body.replace("classification}", "classification now}"), "elsarticle"));
    });
  });
});

describe("acmart and LNCS front matter", () => {
  const acmart = String.raw`\title{What Developers Search For}
\subtitle{A Log Study}
\author{Naledi Dlamini}
\orcid{0000-0002-1825-0097}
\affiliation{\institution{University of Cape Town}\city{Cape Town}\country{South Africa}}
\email{nd@example.ac.za}
\begin{abstract}
We study sessions.
\end{abstract}
\begin{CCSXML}
<ccs2012><concept><concept_id>1</concept_id></concept></ccs2012>
\end{CCSXML}
\ccsdesc[500]{Software and its engineering~Software evolution}
\ccsdesc[300]{Software and its engineering~Maintenance}
\keywords{continuous integration, debugging}
\maketitle
Body.`;

  it("reads title, authors, abstract, CCS concepts and keywords, each as written", () => {
    const source = document(acmart, "acmart");
    const [first] = blocks(source);
    expect(first?.attrs?.kind).toBe("title");
    expect(entries(source).map(({ name, text, editable }) => [name, text, editable])).toEqual([
      ["subtitle", "A Log Study", true],
      ["author", "Naledi Dlamini", true],
      ["orcid", "0000-0002-1825-0097", true],
      [
        "affiliation",
        "\\institution{University of Cape Town}\\city{Cape Town}\\country{South Africa}",
        false,
      ],
      ["email", "nd@example.ac.za", true],
    ]);
    const order = blocks(source).map((node) =>
      node.type === "latexScientific" ? "abstract" : String(node.attrs?.environment ?? ""),
    );
    expect(order.indexOf("abstract")).toBeLessThan(order.indexOf("ccsdesc"));
    const commands = blocks(source).filter((node) => node.attrs?.kind === "documentCommand");
    // No bullet or arrow the class would print: each concept's own text.
    expect(
      commands
        .filter((node) => node.attrs?.body)
        .map((node) => [node.attrs?.environment, node.attrs?.body.replace(/\u00a0/gu, " ")]),
    ).toEqual([
      ["ccsdesc", "Software and its engineering Software evolution"],
      ["ccsdesc", "Software and its engineering Maintenance"],
      ["keywords", "continuous integration, debugging"],
    ]);
    expect(all(source).some((node) => node.type === "latexRawBlock")).toBe(false);
  });

  it("edits the subtitle, the keywords and a CCS concept narrowly", () => {
    bothEndings(acmart, (body) => {
      const source = document(body, "acmart");
      expect(edit(source, editEntry(0, "A Large Log Study"))).toBe(
        document(body.replace("{A Log Study}", "{A Large Log Study}"), "acmart"),
      );
      // An address part is a field between the commands that name it.
      expect(edit(source, editEntry(3, "Rondebosch", "Cape Town"))).toBe(
        document(body.replace("\\city{Cape Town}", "\\city{Rondebosch}"), "acmart"),
      );
      expect(
        edit(
          source,
          typeInLine("keywords", (text) => `${text}, logs`),
        ),
      ).toBe(document(body.replace("debugging}", "debugging, logs}"), "acmart"));
      // The concept's weight and its separator survive byte for byte.
      expect(
        edit(
          source,
          typeInLine("ccsdesc", (text) => `${text} control`),
        ),
      ).toBe(document(body.replace("evolution}", "evolution control}"), "acmart"));
    });
  });

  it("draws LNCS names, institutes and keywords as fields between their commands", () => {
    const body = String.raw`\title{Lazy Grounding}
\titlerunning{Lazy}
\author{Chiara Russo\inst{1}\orcidID{0000-0001-5109-3700} \and Mateo Garcia\inst{2}}
\authorrunning{C. Russo and M. Garcia}
\institute{Free University of Bozen-Bolzano\\ \email{cr@example.it} \and Valencia}
\maketitle
\begin{abstract}
Grounding dominates.
\keywords{planning \and grounding}
\end{abstract}`;
    const source = document(body, "llncs");
    expect(all(source).some((node) => node.type === "latexRawBlock")).toBe(false);
    expect(
      blocks(source)
        .filter((node) => node.attrs?.kind === "documentCommand")
        .map((node) => node.attrs?.environment),
    ).toEqual(["titlerunning", "author", "authorrunning", "institute", "maketitle"]);
    // Every gap between two locked pieces is a field, an empty one too.
    const field = (text: string) => ({ text, editable: true });
    const locked = (text: string) => ({ text, editable: false });
    expect(entries(source).map(({ pieces }) => pieces)).toEqual([
      [
        field("Chiara Russo"),
        locked("¹"),
        field(""),
        locked("\\orcidID{0000-0001-5109-3700}"),
        field(""),
        locked("\n"),
        field("Mateo Garcia"),
        locked("²"),
        field(""),
      ],
      [
        field("Free University of Bozen-Bolzano"),
        // A line break takes the spaces that start the next line.
        locked("\n"),
        field(""),
        locked("\\email{cr@example.it}"),
        field(""),
        locked("\n"),
        field("Valencia"),
      ],
    ]);
    // A keyword separator is not an author break: shown as written.
    const keywords = all(source).find((node) => node.attrs?.environment === "keywords")!;
    expect(keywords.attrs?.body).toBe("planning \\and grounding");
    expect(keywords.attrs?.pieces).toEqual([
      field("planning "),
      locked("\\and "),
      field("grounding"),
    ]);
    bothEndings(body, (body) => {
      const source = document(body, "llncs");
      expect(edit(source, editEntry(0, "Mateo García", "Mateo Garcia"))).toBe(
        document(body.replace("Mateo Garcia", "Mateo García"), "llncs"),
      );
      expect(
        edit(source, (doc) => {
          const line = nodes(doc).find((node) => node.attrs?.environment === "keywords")!;
          line.attrs!.pieces = [field("planning "), locked("\\and "), field("lazy grounding")];
          line.attrs!.body = "planning \\and lazy grounding";
        }),
      ).toBe(document(body.replace("\\and grounding", "\\and lazy grounding"), "llncs"));
    });
  });
});

describe("author text", () => {
  it("shows lengths, pictures and note marks as written beside the names", () => {
    const pieces = (author: string, preamble = "") =>
      entries(document("\\maketitle", "article", `${preamble}\\title{T}\n\\author{${author}}`))[0]!
        .pieces;
    const field = (text: string) => ({ text, editable: true });
    const locked = (text: string) => ({ text, editable: false });
    expect(pieces("Ann\\hspace{1em} Bo")).toEqual([
      field("Ann"),
      locked("\\hspace{1em}"),
      field(" Bo"),
    ]);
    // A logo prints its name; the text after it is still a field.
    expect(pieces("The Tufte-\\LaTeX\\ Developers")).toEqual([
      field("The Tufte-"),
      locked("LaTeX"),
      field(" Developers"),
    ]);
    // Two notes are two different pieces, each with its text; an author break removes the
    // space before it.
    expect(pieces("Ann\\thanks{Funded} \\and Bo\\thanks{Other}")).toEqual([
      field("Ann"),
      locked("\\thanks{Funded}"),
      field(""),
      locked("\n"),
      field("Bo"),
      locked("\\thanks{Other}"),
      field(""),
    ]);
    expect(pieces("A\\footnotemark[3] and B\\footnotemark")).toEqual([
      field("A"),
      locked("\\footnotemark[3]"),
      field(" and B"),
      locked("\\footnotemark"),
      field(""),
    ]);
    const authblk = "\\usepackage{authblk}\n";
    expect(
      entries(
        document(
          "\\maketitle",
          "article",
          `${authblk}\\title{T}\n\\author[1]{A}\n\\affil[1]{Lab, \\href{mailto:a@lab.org}{a@lab.org}}`,
        ),
      )[1]!.pieces,
    ).toEqual([field("Lab, "), locked("\\href{mailto:a@lab.org}{a@lab.org}"), field("")]);
  });

  it("edits a name beside a command and leaves the command byte for byte", () => {
    bothEndings(
      "\\title{T}\n\\author{Ann\\thanks{Funded} \\and Bo\\thanks{Other}}\n\\maketitle",
      (body) => {
        const source = document(body, "article");
        expect(edit(source, editEntry(0, "Bo Chen", "Bo"))).toBe(
          document(body.replace("Bo\\thanks", "Bo Chen\\thanks"), "article"),
        );
        // A locked piece refuses typing.
        expect(edit(source, editEntry(0, "\\thanks{More}", 1))).toBeNull();
      },
    );
  });

  it("edits the given and family names inside Springer Nature's name commands", () => {
    const body =
      "\\title{T}\n\\author*[1]{\\fnm{Ann} \\sur{Lee}}\\email{a@b.org}\n\\affil[1]{Lab}\n\\maketitle";
    const source = document(body, "sn-jnl");
    expect(entries(source)[0]!.pieces).toEqual([
      { text: "", editable: true },
      { text: "\\fnm{", editable: false },
      { text: "Ann", editable: true },
      { text: "}", editable: false },
      { text: " ", editable: true },
      { text: "\\sur{", editable: false },
      { text: "Lee", editable: true },
      { text: "}", editable: false },
      { text: "", editable: true },
    ]);
    expect(edit(source, editEntry(0, "Lees", "Lee"))).toBe(
      document(body.replace("{Lee}", "{Lees}"), "sn-jnl"),
    );
  });

  // Round 7, decision 2: a bare command's name ends where TeX ends it; a letter typed right
  // after it gets an empty group, as the command's.
  it("edits the words after a bare command, whose name ends where TeX ends it", () => {
    bothEndings("\\title{\\revtex~4.2 Guide}\n\\author{A}\n\\maketitle", (body) => {
      const source = document(body, "revtex4-2");
      const pieces = (text: string) => [
        { text: "", editable: true },
        { text: "\\revtex", editable: false },
        { text, editable: true },
      ];
      expect(titleEntries(title(source))[0]!.pieces).toEqual(pieces("\u00a04.2 Guide"));
      const typed = (text: (current: string) => string) =>
        edit(source, (doc) =>
          typeInTitleField(
            nodes(doc).find((item) => item.attrs?.kind === "title")!,
            "title",
            text,
            { piece: 2 },
          ),
        );
      expect(typed((text) => text.replace("Guide", "Authors Guide"))).toBe(
        document(body.replace("4.2 Guide", "4.2 Authors Guide"), "revtex4-2"),
      );
      expect(typed((text) => `X${text}`)).toBe(
        document(body.replace("\\revtex~", "\\revtex{}X~"), "revtex4-2"),
      );
    });
  });

  it("draws an empty address part as an empty field and fills it", () => {
    const body =
      "\\begin{frontmatter}\n\\title{T}\n\\author{A}\n\\affiliation{organization={},%Department\n            city={}}\n\\end{frontmatter}";
    const source = document(body, "elsarticle");
    expect(entries(source)[1]!.pieces).toEqual([
      { text: "organization={", editable: false },
      { text: "", editable: true },
      // The comment prints nothing.
      { text: "},city={", editable: false },
      { text: "", editable: true },
      { text: "}", editable: false },
    ]);
    expect(edit(source, editEntry(1, "Paris", 3))).toBe(
      document(body.replace("city={}", "city={Paris}"), "elsarticle"),
    );
  });

  it("edits amsart's long title and keeps its short title", () => {
    const preamble =
      "\\title[Coercive functionals]{A note on coercive functionals}\n\\author{E. P.}";
    const source = document("\\maketitle\nBody.", "amsart", preamble);
    expect(titleText(source)).toBe("A note on coercive functionals");
    expect(
      edit(source, (doc) => {
        typeInTitleField(
          nodes(doc).find((node) => node.attrs?.kind === "title")!,
          "title",
          (text) => `${text} again`,
        );
      }),
    ).toBe(
      document(
        "\\maketitle\nBody.",
        "amsart",
        preamble.replace("functionals}", "functionals again}"),
      ),
    );
  });
});

describe("abstract and keyword forms", () => {
  const keywordsOf = (source: string) =>
    all(source).find((node) => node.attrs?.environment === "keywords")!;

  it("draws the command form of an abstract and edits only its text", () => {
    const body =
      "\\title{T}\n\\abstract{Objects are occluded, front--back. % note\n We test $x$.}\n\n\\keywords{vision, occlusion}\n\n\\maketitle\nBody.";
    bothEndings(body, (body) => {
      const source = document(body, "sn-jnl");
      const abstract = all(source).find((node) => node.attrs?.environment === "abstract")!;
      expect(abstract.type).toBe("latexScientific");
      expect(all(source).some((node) => node.type === "latexRawBlock")).toBe(false);
      expect(
        edit(source, (doc) => {
          const run = nodes(doc).find((node) => node.text?.startsWith("Objects"))!;
          run.text = run.text!.replace("Objects", "Most objects");
        }),
      ).toBe(document(body.replace("{Objects", "{Most objects"), "sn-jnl"));
    });
  });

  it("clears a keyword environment and fills it again, also after a comment", () => {
    /** Types `text` into the keyword line's `piece`th piece. */
    const typeAt = (piece: number, text: string) => (doc: JSONContent) => {
      const line = nodes(doc).find((node) => node.attrs?.environment === "keywords")!;
      const pieces = (line.attrs!.pieces as LatexFrontMatterEntry["pieces"]).map((item, index) =>
        index === piece ? typedPiece(item, text) : item,
      );
      line.attrs!.pieces = pieces;
      line.attrs!.body = pieces.map((item) => item.text).join("");
    };
    bothEndings("\\begin{keyword}\n%% a\n\n%% b\n\\end{keyword}", (body) => {
      const source = document(body, "elsarticle");
      const eol = body.includes("\r\n") ? "\r\n" : "\n";
      for (const text of ["Study", "", " Study"]) {
        const replacement = text === " Study" ? eol + "Study" : text;
        expect(edit(source, typeAt(2, text))).toBe(
          source.replace(eol + "%% b", replacement + "%% b"),
        );
      }
    });
    bothEndings("\\begin{keyword}\nECG \\sep test \\sep Study\n\\end{keyword}", (body) => {
      const source = document(body, "elsarticle");
      for (const [index, text] of [
        [0, "ECG"],
        [2, "test"],
      ] as const) {
        const clear = edit(source, typeAt(index, ""))!;
        expect(clear).toBe(source.replace(text, ""));
        expect(edit(clear, typeAt(index, text))).toBe(source);
      }
    });
    bothEndings("\\begin{IEEEkeywords}\nfault detection\n\\end{IEEEkeywords}\nBody.", (body) => {
      const source = document(body, "IEEEtran");
      const cleared = edit(source, typeAt(0, ""))!;
      expect(cleared).toBe(source.replace("fault detection", ""));
      expect(edit(cleared, typeAt(0, "fault detection"))).toBe(source);
    });
    bothEndings(
      "\\begin{frontmatter}\n\\title{T}\n\\begin{keyword}\n%% keywords here\n\n\\end{keyword}\n\\end{frontmatter}\nBody.",
      (body) => {
        const source = document(body, "elsarticle");
        const eol = body.includes("\r\n") ? "\r\n" : "\n";
        expect(edit(source, typeAt(2, "karst"))).toBe(
          source.replace(`here${eol}`, `here${eol}karst`),
        );
      },
    );
  });

  it("draws Elsevier and IEEE keyword environments as a keyword line", () => {
    const elsevier = document(
      "\\begin{keyword}\nECG \\sep calibration \\MSC[2020] 92C55 \\sep 68T07\n\\end{keyword}",
      "elsarticle",
    );
    // \\sep prints a comma; a classification command is a locked piece of source.
    expect(keywordsOf(elsevier).attrs?.body).toBe("ECG, calibration \\MSC[2020] 92C55, 68T07");
    expect(
      (keywordsOf(elsevier).attrs!.pieces as { text: string; editable: boolean }[]).filter(
        (piece) => piece.editable,
      ),
    ).toEqual(["ECG", "calibration ", " 92C55", "68T07"].map((text) => ({ text, editable: true })));
    const body =
      "\\begin{IEEEkeywords}\n  energy harvesting, duty cycling\n\\end{IEEEkeywords}\nBody.";
    bothEndings(body, (body) => {
      const source = document(body, "IEEEtran");
      expect(keywordsOf(source).attrs?.body).toBe("energy harvesting, duty cycling");
      expect(
        edit(
          source,
          typeInLine("keywords", (text) => `${text}, sensors`),
        ),
      ).toBe(
        document(
          body
            .replace("cycling\n", "cycling, sensors\n")
            .replace("cycling\r\n", "cycling, sensors\r\n"),
          "IEEEtran",
        ),
      );
    });
  });

  it("draws no date unless one is declared, and \\today as written", () => {
    // With no date declared there is no date entry, only the field that adds one.
    const undated = title(document("\\title{T}\n\\maketitle", "acmart"));
    expect(titleEntries(undated).map((entry) => entry.name)).toEqual(["title"]);
    expect(undated.attrs?.date).toBe("");
    expect(entries(document("\\title{T}\n\\date{May 2026}\n\\maketitle", "acmart"))).toEqual([
      expect.objectContaining({ name: "date", text: "May 2026" }),
    ]);
    expect(title(document("\\maketitle", "article", "\\title{T}")).attrs?.date).toBe("");
    const today = document("\\maketitle", "article", "\\title{T}\n\\author{A}\n\\date{\\today}");
    expect(entries(today).map(({ name, pieces }) => [name, pieces])).toEqual([
      ["author", [{ text: "A", editable: true }]],
      [
        "date",
        [
          { text: "", editable: true },
          { text: "\\today", editable: false },
          { text: "", editable: true },
        ],
      ],
    ]);
  });
});

describe("block-ending commands", () => {
  it("keeps a command's option and star with the command, never as prose", () => {
    const text = (source: string) =>
      blocks(source)
        .filter((node) => node.type === "paragraph")
        .map((node) => (node.content ?? []).map((child) => child.text ?? "").join(""));
    const koma = document("\\title{T}\n\\maketitle[3]\nBody.", "scrartcl");
    expect(text(koma)).toEqual(["Body."]);
    expect(titleText(koma)).toBe("T");
    expect(
      edit(koma, (doc) => {
        const run = nodes(doc).find((node) => node.text === "Body.")!;
        run.text = "Body text.";
      }),
    ).toBe(document("\\title{T}\n\\maketitle[3]\nBody text.", "scrartcl"));
    const memoir = document("\\tableofcontents*\nBody.", "memoir");
    expect(text(memoir)).toEqual(["Body."]);
    expect(blocks(memoir)[0]?.attrs).toMatchObject({ kind: "toc", environment: "tableofcontents" });
  });

  it("reads what TeX attaches to \\maketitle past a line end or comment, locked where unknown", () => {
    const shown = (source: string) =>
      projectLatexVisualDocument(source).blocks.map((block) => [
        block.node.type === "paragraph" ? "prose" : block.editable ? "title" : "source",
        block.source,
      ]);
    for (const option of ["\\maketitle% page\n[3]", "\\maketitle\n[3]", "\\maketitle [3]"])
      for (const source of [document(`\\title{T}\n${option}\nBody.`, "scrartcl")])
        for (const written of [source, crlf(source)])
          expect(shown(written).slice(-2), option).toEqual([
            ["title", written === source ? option : crlf(option)],
            ["prose", "Body."],
          ]);
    // The class reads no star, and article no option: the command and its suffix are source.
    for (const [suffixed, documentClass] of [
      ["\\maketitle*", "scrartcl"],
      ["\\maketitle\n*", "article"],
      ["\\maketitle[3]", "article"],
    ] as const)
      expect(shown(document(`\\title{T}\n${suffixed}\nBody.`, documentClass)).slice(-2)).toEqual([
        ["source", suffixed],
        ["prose", "Body."],
      ]);
    expect(shown(document("\\tableofcontents%\n*\nBody.", "memoir"))).toEqual([
      ["source", "\\tableofcontents%\n*"],
      ["prose", "Body."],
    ]);
  });

  // An edit in the paragraph after a block-ending command never joins the command or hands it
  // a star or option: the command keeps its bytes and the paragraph shows what was typed.
  it("keeps every block-ending command whole under edits in the paragraph after it", () => {
    const forms = [
      ...[
        "\\maketitle",
        "\\maketitle*",
        "\\maketitle[3]",
        "\\maketitle% page\n[3]",
        "\\maketitle\n[3]",
        "\\maketitle{}",
      ].map((command) => [command, "scrartcl"] as const),
      ...["\\maketitle", "\\maketitle*", "\\maketitle[3]"].map(
        (command) => [command, "article"] as const,
      ),
      ...["\\tableofcontents", "\\tableofcontents*", "\\listoffigures*"].map(
        (command) => [command, "memoir"] as const,
      ),
      ...["\\newpage", "\\clearpage{}", "\\par", "\\vfill", "\\smallskip"].map(
        (command) => [command, "article"] as const,
      ),
    ];
    const typed: readonly ((text: string) => string)[] = [
      (text) => text.slice(1),
      (text) => text.slice(2),
      (text) => text.slice(text.indexOf(" ") + 1),
      () => "X",
      (text) => `X${text}`,
      (text) => `*${text}`,
      (text) => `[4]${text}`,
    ];
    const joined =
      /\\(?:maketitle|tableofcontents|listoffigures|newpage|clearpage|par|vfill|smallskip)[A-Za-z@]/u;
    for (const [command, documentClass] of forms)
      for (const separator of ["\n", " ", "\t", "\n\n", "%\n"])
        for (const paragraph of ["Body text.", "* Body.", "[2] Body."])
          for (const source of [
            document(`${command}${separator}${paragraph}`, documentClass, "\\title{T}"),
            crlf(document(`${command}${separator}${paragraph}`, documentClass, "\\title{T}")),
          ]) {
            const owned = projectLatexVisualDocument(source).blocks.find((block) =>
              block.source.startsWith(command.slice(0, 6)),
            )!.source;
            for (const type of typed) {
              let written = "";
              const result = edit(source, (doc) => {
                const run = nodes(doc).find((node) => node.type === "text" && node.text)!;
                // The first prose run follows the command.
                run.text = written = type(run.text!);
              });
              const again = projectLatexVisualDocument(result!);
              const label = `${documentClass} ${JSON.stringify(command + separator + paragraph)} → ${JSON.stringify(written)}`;
              expect(result, label).not.toMatch(joined);
              expect(
                again.blocks.some((block) => block.source === owned),
                label,
              ).toBe(true);
              expect(
                again.content
                  .content!.filter((node) => node.type === "paragraph")
                  .map((node) =>
                    nodes(node)
                      .map((child) => child.text ?? "")
                      .join(""),
                  ),
                label,
              ).toContain(written.trim());
            }
          }
  });
});

describe("the document's own commands", () => {
  // A title-block name the document defines itself is its own command, not the class's.
  it("never reads a name the document defines as a class line", () => {
    for (const [name, preamble] of [
      ["keywords", String.raw`\renewcommand{\keywords}[1]{\textbf{#1}}`],
      ["keywords", String.raw`\def\keywords#1{\textbf{#1}}`],
      ["email", String.raw`\providecommand\email[1]{#1}`],
    ] as const) {
      const source = document(
        `\\title{T}\n\\maketitle\n\nA \\${name}{a} b.\n\n\\${name}{d}`,
        "amsart",
        preamble,
      );
      const lines = blocks(source).map(
        (block) => block.attrs?.environment ?? block.attrs?.kind ?? block.type,
      );
      // Not cut at the name, and never drawn as the class's line; the preamble rules decide.
      expect(lines.slice(0, 2), preamble).toEqual(["title", "maketitle"]);
      expect(lines, preamble).toHaveLength(4);
      expect(lines, preamble).not.toContain(name);
      const projection = projectLatexVisualDocument(source);
      expect(
        applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
      ).toEqual([]);
    }
    // The class's own line is still read where the document does not define it.
    const source = document("\\title{T}\n\\maketitle\n\n\\keywords{d}", "amsart");
    expect(blocks(source).map((block) => block.attrs?.environment)).toContain("keywords");
  });

  it("keeps a preamble line of a name the document defines out of the title block", () => {
    const source = document(
      "\\maketitle",
      "acmart",
      "\\title{T}\n\\newcommand{\\email}[1]{#1}\n\\email{x@y.org}",
    );
    expect(JSON.stringify(title(source).attrs?.frontMatter ?? [])).not.toContain("x@y.org");
    const declared = document("\\maketitle", "acmart", "\\title{T}\n\\email{x@y.org}");
    expect(JSON.stringify(title(declared).attrs?.frontMatter ?? [])).toContain("x@y.org");
  });

  it("asks the document's definitions inside the frontmatter environment too", () => {
    const source = document(
      "\\begin{frontmatter}\n\\title{T}\n\\author{Ann}\n\\address{Bad}\n\\end{frontmatter}\nBody.",
      "elsarticle",
      "\\renewcommand{\\address}[1]{}",
    );
    expect(JSON.stringify(title(source).attrs)).not.toContain("Bad");
    expect(all(source).some((node) => node.attrs?.environment === "address")).toBe(false);
    const projection = projectLatexVisualDocument(source);
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
  });
});

describe("split title declarations", () => {
  const retitle = (doc: JSONContent) => {
    typeInTitleField(
      nodes(doc).find((node) => node.attrs?.kind === "title")!,
      "title",
      (text) => `${text}X`,
    );
  };

  it("reads the argument after a line end or a comment, as TeX does, and edits it alone", () => {
    for (const declaration of [
      "\\title[Short]%\n{Long}",
      "\\title[Short]\n{Long}",
      "\\title% keep\n{Long}",
      "\\title[Short] % keep\n   {Long}",
    ])
      bothEndings(declaration, (split) => {
        const source = document("\\maketitle\nBody.", "amsart", `${split}\n\\author{Jane}`);
        expect(titleText(source), split).toBe("Long");
        expect(edit(source, retitle), split).toBe(source.replace("{Long}", "{LongX}"));
      });
  });

  it("locks a declaration it cannot read and never writes a second one", () => {
    for (const declaration of ["\\title\n\n{Long}", "\\title[Short]\n\n{Long}"]) {
      const source = document("\\maketitle\nBody.", "amsart", `${declaration}\n\\author{Jane}`);
      // It is drawn as written at its place, locked: no field edits it, and none adds a second one.
      expect(
        titleEntries(title(source)).find((entry) => entry.name === "title")?.pieces,
        declaration,
      ).toEqual([{ text: declaration.split("\n")[0], editable: false }]);
      expect(title(source).attrs?.title, declaration).toBeNull();
      expect(
        edit(source, (doc) => {
          nodes(doc).find((node) => node.attrs?.kind === "title")!.attrs!.title = "LongX";
        }),
        declaration,
      ).toBeNull();
    }
    const date = title(document("\\maketitle", "article", "\\title{T}\n\\date[x]\n\n{May}"));
    expect(titleEntries(date).map(({ name, pieces }) => [name, pieces])).toEqual([
      ["title", [{ text: "T", editable: true }]],
      ["date", [{ text: "\\date[x]", editable: false }]],
    ]);
    expect(date.attrs?.date).toBeNull();
  });

  it("reads the long form of a declaration whose short form folds or carries a comment", () => {
    for (const [documentClass, preamble] of [
      ["beamer", "\\title[Short% note\n]{Long Title}\n\\author[A% x\n]{Ann}\n\\date[D% y\n]{May}"],
      ["beamer", "\\title[Short\nnote]{Long Title}\n\\author{Ann}\n\\date{May}"],
      ["article", "\\title[Short% note\n]{Long Title}\n\\author{Ann}\n\\date{May}"],
    ] as const)
      for (const source of [
        document("\\maketitle\nBody.", documentClass, preamble),
        crlf(document("\\maketitle\nBody.", documentClass, preamble)),
      ]) {
        expect(
          titleEntries(title(source)).map(({ name, pieces }) => [name, pieces]),
          preamble,
        ).toEqual([
          ["title", [{ text: "Long Title", editable: true }]],
          ["author", [{ text: "Ann", editable: true }]],
          ["date", [{ text: "May", editable: true }]],
        ]);
        // The short form keeps its bytes: only the long one changes.
        expect(
          edit(source, (doc) => {
            const block = nodes(doc).find((node) => node.attrs?.kind === "title")!;
            block.attrs!.frontMatter = titleEntries(block).map((entry) =>
              entry.name === "title"
                ? { ...entry, pieces: [typedPiece(entry.pieces[0]!, "Long Title X")] }
                : entry,
            );
          }),
          preamble,
        ).toBe(source.replace("{Long Title}", "{Long Title X}"));
      }
    // A blank line ends a short form with TeX's error: the declaration is source.
    const blank = document("\\maketitle\nBody.", "beamer", "\\title[Short\n\nnote]{Long}");
    expect(titleEntries(title(blank))[0]?.pieces).toEqual([
      { text: "\\title[Short\n\nnote]{Long}", editable: false },
    ]);
  });

  it("keeps the complete starred author across a comment", () => {
    bothEndings("\\author% note\n*[1]{Ann}", (preamble) => {
      const source = document("\\maketitle\nBody.", "sn-jnl", preamble);
      expect(entries(source)[0]!.text).toBe("Ann");
      expect(edit(source, editEntry(0, "Anne"))).toBe(source.replace("{Ann}", "{Anne}"));
      const unread = preamble.replace("[1]", "[1\n\n2]");
      expect(entries(document("\\maketitle", "sn-jnl", unread))[0]!.pieces).toEqual([
        { text: unread, editable: false },
      ]);
    });
  });

  it("draws a declaration inside a group locked, and reads nothing in a macro body", () => {
    for (const [preamble, raw] of [
      ["\\title{T}{\\author{Hidden}}", "\\author{Hidden}"],
      ["{\\title{Long Title}}", "\\title{Long Title}"],
      ["\\title{T}\n{\\author{Hidden}}", "\\author{Hidden}"],
      ["\\title{T}\n\\begingroup\\author{Hidden}\\endgroup", "\\author{Hidden}"],
      ["\\title{T}\n\\bgroup\\author{Hidden}\\egroup", "\\author{Hidden}"],
      ["\\title{T}\n\\begingroup\n  \\author{Hidden}\n\\endgroup", "\\author{Hidden}"],
    ] as const)
      for (const source of [
        document("\\maketitle\nBody.", "article", preamble),
        crlf(document("\\maketitle\nBody.", "article", preamble)),
      ]) {
        const block = title(source);
        const name = raw.startsWith("\\title") ? "title" : "author";
        // Its effect ends with the group: shown as written where it stands, never edited.
        expect(titleEntries(block).find((entry) => entry.name === name)?.pieces, preamble).toEqual([
          { text: raw, editable: false },
        ]);
        // And no field adds a second one.
        expect(block.attrs?.[name], preamble).toBeNull();
        expect(
          edit(source, (doc) => {
            nodes(doc).find((node) => node.attrs?.kind === "title")!.attrs![name] = "X";
          }),
          preamble,
        ).toBeNull();
      }
    for (const preamble of [
      "\\title{T}\n\\NewDocumentCommand{\\x}{m}% note\n{\\author{#1}}",
      "\\title{T}\n\\newenvironment{example}{}% note\n{\\author{A}}",
      "\\title{T}\n\\newcommand{\\x}% note\n{\\author{A}}",
      "\\title{T}\n\\newcommand{\\x}[1]% note\n{\\author{#1}}",
      "\\title{T}\n\\newcommand{\\x}{\\author{A}}",
      "\\title{T}\n\\newcommand{\\x}\n  {\\author{A}}",
      "\\title{T}\n\\def\\x{\\author{A}}",
      "\\title{T}\n\\def\\x#1{\\author{#1}}",
      "\\title{T}\n\\AtBeginDocument{\\author{A}}",
    ]) {
      const block = title(document("\\maketitle\nBody.", "article", preamble));
      expect(
        titleEntries(block).map((entry) => entry.name),
        preamble,
      ).toEqual(["title"]);
      expect(block.attrs?.author, preamble).toBe("");
    }
  });
});

describe("front matter by class", () => {
  const unchanged = (source: string) => {
    const projection = projectLatexVisualDocument(source);
    expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
      source,
    );
  };
  const lines = (source: string) =>
    entries(source).map(({ name, text, mark }) =>
      mark ? `${name}:${mark}:${text}` : `${name}:${text}`,
    );

  it("shows every declaration whatever the class's printing switches", () => {
    const block = "\\title{T}\n\\author{Real Name}\n\\email{real@example.com}\n\\maketitle\nBody.";
    for (const options of ["anonymous,sigconf", "sigconf, anonymous=true", "mystery"]) {
      const source = document(block, "acmart").replace(
        "\\documentclass{acmart}",
        `\\documentclass[${options}]{acmart}`,
      );
      expect(lines(source), options).toEqual(["author:Real Name", "email:real@example.com"]);
      expect(
        entries(source).every((entry) => entry.editable),
        options,
      ).toBe(true);
    }
    const settings = document(block, "acmart", "\\settopmatter{printccs=false,authorsperrow=2}");
    expect(lines(settings)).toEqual(["author:Real Name", "email:real@example.com"]);
    const elsevier = document(
      "\\begin{frontmatter}\n\\title{T}\n\\author[a]{Real Name}\n\\ead{real@example.com}\n\\address[a]{Lab}\n\\end{frontmatter}",
      "elsarticle",
    ).replace("\\documentclass{", "\\documentclass[doubleblind]{");
    expect(lines(elsevier)).toEqual(["author:Real Name", "ead:real@example.com", "address:Lab"]);
  });

  it("edits REVTeX authors whatever their address style", () => {
    const shared =
      "\\title{T}\n\\author{A}\n\\affiliation{Lab}\n\\author{B}\n\\affiliation{Lab}\n\\maketitle";
    for (const options of ["", "[aps,superscriptaddress]", "[aip]"])
      bothEndings(shared, (body) => {
        const source = document(body, "revtex4-2").replace(
          "\\documentclass{",
          `\\documentclass${options}{`,
        );
        expect(lines(source), options).toEqual([
          "author:A",
          "affiliation:Lab",
          "author:B",
          "affiliation:Lab",
        ]);
        expect(edit(source, editEntry(3, "Other Lab")), options).toBe(
          source.replace(/\{Lab\}(\r?\n\\maketitle)/u, "{Other Lab}$1"),
        );
      });
  });

  it("shows a declared date and AMS addresses where they are declared", () => {
    const lncs = title(document("\\title{T}\n\\author{A}\n\\date{2021}\n\\maketitle", "llncs"));
    expect(titleEntries(lncs).find((entry) => entry.name === "date")?.pieces).toEqual([
      { text: "2021", editable: true },
    ]);
    const body =
      "\\title{T}\n\\author{Ann}\n\\address{Dept}\n\\email{a@b.org}\n\\author{Bo}\n\\subjclass[2020]{11A11}\n\\maketitle";
    bothEndings(body, (body) => {
      const source = document(body, "amsart");
      expect(lines(source)).toEqual([
        "author:Ann",
        "address:Dept",
        "email:a@b.org",
        "author:Bo",
        "subjclass:11A11",
      ]);
      expect(edit(source, editEntry(1, "Dept of Maths"))).toBe(
        document(body.replace("{Dept}", "{Dept of Maths}"), "amsart"),
      );
      expect(edit(source, editEntry(4, "11A12"))).toBe(
        document(body.replace("{11A11}", "{11A12}"), "amsart"),
      );
    });
  });

  it("draws authblk's labels as written and edits around them", () => {
    const body =
      "\\title{T}\n\\author[1]{Ann}\n\\author[1,2]{Bo}\n\\affil[1]{Lab}\n\\affil[2]{Uni}\n\\maketitle";
    bothEndings(body, (body) => {
      const source = document(body, "article", "\\usepackage{authblk}");
      expect(lines(source)).toEqual([
        "author:1:Ann",
        "author:1,2:Bo",
        "affil:1:Lab",
        "affil:2:Uni",
      ]);
      expect(edit(source, editEntry(1, "Bo Lee"))).toBe(
        document(body.replace("{Bo}", "{Bo Lee}"), "article", "\\usepackage{authblk}"),
      );
    });
  });

  it("shows IEEE and LNCS class marks as written or as their fixed print", () => {
    const ieee = document(
      "\\title{T}\n\\author{\\IEEEauthorblockN{Ann\\IEEEauthorrefmark{1}}}\n\\maketitle",
      "IEEEtran",
    );
    expect(entries(ieee)[0]!.pieces).toEqual([
      { text: "", editable: true },
      { text: "\\IEEEauthorblockN{", editable: false },
      { text: "Ann", editable: true },
      { text: "\\IEEEauthorrefmark{1}", editable: false },
      { text: "", editable: true },
      { text: "}", editable: false },
      { text: "", editable: true },
    ]);
    unchanged(ieee);
    expect(edit(ieee, editEntry(0, "Ann Lee", "Ann"))).toBe(ieee.replace("{Ann\\", "{Ann Lee\\"));
    const body =
      "\\title{T}\n\\author{Ann\\inst{1} \\and Bo\\inst{2}}\n\\institute{East \\and West}\n\\maketitle";
    bothEndings(body, (body) => {
      const lncs = document(body, "llncs");
      expect(lines(lncs)).toEqual(["author:Ann¹\nBo²", "institute:East\nWest"]);
      unchanged(lncs);
      expect(edit(lncs, editEntry(0, "Ann Lee"))).toBe(
        document(body.replace("{Ann\\inst", "{Ann Lee\\inst"), "llncs"),
      );
      expect(edit(lncs, editEntry(1, "North West", 2))).toBe(
        document(body.replace("\\and West}", "\\and North West}"), "llncs"),
      );
    });
    // A class command the document redefines is shown as written, not as its class meaning.
    const own = document(
      "\\title{T}\n\\author{Ann\\inst{1}}\n\\maketitle",
      "llncs",
      "\\renewcommand{\\inst}[1]{}",
    );
    expect(lines(own)).toEqual(["author:Ann\\inst{1}"]);
    const city = document(
      "\\title{T}\n\\author{Ann}\n\\affiliation{\\institution{East}\\city{Paris}}\n\\maketitle",
      "acmart",
      "\\renewcommand{\\city}[1]{}",
    );
    expect(entries(city)[1]!.pieces).toEqual([
      { text: "", editable: true },
      { text: "\\institution{", editable: false },
      { text: "East", editable: true },
      { text: "}", editable: false },
      { text: "", editable: true },
      { text: "\\city{Paris}", editable: false },
      { text: "", editable: true },
    ]);
  });

  it("reads only the standard fields in a class it does not know", () => {
    const body = "\\title{T}\n\\author{Ann}\n\\date{2021}\n\\maketitle\nBody.";
    bothEndings(body, (body) => {
      const source = document(body, "mystery");
      expect(entries(source).map(({ name, text }) => [name, text])).toEqual([
        ["author", "Ann"],
        ["date", "2021"],
      ]);
      expect(
        edit(source, (doc) => {
          typeInTitleField(
            nodes(doc).find((node) => node.attrs?.kind === "title")!,
            "author",
            "Ann Lee",
          );
        }),
      ).toBe(document(body.replace("{Ann}", "{Ann Lee}"), "mystery"));
    });
    // A class line the class may not declare stays in source.
    const keywords = document("\\title{T}\n\\keywords{k}\n\\maketitle", "mystery");
    expect(all(keywords).some((node) => node.attrs?.raw === "\\keywords{k}")).toBe(true);
    unchanged(keywords);
  });
});

describe("keywords and CCS concepts", () => {
  const environments = (source: string) =>
    blocks(source)
      .filter((node) => node.attrs?.kind === "documentCommand")
      .map((node) => node.attrs?.environment);
  const unchanged = (source: string) => {
    const projection = projectLatexVisualDocument(source);
    expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
      source,
    );
  };

  it("draws keywords and concepts whatever the class's printing switches", () => {
    const revtex = document(
      "\\title{T}\n\\author{A}\n\\keywords{shown}\n\\maketitle\nBody.",
      "revtex4-2",
    );
    expect(environments(revtex)).toContain("keywords");
    unchanged(revtex);
    const acm = document(
      "\\title{T}\n\\author{A}\n\\begin{abstract}\nA.\n\\end{abstract}\n\\ccsdesc{Foo~Bar}\n\\keywords{k}\n\\maketitle",
      "acmart",
      "\\settopmatter{printccs=false}",
    );
    expect(environments(acm)).toEqual(expect.arrayContaining(["ccsdesc", "keywords"]));
    unchanged(acm);
  });

  it("draws preamble declarations in the title block and body ones where they stand", () => {
    const body =
      "\\title{T}\n\\author{A}\n\\begin{abstract}\nA.\n\\end{abstract}\n\\maketitle\nBody.";
    bothEndings(body, (body) => {
      const preamble = document(body, "acmart", "\\keywords{K1, K2}\n\\ccsdesc{Foo~Bar}");
      expect(
        entries(preamble).map(({ name, text, editable }) => [
          name,
          text.replace(/\u00a0/gu, " "),
          editable,
        ]),
      ).toEqual([
        ["keywords", "K1, K2", true],
        ["ccsdesc", "Foo Bar", true],
        ["author", "A", true],
      ]);
      unchanged(preamble);
      expect(edit(preamble, editEntry(0, "K1, K2, K3"))).toBe(
        document(body, "acmart", "\\keywords{K1, K2, K3}\n\\ccsdesc{Foo~Bar}"),
      );
    });
    // Declared before the abstract: drawn there, and editable.
    const early = document(
      "\\title{T}\n\\author{A}\n\\keywords{K}\n\\begin{abstract}\nA.\n\\end{abstract}\n\\maketitle",
      "acmart",
    );
    const order = blocks(early).map((node) =>
      node.type === "latexScientific"
        ? "abstract"
        : String(node.attrs?.environment ?? node.attrs?.kind),
    );
    expect(order.indexOf("keywords")).toBeLessThan(order.indexOf("abstract"));
    expect(
      edit(
        early,
        typeInLine("keywords", (text) => `${text}, L`),
      ),
    ).toBe(early.replace("{K}", "{K, L}"));
  });

  it("reads only declarations that stand as statements", () => {
    const source = document(
      "\\title{T}\n\\author{A}\n\\newcommand{\\draftkeys}{\\keywords{x}}\n\\keywords{a}\n\\keywords{b}\n\\maketitle",
      "acmart",
    );
    const bodies = blocks(source)
      .filter((node) => node.attrs?.environment === "keywords")
      .map((node) => node.attrs?.body);
    // Each declaration once, in source order; the one in a definition is not a declaration.
    expect(bodies).toEqual(["a", "b"]);
    unchanged(source);
  });
});

describe("where the title block is drawn", () => {
  const order = (source: string) =>
    blocks(source).map((node) =>
      node.type === "latexRichPreview"
        ? String(node.attrs?.kind === "documentCommand" ? node.attrs.environment : node.attrs?.kind)
        : node.type,
    );
  const unchanged = (source: string) => {
    const projection = projectLatexVisualDocument(source);
    expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
      source,
    );
  };

  it.each(["", "\\maketitle\n\\maketitle\n"])(
    "keeps later declarations in place without a unique title anchor (%s)",
    (titles) => {
      const source = document(`Preface.\n\n\\author{Jane}\n${titles}Body.`, "article");
      expect(order(source)).toContain("author");
      unchanged(source);
    },
  );

  it("draws the title before the abstracts and keywords declared with it, all editable", () => {
    for (const documentClass of ["amsart", "acmart", "revtex4-2", "sn-jnl"]) {
      const body =
        "\\begin{abstract}\nSummary.\n\\end{abstract}\n\\keywords{k}\n\\maketitle\nBody.";
      const source = document(body, documentClass, "\\title{T}\n\\author{Jane}");
      const shown = order(source).filter((kind) => kind !== "latexRawBlock");
      expect(shown.slice(0, 2), documentClass).toEqual(["title", "latexScientific"]);
      expect(
        edit(source, (doc) => {
          const run = nodes(doc).find((node) => node.text === "Summary.")!;
          run.text = "Short summary.";
        }),
        documentClass,
      ).toBe(source.replace("Summary.", "Short summary."));
    }
    // A teaser figure or a PACS line before \maketitle changes nothing about the abstract.
    for (const [documentClass, between] of [
      ["acmart", "\\begin{teaserfigure}\n\\caption{Example}\n\\end{teaserfigure}"],
      ["revtex4-2", "\\pacs{11.11}"],
    ] as const) {
      const source = document(
        `\\title{T}\n\\author{Ann}\n\\begin{abstract}\nSummary.\n\\end{abstract}\n${between}\n\\maketitle\nBody.`,
        documentClass,
      );
      expect(
        edit(source, (doc) => {
          const run = nodes(doc).find((node) => node.text === "Summary.")!;
          run.text = "Short summary.";
        }),
        documentClass,
      ).toBe(source.replace("Summary.", "Short summary."));
    }
  });

  it("draws the title at \\maketitle when printed text lies between it and the declarations", () => {
    const preface = document(
      "\\title{T}\n\\author{Jane}\n\nA preface.\n\n\\maketitle\nBody.",
      "article",
    );
    // The declarations print nothing; the title block is drawn after the preface.
    expect(order(preface)).toEqual(["title", "author", "paragraph", "title", "paragraph"]);
    expect(blocks(preface)[0]?.attrs?.kind).toBe("documentCommand");
    unchanged(preface);
    // Declarations right before \maketitle draw the title where they start.
    const adjacent = document("\\title{T}\n\\author{Jane}\n\\maketitle\nBody.", "article");
    expect(order(adjacent).slice(0, 3)).toEqual(["title", "author", "maketitle"]);
    const revtex = document(
      "\\title{T}\n\\author{Jane}\n\\affiliation{Lab}\n\nA preface.\n\n\\maketitle\nBody.",
      "revtex4-2",
    );
    expect(order(revtex).indexOf("paragraph")).toBeLessThan(order(revtex).indexOf("title", 1));
  });
});

describe("two-column headers", () => {
  const shape = (source: string) =>
    blocks(source).map((node) =>
      node.attrs?.layout?.kind === "sourceColumns"
        ? `columns(${(node.content ?? []).map((child) => child.type).join(",")})`
        : node.type === "latexRichPreview" || node.type === "latexEnvironmentContainer"
          ? String(node.attrs?.kind ?? node.attrs?.environment ?? node.type)
          : String(node.type),
    );
  const unchanged = (source: string) => {
    const projection = projectLatexVisualDocument(source);
    expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
      source,
    );
  };
  const withOptions = (source: string, options: string) =>
    source.replace("\\documentclass{", `\\documentclass[${options}]{`);

  it("sets a verified class's whole header across the columns", () => {
    const body =
      "\\begin{frontmatter}\n\\title{T}\n\\author{A}\n\\end{frontmatter}\n\nFirst.\n\nSecond.";
    for (const options of ["5p,twocolumn", "5p"]) {
      const source = withOptions(document(body, "elsarticle"), options);
      const drawn = shape(source);
      expect(drawn.at(-1), options).toBe("columns(paragraph,paragraph)");
      expect(
        drawn.slice(0, -1).some((kind) => kind.startsWith("columns")),
        options,
      ).toBe(false);
      unchanged(source);
    }
    // 1p is one column even with twocolumn given.
    expect(shape(withOptions(document(body, "elsarticle"), "1p,twocolumn")).join()).not.toContain(
      "columns",
    );
    // IEEEtran is two-column unless onecolumn.
    const ieee = document("\\title{T}\n\\author{A}\n\\maketitle\n\nFirst.", "IEEEtran");
    expect(shape(withOptions(ieee, "conference")).at(-1)).toBe("columns(paragraph)");
    expect(shape(withOptions(ieee, "conference,onecolumn")).join()).not.toContain("columns");
  });

  it("keeps a header whose bracket does not close in source, outside the columns", () => {
    const body =
      "\\twocolumn[\n\\begin{minipage}{\\textwidth}\nHeader\n\\end{minipage}\n\\par\n\nIn 4,290 [51.0\\%] women.\n\nMore.";
    const source = document(body, "article");
    const drawn = shape(source);
    expect(drawn[0]).toBe("latexRawBlock");
    expect(blocks(source)[0]?.attrs?.raw).toBe(
      "\\twocolumn[\n\\begin{minipage}{\\textwidth}\nHeader\n\\end{minipage}\n\\par",
    );
    expect(drawn.at(-1)).toBe("columns(paragraph,paragraph)");
    unchanged(source);
    // A balanced header is drawn across the columns.
    const balanced = document("\\twocolumn[\nHeader\n]\n\nBody.", "article");
    expect(JSON.stringify(blocks(balanced))).toContain("fullWidthTitle");
  });
});

describe("a hidden author left by an older version", () => {
  it("stays as written when the active author is edited", () => {
    const preamble = "% scient-hidden-author: Old Name\n\\title{T}\n\\author{Ann}";
    const source = document("\\maketitle\nBody.", "article", preamble);
    expect(
      edit(source, (doc) => {
        typeInTitleField(
          nodes(doc).find((node) => node.attrs?.kind === "title")!,
          "author",
          "Annx",
        );
      }),
    ).toBe(document("\\maketitle\nBody.", "article", preamble.replace("{Ann}", "{Annx}")));
  });
});
