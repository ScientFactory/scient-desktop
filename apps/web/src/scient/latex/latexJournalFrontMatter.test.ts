import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument,
  type LatexFrontMatterEntry,
} from "./latexVisualDocument";

// Journal front matter (REVTeX, Elsevier, acmart, LNCS) draws as one title block in reading
// order, and each line of it changes only its own declaration's bytes.

const document = (body: string, documentClass: string, preamble = "") =>
  `\\documentclass{${documentClass}}\n${preamble ? `${preamble}\n` : ""}\\begin{document}\n${body}\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\r?\n/gu, "\r\n");

function nodes(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(nodes)];
}

const blocks = (source: string) => projectLatexVisualDocument(source).content.content!;
const all = (source: string) => blocks(source).flatMap(nodes);
const title = (source: string) => all(source).find((node) => node.attrs?.kind === "title")!;
const entries = (source: string) => title(source).attrs?.frontMatter as LatexFrontMatterEntry[];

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

/** Changes one line of the title block. */
const editEntry = (index: number, text: string) => (doc: JSONContent) => {
  const block = nodes(doc).find((node) => node.attrs?.kind === "title")!;
  block.attrs!.frontMatter = (block.attrs!.frontMatter as LatexFrontMatterEntry[]).map(
    (entry, at) => (at === index ? { ...entry, text } : entry),
  );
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
  it("draws the title block where it is declared, above the abstract, with no source boxes", () => {
    bothEndings(revtex, (body) => {
      const source = document(body, "revtex4-2");
      const kinds = blocks(source).map((node) =>
        node.type === "latexRichPreview"
          ? `${node.attrs?.kind}:${node.attrs?.environment ?? ""}`
          : node.type,
      );
      expect(kinds.slice(0, 3)).toEqual([
        "documentCommand:preprint",
        "title:",
        "documentCommand:thanks",
      ]);
      expect(kinds.indexOf("latexScientific")).toBeLessThan(
        kinds.indexOf("documentCommand:maketitle"),
      );
      expect(all(source).some((node) => node.type === "latexRawBlock")).toBe(false);
      // ltxfront.dtx: notes, other affiliations and emails print as footnotes, not here.
      expect(entries(source).map(({ name, text, editable }) => [name, text, editable])).toEqual([
        ["author", "Ann Author", true],
        ["author", "Bo Author", true],
        // A comment in the argument keeps the line as printed but locked.
        ["affiliation", "First institution\nSecond line", false],
        ["collaboration", "MUSO Collaboration", true],
      ]);
    });
  });

  it("changes only the bytes of the line that was edited", () => {
    bothEndings(revtex, (body) => {
      const source = document(body, "revtex4-2");
      expect(edit(source, editEntry(1, "Bo B. Author"))).toBe(
        document(body.replace("{Bo Author}", "{Bo B. Author}"), "revtex4-2"),
      );
      expect(edit(source, editEntry(3, "MUSE Collaboration"))).toBe(
        document(body.replace("MUSO", "MUSE"), "revtex4-2"),
      );
    });
  });

  it("refuses a locked line and a second line changed at once", () => {
    const source = document(revtex, "revtex4-2");
    expect(edit(source, editEntry(2, "Elsewhere"))).toBeNull();
    expect(
      edit(source, (doc) => {
        editEntry(0, "Ann B. Author")(doc);
        editEntry(1, "Bo B. Author")(doc);
      }),
    ).toBeNull();
  });

  it("keeps an edited title when a later paragraph changes", () => {
    const source = document(revtex, "revtex4-2");
    const projection = projectLatexVisualDocument(source);
    const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
    nodes(doc).find((node) => node.attrs?.kind === "title")!.attrs!.title = "Magnon gaps";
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

  it("draws a title block from the frontmatter environment, with marks as letters", () => {
    const source = document(body, "elsarticle");
    expect(title(source).attrs?.title).toBe("Heartbeat classification");
    expect(all(source).some((node) => node.type === "latexRawBlock")).toBe(false);
    // elsarticle.dtx: authors, then addresses; emails and notes are footnotes.
    expect(
      entries(source).map(({ name, text, mark, markAfter, editable }) => [
        name,
        text,
        markAfter ? `after ${mark}` : `before ${mark}`,
        editable,
      ]),
    ).toEqual([
      ["author", "Fatima El Idrissi*", "after a", false],
      ["author", "Jonas Becker", "after a,b", true],
      ["address", "Mohammed V University, Rabat", "before a", true],
      ["affiliation", "University of Freiburg, Freiburg, Germany", "before b", false],
    ]);
  });

  it("letters marks in the order addresses are declared, after the authors' names", () => {
    const source = document(
      "\\begin{frontmatter}\n\\title{T}\n\\author[2]{Ann}\n\\author[1]{Bo}\n\\address[2]{East}\n\\address[1]{West}\n\\end{frontmatter}",
      "elsarticle",
    );
    expect(entries(source).map(({ text, mark }) => `${text} ${mark}`)).toEqual([
      "Ann a",
      "Bo b",
      "East a",
      "West b",
    ]);
    // A label no address declares is not drawn as a mark.
    const unknown = document(
      "\\begin{frontmatter}\n\\title{T}\n\\author[x]{Ann}\n\\address[a]{East}\n\\end{frontmatter}",
      "elsarticle",
    );
    expect(entries(unknown).every((entry) => !entry.editable)).toBe(true);
  });

  it("saves typing in a lone author inside the frontmatter environment", () => {
    for (const after of ["", "\n\\ead{a@example.org}"])
      bothEndings(
        `\\begin{frontmatter}\n\\title{T}\n\\author{Ann}${after}\n\\end{frontmatter}\nBody.`,
        (body) => {
          const source = document(body, "elsarticle");
          const typed = edit(source, (doc) => {
            const block = nodes(doc).find((node) => node.attrs?.kind === "title")!;
            const lines = block.attrs!.frontMatter as LatexFrontMatterEntry[];
            if (lines.length)
              block.attrs!.frontMatter = lines.map((entry) =>
                entry.name === "author" ? { ...entry, text: "AnnX" } : entry,
              );
            else block.attrs!.author = "AnnX";
          });
          expect(typed).toBe(source.replace("{Ann}", "{AnnX}"));
        },
      );
  });

  it("edits a line inside the frontmatter environment narrowly", () => {
    bothEndings(body, (body) => {
      const source = document(body, "elsarticle");
      // The mark stays as written; only the name's or the address's own text changes.
      expect(edit(source, editEntry(1, "Jonas M. Becker"))).toBe(
        document(body.replace("{Jonas Becker}", "{Jonas M. Becker}"), "elsarticle"),
      );
      expect(edit(source, editEntry(2, "Mohammed V University, Rabat, Morocco"))).toBe(
        document(body.replace("Rabat}", "Rabat, Morocco}"), "elsarticle"),
      );
      expect(edit(source, editEntry(0, "Fatima Idrissi"))).toBeNull();
      expect(
        edit(source, (doc) => {
          nodes(doc).find((node) => node.attrs?.kind === "title")!.attrs!.title += " now";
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

  it("shows the subtitle, the address in parts, CCS concepts and keywords where they stand", () => {
    const source = document(acmart, "acmart");
    const [first] = blocks(source);
    expect(first?.attrs?.kind).toBe("title");
    expect(entries(source).map(({ name, text, editable }) => [name, text, editable])).toEqual([
      ["subtitle", "A Log Study", true],
      ["author", "Naledi Dlamini", true],
      ["affiliation", "University of Cape Town, Cape Town, South Africa", false],
      ["email", "nd@example.ac.za", true],
    ]);
    const commands = blocks(source).filter((node) => node.attrs?.kind === "documentCommand");
    expect(commands.map((node) => [node.attrs?.environment, node.attrs?.body])).toEqual([
      ["subtitle", ""],
      ["author", ""],
      ["orcid", ""],
      ["affiliation", ""],
      ["email", ""],
      ["CCSXML", ""],
      ["ccsdesc", "• Software and its engineering → Software evolution"],
      ["ccsdesc", "• Software and its engineering → Maintenance"],
      ["keywords", "continuous integration, debugging"],
      ["maketitle", ""],
    ]);
    expect(all(source).some((node) => node.type === "latexRawBlock")).toBe(false);
  });

  it("edits the subtitle and the keywords, and nothing else", () => {
    bothEndings(acmart, (body) => {
      const source = document(body, "acmart");
      expect(edit(source, editEntry(0, "A Large Log Study"))).toBe(
        document(body.replace("{A Log Study}", "{A Large Log Study}"), "acmart"),
      );
      expect(
        edit(source, (doc) => {
          nodes(doc).find((node) => node.attrs?.environment === "keywords")!.attrs!.body =
            "continuous integration, debugging, logs";
        }),
      ).toBe(document(body.replace("debugging}", "debugging, logs}"), "acmart"));
      // A CCS concept is drawn but locked.
      expect(
        edit(source, (doc) => {
          nodes(doc).find((node) => node.attrs?.environment === "ccsdesc")!.attrs!.body = "• X";
        }),
      ).toBeNull();
    });
  });

  it("draws an LNCS abstract with its keywords, the keywords locked when separated by \\and", () => {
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
    expect(entries(source).map(({ text }) => text)).toEqual([
      "Chiara Russo¹\n\nMateo Garcia²",
      "Free University of Bozen-Bolzano\ncr@example.it\n\nValencia",
    ]);
    const keywords = all(source).find((node) => node.attrs?.environment === "keywords")!;
    expect(keywords.attrs?.body).toBe("planning · grounding");
    expect(keywords.attrs?.sourceMeta).toBeUndefined();
  });
});

describe("author text", () => {
  it("never shows lengths or picture arguments, and prints logos by name", () => {
    const source = document(
      "\\author{Tommaso Green\\textsuperscript{1\\,*} \\hspace{0.35em} Ava Batch\\\\\n  {\\normalfont \\textsuperscript{1}\\affillogo{\\includegraphics[height=1.05em]{figures/logos/a.pdf}}University}}\n\\date{}\n\\maketitle",
      "article",
      "\\title{T}",
    );
    expect(title(source).attrs?.author).toBe("Tommaso Green¹* Ava Batch\n¹University");
    expect(
      title(
        document("\\maketitle", "article", "\\title{T}\n\\author{The Tufte-\\LaTeX\\ Developers}"),
      ).attrs?.author,
    ).toBe("The Tufte-LaTeX Developers");
  });

  it("shows no argument of a note mark, an empty address part or a link target", () => {
    const article = (author: string, preamble = "") =>
      document("\\maketitle", "article", `${preamble}\\title{T}\n\\author{${author}}`);
    expect(title(article("A\\footnotemark[3] and B\\footnotemark")).attrs?.author).toBe(
      "A* and B*",
    );
    expect(title(article("A\\footnotetext[3]{Shared note.}")).attrs?.author).toBe("A");
    // The Elsevier template's empty address prints nothing.
    const template = document(
      "\\begin{frontmatter}\n\\title{T}\n\\author{A}\n\\affiliation{organization={},%Department and Organization\n            addressline={}, \n            city={},\n            postcode={}, \n            state={},\n            country={}}\n\\end{frontmatter}",
      "elsarticle",
    );
    expect(entries(template).map(({ text }) => text)).toEqual(["A"]);
    const authblk = document(
      "\\maketitle",
      "article",
      "\\usepackage{authblk}\n\\title{T}\n\\author[1]{A}\n\\affil[1]{Lab, \\href{mailto:a@lab.org}{a@lab.org}}",
    );
    expect(entries(authblk).map(({ text }) => text)).toEqual(["A", "Lab, a@lab.org"]);
  });

  it("edits amsart's long title and keeps its short title", () => {
    const preamble =
      "\\title[Coercive functionals]{A note on coercive functionals}\n\\author{E. P.}";
    const source = document("\\maketitle\nBody.", "amsart", preamble);
    expect(title(source).attrs?.title).toBe("A note on coercive functionals");
    expect(
      edit(source, (doc) => {
        nodes(doc).find((node) => node.attrs?.kind === "title")!.attrs!.title += " again";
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

  it("draws Elsevier and IEEE keyword environments as a keyword line", () => {
    const elsevier = document(
      "\\begin{keyword}\nECG \\sep calibration \\MSC[2020] 92C55 \\sep 68T07\n\\end{keyword}",
      "elsarticle",
    );
    expect(keywordsOf(elsevier).attrs?.body).toBe("ECG, calibration, MSC: 92C55, 68T07");
    expect(keywordsOf(elsevier).attrs?.sourceMeta).toBeUndefined();
    const body =
      "\\begin{IEEEkeywords}\n  energy harvesting, duty cycling\n\\end{IEEEkeywords}\nBody.";
    bothEndings(body, (body) => {
      const source = document(body, "IEEEtran");
      expect(keywordsOf(source).attrs?.body).toBe("energy harvesting, duty cycling");
      expect(
        edit(source, (doc) => {
          nodes(doc).find((node) => node.attrs?.environment === "keywords")!.attrs!.body =
            "energy harvesting, duty cycling, sensors";
        }),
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

  it("prints no date in a journal class unless one is declared", () => {
    expect(title(document("\\title{T}\n\\maketitle", "acmart")).attrs?.dateMode).toBe("hidden");
    expect(title(document("\\title{T}\n\\date{May 2026}\n\\maketitle", "acmart")).attrs?.date).toBe(
      "May 2026",
    );
    expect(title(document("\\maketitle", "article", "\\title{T}")).attrs?.dateMode).toBe("default");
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
    nodes(doc).find((node) => node.attrs?.kind === "title")!.attrs!.title += "X";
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
        expect(title(source).attrs?.title, split).toBe("Long");
        expect(edit(source, retitle), split).toBe(source.replace("{Long}", "{LongX}"));
      });
  });

  it("locks a declaration it cannot read and never writes a second one", () => {
    for (const declaration of [
      "\\title[Sh%\nort]{Long}",
      "\\title\n\n{Long}",
      "\\title[Short]\n\n{Long}",
    ]) {
      const source = document("\\maketitle\nBody.", "amsart", `${declaration}\n\\author{Jane}`);
      expect(title(source).attrs?.sourceMeta?.titleEditable, declaration).toBe(false);
      expect(edit(source, retitle), declaration).toBeNull();
    }
    const date = document("\\maketitle", "article", "\\title{T}\n\\date[x]\n\n{May}");
    expect(title(date).attrs?.sourceMeta?.dateEditable).toBe(false);
  });
});

describe("class layouts", () => {
  const plainBlock =
    "\\title{T}\n\\author{Real Name}\n\\email{real@example.com}\n\\maketitle\nBody.";
  const shown = (source: string) => JSON.stringify(title(source).attrs);

  it("shows no identity a class hides for anonymous review", () => {
    for (const options of ["anonymous,sigconf", "sigconf, anonymous=true"]) {
      const source = document(plainBlock, `acmart`).replace(
        "\\documentclass{acmart}",
        `\\documentclass[${options}]{acmart}`,
      );
      expect(shown(source), options).not.toMatch(/Real Name|real@example/u);
      expect(title(source).attrs?.sourceMeta?.authorEditable).toBe(false);
      expect(title(source).attrs?.title).toBe("T");
    }
    const elsevier = document(
      "\\begin{frontmatter}\n\\title{T}\n\\author[a]{Real Name}\n\\ead{real@example.com}\n\\address[a]{Lab}\n\\end{frontmatter}",
      "elsarticle",
    )
      .replace("{elsarticle}", "{elsarticle}")
      .replace("\\documentclass{", "\\documentclass[doubleblind]{");
    expect(shown(elsevier)).not.toMatch(/Real Name|real@example|Lab/u);
    // Without the option the identity is drawn.
    expect(shown(document(plainBlock, "acmart").replace("{acmart}", "{acmart}"))).toMatch(
      /Real Name/u,
    );
  });

  it("locks the title block for an option or a definition it has not read", () => {
    for (const source of [
      document(plainBlock, "acmart").replace("\\documentclass{", "\\documentclass[mystery]{"),
      document(plainBlock, "acmart", "\\settopmatter{authorsperrow=2,mystery=1}"),
      document(plainBlock, "revtex4-2", "\\makeatletter\\def\\@maketitle{x}\\makeatother"),
      document(plainBlock, "cas-sc"),
    ]) {
      const block = title(source);
      expect(block.attrs?.sourceMeta?.authorEditable, source).toBe(false);
      expect(
        ((block.attrs?.frontMatter ?? []) as LatexFrontMatterEntry[]).every(
          (entry) => !entry.editable,
        ),
        source,
      ).toBe(true);
    }
    // A known topmatter setting keeps it drawn.
    const known = title(document(plainBlock, "acmart", "\\settopmatter{printacmref=false}"));
    expect(((known.attrs?.frontMatter ?? []) as LatexFrontMatterEntry[])[0]?.editable).toBe(true);
  });

  it("locks REVTeX authors that share an affiliation or use another address style", () => {
    const shared =
      "\\title{T}\n\\author{A}\n\\affiliation{Lab}\n\\author{B}\n\\affiliation{Lab}\n\\maketitle";
    const distinct = shared.replace("{Lab}\n\\maketitle", "{Other}\n\\maketitle");
    const editable = (source: string) => entries(source).map((entry) => entry.editable);
    expect(editable(document(shared, "revtex4-2"))).toEqual([false, false, false, false]);
    expect(editable(document(distinct, "revtex4-2"))).toEqual([true, true, true, true]);
    const superscript = document(distinct, "revtex4-2").replace(
      "\\documentclass{",
      "\\documentclass[aps,superscriptaddress]{",
    );
    expect(editable(superscript)).toEqual([false, false, false, false]);
  });

  it("shows no date where the class prints none, and keeps AMS end matter out of the title", () => {
    const lncs = title(document("\\title{T}\n\\author{A}\n\\date{2021}\n\\maketitle", "llncs"));
    expect(lncs.attrs?.dateMode).toBe("hidden");
    expect(lncs.attrs?.sourceMeta?.dateEditable).toBe(false);
    const ams = title(
      document(
        "\\title{T}\n\\author{Ann}\n\\address{Dept}\n\\email{a@b.org}\n\\author{Bo}\n\\maketitle",
        "amsart",
      ),
    );
    expect(JSON.stringify(ams.attrs?.frontMatter)).not.toMatch(/Dept|a@b\.org/u);
    expect(
      ((ams.attrs?.frontMatter ?? []) as LatexFrontMatterEntry[]).map((entry) => entry.text),
    ).toEqual(["Ann", "Bo"]);
  });
});

describe("keywords and CCS concepts where the class prints them", () => {
  const environments = (source: string) =>
    blocks(source)
      .filter((node) => node.attrs?.kind === "documentCommand")
      .map((node) => node.attrs?.environment);
  const printedAt = (source: string) =>
    blocks(source).flatMap((node) =>
      ((node.attrs?.frontMatter ?? []) as LatexFrontMatterEntry[])
        .filter((entry) => entry.index === -1)
        .map((entry) => `${node.attrs?.kind}:${entry.name}:${entry.text}:${entry.editable}`),
    );
  const unchanged = (source: string) => {
    const projection = projectLatexVisualDocument(source);
    expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
      source,
    );
  };

  it("draws nothing for keywords or concepts the class does not print", () => {
    const revtex = document(
      "\\title{T}\n\\author{A}\n\\keywords{silent}\n\\maketitle\nBody.",
      "revtex4-2",
    );
    expect(environments(revtex)).not.toContain("keywords");
    expect(JSON.stringify(blocks(revtex))).not.toContain('silent"');
    unchanged(revtex);
    const shown = revtex.replace("\\documentclass{", "\\documentclass[showkeys]{");
    expect(environments(shown)).toContain("keywords");
    const acm = document(
      "\\title{T}\n\\author{A}\n\\begin{abstract}\nA.\n\\end{abstract}\n\\ccsdesc{Foo~Bar}\n\\keywords{k}\n\\maketitle",
      "acmart",
      "\\settopmatter{printccs=false}",
    );
    expect(environments(acm)).not.toContain("ccsdesc");
    expect(environments(acm)).toContain("keywords");
    unchanged(acm);
  });

  it("draws preamble and early declarations where \\maketitle prints them, locked", () => {
    const body =
      "\\title{T}\n\\author{A}\n\\begin{abstract}\nA.\n\\end{abstract}\n\\maketitle\nBody.";
    bothEndings(body, (body) => {
      const preamble = document(body, "acmart", "\\keywords{K1, K2}\n\\ccsdesc{Foo~Bar}");
      expect(printedAt(preamble)).toEqual([
        "documentCommand:ccsdesc:• Foo → Bar:false",
        "documentCommand:keywords:K1, K2:false",
      ]);
      unchanged(preamble);
    });
    // Declared before the abstract: drawn nothing there, printed after it.
    const early = document(
      "\\title{T}\n\\author{A}\n\\keywords{K}\n\\begin{abstract}\nA.\n\\end{abstract}\n\\maketitle",
      "acmart",
    );
    expect(environments(early)).toContain("unprinted");
    expect(printedAt(early)).toEqual(["documentCommand:keywords:K:false"]);
    unchanged(early);
    // With the title declared in the preamble, the lines follow the title block's authors.
    const titled = document(
      "\\maketitle\nBody.",
      "acmart",
      "\\title{T}\n\\author{A}\n\\keywords{K}",
    );
    expect(printedAt(titled)).toEqual(["title:keywords:K:false"]);
    expect(title(titled).attrs?.author).toBe("A");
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

  it("keeps an abstract the class prints after the title in source when it is declared first", () => {
    for (const documentClass of ["amsart", "acmart"]) {
      const source = document(
        "\\begin{abstract}\nSummary.\n\\end{abstract}\n\\maketitle\nBody.",
        documentClass,
        "\\title{T}\n\\author{Jane}",
      );
      expect(order(source).slice(0, 2), documentClass).toEqual(["latexRawBlock", "title"]);
      unchanged(source);
    }
    // In article the abstract prints where it stands.
    const article = document(
      "\\begin{abstract}\nSummary.\n\\end{abstract}\n\\maketitle\nBody.",
      "article",
      "\\title{T}\n\\author{Jane}",
    );
    expect(order(article)[0]).not.toBe("latexRawBlock");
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
