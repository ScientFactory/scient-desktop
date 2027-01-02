import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";

const raw = String.raw;
const PREAMBLE = raw`\usepackage{xspace,gensymb,hyperref,siunitx}
\newcommand{\etal}{et al.}
\newcommand{\ie}{\emph{i.e.}\xspace}
\newcommand{\also}{\ie}
\newcommand{\speed}{\ensuremath{v^2}\xspace}
\newcommand{\gas}{$\mathrm{CO}_2$}
\newcommand{\Fig}[1]{Figure~\ref{#1}}
\newcommand{\todo}[1]{\textbf{TODO: #1}}
\newcommand{\by}[2]{#2 by #1}
\newcommand{\twice}[1]{#1 and #1}
\newcommand{\hide}[1]{}
\newcommand{\see}[1]{see \cite{#1}}
\newcommand{\web}[1]{\href{https://doi.org/#1}{doi:#1}}`;
const doc = (body: string, preamble = PREAMBLE) =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** The page as text. Writable text stands in quotes, and a placeholder in angle brackets. */
function page(node: InkNode | null): string {
  if (!node) return "";
  if (node.kind === "run") return node.text ? `"${node.text}"` : "";
  if (node.kind === "symbol") return node.chip ? `<${node.text}>` : node.text;
  if (node.kind === "script")
    return (
      page(node.base) +
      (node.sup ? "^" + page(node.sup) : "") +
      (node.sub ? "_" + page(node.sub) : "")
    );
  if (node.kind !== "row") return `[${node.kind}]`;
  const inner = node.items.map(page).join("");
  const mark = node.presentation;
  return mark && mark !== "math" && mark !== "serif" ? `${mark}(${inner})` : inner;
}

function open(body: string, preamble?: string) {
  const source = doc(body, preamble);
  const session = createScientexSession(source);
  expect(session.source()).toBe(source);
  const { paper } = session;
  const view = paper.block(0);
  expect(view.protectedBlock, body).toBeUndefined();
  return { source, session, paper, view };
}
const shown = (body: string, preamble?: string) => page(open(body, preamble).view.tree);

/** Types `text` into the field that holds `field`, then checks the source, a fresh reading and history. */
function types(body: string, field: string, caret: number, text: string, after: string) {
  const { source, session, paper, view } = open(body);
  const index = view.fields.findIndex((item) => item.text === field);
  expect(index, field).toBeGreaterThanOrEqual(0);
  const next = field.slice(0, caret) + text + field.slice(caret);
  const point = { block: 0, field: index, caret: caret + text.length };
  expect(paper.replace(paper.revision, point, next), body).toBe(true);
  expect(session.source()).toBe(doc(after));
  expect(page(paper.block(0).tree)).toBe(shown(after));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(true)).toBe(true);
  expect(session.source()).toBe(doc(after));
}

describe("the author's own text macros", () => {
  it("copies exactly the text cut beside generated words and invisible anchors", () => {
    const words = "Smith and";
    for (const [left, right] of [
      ["\\cf{} ", ""],
      ["\\cf ", ""],
      ["", "\\cf"],
      ["", "\\label{target}"],
      ["", "\\index{entry}"],
      ["", "\\nocite{hidden}"],
    ] as const) {
      const body = left + words + right + "\n\nTarget";
      const { view, paper, session, source } = open(body, "\\newcommand{\\cf}{\\emph{cf.}}");
      const field = view.fields.findIndex(({ text }) => text.includes(words));
      const text = view.fields[field]!.text;
      const from = { block: 0, field, caret: 0 };
      const to = { ...from, caret: text.length };
      const copy = paper.clipboard!(paper.revision, from, to)!;
      expect(copy.markup ?? copy.plain, body).toBe(text);
      expect(paper.replaceSelection!(paper.revision, from, to, ""), body).toBe(true);
      const target = { block: 1, field: 0, caret: 6 };
      expect(paper.paste!(paper.revision, target, target, copy), body).toBe(true);
      expect(session.source()).toBe(source.replace(text, "").replace("Target", "Target" + text));
      expect(paper.history(false)).toBe(true);
      expect(paper.history(false)).toBe(true);
      expect(session.source()).toBe(source);
    }
  });

  it("prints what the definition prints, with TeX's spacing after the name", () => {
    for (const [body, text] of [
      [raw`Smith \etal{} found`, `"Smith "et al." found"`],
      // TeX drops the spaces after a control word unless \xspace restores one.
      [raw`Smith \etal found`, `"Smith "et al."found"`],
      [
        raw`so \ie this, \ie, \ie(a) \also b`,
        `"so "italic(i.e.)" this, "italic(i.e.)", "italic(i.e.) "(a) "italic(i.e.)" b"`,
      ],
      [raw`at \speed or \gas{} here`, `"at "v^2" or "CO_2" here"`],
      [raw`By \by{Ann}{Bob} now`, `"By ""Bob" by "Ann"" now"`],
      [raw`See \todo{a \ie b 5\% c} now`, `"See "bold(TODO: "a "italic(i.e.)" b 5"%" c")" now"`],
    ] as const)
      expect(shown(body), body).toBe(text);
  });

  it("prints references, citations and links a macro makes instead of their keys", () => {
    const figure = raw`

\begin{figure}\caption{C}\label{fig:a_b}\end{figure}`;
    expect(shown(raw`In \Fig{fig:a_b} now` + figure)).toBe(`"In "Figure\u00a01" now"`);
    expect(shown(raw`In \Fig{gone} now`)).toBe(`"In "Figure\u00a0?" now"`);
    expect(shown(raw`We \see{key_1} now`)).toBe(`"We "see [key_1]" now"`);
    expect(shown(raw`At \web{10.1/a_b} now`)).toBe(`"At "link(doi:10.1/a_b)" now"`);
  });

  it("writes only inside the arguments the definition prints once", () => {
    types(raw`See \todo{fix it} now`, "fix it", 3, "ed", raw`See \todo{fixed it} now`);
    types(raw`By \by{Ann}{Bob} now`, "Ann", 3, "a", raw`By \by{Anna}{Bob} now`);
    types(raw`Smith \etal found`, "found", 0, "x", raw`Smith \etal xfound`);
    types(raw`In \Fig{gone} now`, " now", 4, "!", raw`In \Fig{gone} now!`);
    const { view } = open(raw`A \twice{me} b`);
    expect(view.fields.map((field) => field.text)).toEqual(["A ", " b"]);
  });

  it("keeps a call as a placeholder when its page text is unknown or missing", () => {
    // Text the definition drops is not on the page, so it must not read as if it were.
    expect(shown(raw`A \hide{secret} b`)).toBe(`"A "<\u2b1a>" b"`);
    expect(shown(raw`A \Fig{x}{y} \gone{z} b`)).toContain("<\u2b1a>");
    for (const redefined of [
      raw`\renewcommand{\hyperref}[2][]{X}`,
      raw`\renewcommand{\textsuperscript}[1]{Kept \unknown{#1}}`,
    ])
      expect(shown(raw`A \hyperref[a]{b} \textsuperscript{c} d`, redefined), redefined).toContain(
        "<\u2b1a>",
      );
    // A style Visual cannot draw wraps the author's words, and those stay writable.
    expect(shown(raw`A \hl{b} c`, raw`\newcommand{\hl}[1]{\unknown[x]{red}{#1}}`)).toBe(
      `"A ""b"" c"`,
    );
    // A definition in the body has no one meaning for the whole document.
    const late = open(raw`A \etal{} b

\renewcommand{\etal}{and others}`);
    expect(page(late.view.tree)).toBe(`"A "<\u2b1a>" b"`);
  });

  it("keeps the style around an argument and never drops words the definition prints", () => {
    const rev = (definition: string) => {
      const { view } = open(raw`A \rev{b} c`, raw`\newcommand{\rev}[1]{${definition}}`);
      const styles: string[] = [];
      const visit = (node: InkNode | null) => {
        if (node?.kind !== "row") return;
        if (node.color) styles.push(node.color);
        if (node.scale) styles.push("size");
        if (node.presentation) styles.push(node.presentation);
        node.items.forEach(visit);
      };
      visit(view.tree);
      return view.fields.some(({ text }) => text === "b") ? styles.join(" ") : page(view.tree);
    };
    for (const [definition, style] of [
      [raw`\color{red}#1`, "#ff0000"],
      [raw`\color{red}#1\color{black}`, "#ff0000"],
      [raw`\color[rgb]{1,0,0}#1`, "rgb(255 0 0)"],
      [raw`{\leavevmode\color{red}#1}`, "#ff0000"],
      [raw`\begingroup\color{red}#1\endgroup`, "#ff0000"],
      [raw`\begin{small}#1\end{small}`, "size"],
      [raw`\begin{center}#1\end{center}`, ""],
      // The page cannot draw these two commands. The styles around them still show.
      [raw`{\color{red}\bfseries\uline{#1}}`, "#ff0000 bold"],
      [raw`\foreignlanguage{french}{\uline{#1}}`, ""],
    ] as const)
      expect(rev(definition), definition).toBe(style);
    for (const definition of [
      raw`\textbf{Q:}\uline{#1}`,
      raw`\textbf{Q:}{\uline{#1}}`,
      raw`\uline{#1}\ding{55}`,
      raw`\uline{\phantom{#1}}`,
      raw`\includegraphics{#1}`,
    ])
      expect(rev(definition), definition).toBe(`"A "<\u2b1a>" c"`);
  });

  it("applies a macro of switches to the words after it", () => {
    const preamble = raw`\newcommand{\bi}{\bfseries\itshape}
\newcommand{\eem}{\em}\newcommand{\note}{Note: \bi}\newcommand{\tone}[1]{\color{#1}}`;
    expect(shown(raw`A {\bi b} c`, preamble)).toBe(`"A "bold(italic("b"))" c"`);
    expect(shown(raw`A {\eem b} {d \note e} c`, preamble)).toBe(
      `"A "italic("b")" ""d "Note: bold(italic("e"))" c"`,
    );
    for (const [body, style] of [
      [raw`A {\sm b} c`, { scale: 0.9 }],
      [raw`A {\tone{red} b} c`, { color: "#ff0000" }],
    ] as const) {
      const { view } = open(body, preamble + raw`\newcommand{\sm}{\small}`);
      expect(JSON.stringify(view.tree), body).toContain(JSON.stringify(style).slice(1, -1));
      expect(page(view.tree)).toBe(`"A ""b"" c"`);
    }
    // In running text they reach past the paragraph, so the call stays visible.
    expect(shown(raw`A \bi b c`, preamble)).toBe(`"A "<\u2b1a>"b c"`);
  });

  it("reads a redefined command by its new meaning or not at all", () => {
    for (const [preamble, body, text] of [
      [raw`\RenewDocumentCommand{\url}{m}{X}`, raw`A \url{b} c`, "<\u2b1a>"],
      [raw`\renewcommand{\footnote}[1]{}`, raw`A \footnote{b} c`, "<\u2b1a>"],
      [raw`\RenewDocumentCommand{\em}{}{X}`, raw`A {\em b} c`, `<\u2b1a>" b"`],
      [raw`\renewcommand{\ldots}{X}`, raw`A \ldots{} c`, "X"],
      [raw`\renewcommand{\"}[1]{X}`, raw`A \"{o} c`, "<\u2b1a>"],
      [raw`\let\b\undefined`, raw`A \b{o} c`, "<\u2b1a>"],
      // A name that only stands for a command LaTeX provides reads as that command.
      [raw`\let\b\textbf`, raw`A \b{b} c`, `bold("b")`],
      [raw`\let\old\emph\renewcommand{\emph}[1]{X}`, raw`A \old{b} c`, `italic("b")`],
      [raw`\def\@foo{x}`, raw`A \"{o} c`, "\u00f6"],
    ] as const)
      expect(shown(body, preamble), preamble).toBe(`"A "${text}" c"`);
  });

  it("bounds calls that multiply their argument", () => {
    const names = Array.from({ length: 7 }, (_, i) => "\\m" + String.fromCharCode(97 + i));
    const preamble = names
      .map((name, i) => `\\newcommand{${name}}[1]{${names[i + 1] ?? ""}{#1#1#1#1}}`)
      .join("\n");
    expect(shown(raw`A \ma{` + "x".repeat(50) + "} b", preamble)).toContain("<\u2b1a>");
  });
});

it("keeps a conditional whole, with its test and every branch", () => {
  const preamble = raw`\newif\ifdraft\def\blind{1}`;
  for (const [body, text] of [
    [raw`A \if0\blind b\else c\fi{} d`, `"A "<\u2b1a>" d"`],
    [raw`A \ifnum1=1 \ifodd2 x\fi b\else c\fi{} d`, `"A "<\u2b1a>" d"`],
    [raw`A \textbf{\ifdraft b\fi} d`, `"A "bold(<\u2b1a>)" d"`],
    // Nothing closes this one here, so the rest may not print.
    [raw`A \ifdraft b`, `"A "<\u2b1a>`],
    [raw`A \ifnum1=1 b`, `"A "<\u2b1a>`],
    [raw`A \ifcustom b\else c\fi{} d`, `"A "<\u2b1a>" d"`],
    [raw`A $a \iff b$ d`, `"A ""a "\u27fa" b"" d"`],
  ] as const)
    expect(shown(body, preamble), body).toBe(text);
  const session = createScientexSession(doc("\\if0\\blind\n{\nA \\emph{b} c\n} \\fi", preamble));
  expect(session.paper.block(0).fields).toEqual([]);
});

it("never deletes a nested grid when replacing the surrounding words", () => {
  const table = raw`\begin{tabular}{cc}X&Y\end{tabular}`;
  for (const env of ["center", "flushleft", "small", "quote", "theorem"]) {
    const body = raw`\begin{${env}}Title\\ ${table}\\ Source: me\end{${env}}`;
    const source = doc(body, raw`\newtheorem{theorem}{Theorem}`);
    const session = createScientexSession(source);
    const paper = session.paper,
      view = paper.block(0);
    const first = view.fields.findIndex((field) => field.text.includes("Title"));
    const last = view.fields.findIndex((field) => field.text.includes("me"));
    if (first === -1 || last === -1) {
      expect(view.table || view.protectedBlock, env).toBeTruthy();
      continue;
    }
    const start = { block: 0, field: first, caret: 1 };
    const end = { block: 0, field: last, caret: view.fields[last]!.text.indexOf("me") + 1 };
    expect(paper.replaceSelection!(0, start, end, "x"), env).toBe(false);
    expect(session.source()).toBe(source);
  }
});

it("keeps the text after an unknown unit whose name starts with if", () => {
  const body = raw`Measured 35.9 \ifb\ of data.`;
  types(body, "of data.", 7, " today", body.replace("data.", "data today."));
});

it("leaves commented formulas hidden while the preceding prose stays editable", () => {
  const body = raw`Given $x$, take $y$ here.% $z$ is hidden`;
  types(body, " here.", 5, " too", body.replace("here.", "here too."));
});

it.each(["noindent", "center", "small", "quote"])(
  "lets a protected command share a %s paragraph with editable text",
  (environment) => {
    for (const call of [raw`\cite{a}`, raw`\see{a}`, raw`\ref{a}`, raw`\unknown{a}`]) {
      const line = `Before ${call} after.`;
      const body =
        environment === "noindent"
          ? `\\noindent ${line}`
          : `\\begin{${environment}}${line}\\end{${environment}}`;
      types(body, " after.", 6, " this", body.replace("after.", "after this."));
    }
  },
);

describe("links and addresses", () => {
  it("edits a literal URL, including its punctuation, and restores its exact bytes", () => {
    const url = "http://a.b/c_d?x=1&y=%20#z~w";
    const body = "At \\url{" + url + "} now";
    expect(shown(body)).toBe('"At "link("' + url + '")" now"');
    types(body, url, url.indexOf("&"), "0", body.replace("x=1", "x=10"));
    types(body, url, url.length, "_#%&$~", body.replace("~w", "~w_#%&$~"));
    types(body, " now", 4, "!", body + "!");
    types("At \\url{http://a.b/c\\_d} now", "d", 1, "e", "At \\url{http://a.b/c\\_de} now");
  });

  it("accepts only literal text inside an address even when a macro supplies the command", () => {
    for (const name of ["url", "path", "nolinkurl", "web"]) {
      const body = "At \\" + name + "{http://a.b/cd} now";
      const { paper, session, source, view } = open(
        body,
        "\\usepackage{hyperref}\n\\newcommand{\\web}[1]{\\url{#1}}",
      );
      const from = {
        block: 0,
        field: view.fields.findIndex((f) => f.text.startsWith("http")),
        caret: 1,
      };
      const to = { ...from, caret: 3 };
      expect(from.field, name).toBeGreaterThanOrEqual(0);
      expect(paper.actions!(from), name).toEqual([]);
      expect(paper.transform!(paper.revision, from, 3, "bold")).toBe(false);
      expect(
        paper.command!(paper.revision, from, 3, { kind: "insertFootnote", text: "note" }),
      ).toBe(false);
      expect(paper.replaceSelection!(paper.revision, from, to, "}\\textbf{x}{")).toBe(false);
      expect(paper.clipboard!(paper.revision, from, to)).not.toHaveProperty("markup");
      expect(session.source()).toBe(source);
      expect(paper.canUndo).toBe(false);
      expect(
        paper.paste!(paper.revision, from, to, { plain: "xyz", markup: "\\emph{xyz}" }),
        name,
      ).toBe(true);
      expect(session.source()).toBe(source.replace("http:", "hxyzp:"));
      expect(paper.history(false)).toBe(true);
      expect(session.source()).toBe(source);
      if (name === "url") {
        for (const text of ["~", "$", "#", "_", "&", "%"]) {
          expect(paper.replaceSelection!(paper.revision, from, to, text), text).toBe(true);
          expect(session.source()).toBe(source.replace("http:", "h" + text + "p:"));
          expect(paper.history(false)).toBe(true);
        }
      } else if (name === "web") {
        expect(paper.replaceSelection!(paper.revision, from, to, "%")).toBe(false);
        expect(session.source()).toBe(source);
      }
    }
  });

  it("writes in the text of a link and keeps its target", () => {
    for (const command of [
      raw`\hyperref[sec:a_b]`,
      raw`\hyperlink{sec:a_b}`,
      raw`\href{http://a.b/\%20}`,
    ]) {
      const body = `See ${command}{the text} now`;
      expect(shown(body)).toBe(`"See "link("the text")" now"`);
      types(body, "the text", 8, "s", `See ${command}{the texts} now`);
    }
  });

  it("copies and deletes a command with its key and address", () => {
    for (const command of [
      raw`\hyperref[sec:a]{text}`,
      raw`\url{http://a_b.c/\%20}`,
      raw`\citealt[p.~2]{key_1}`,
      raw`\Fig{fig:a_b}`,
      raw`\ie`,
    ]) {
      const body = `One ${command} two`;
      const { source, session, paper, view } = open(body);
      const from = { block: 0, field: 0, caret: 4 };
      const to = { block: 0, field: view.fields.length - 1, caret: 1 };
      expect(paper.clipboard!(0, from, to)?.markup, command).toBe(command + " ");
      expect(paper.replaceSelection!(0, from, to, ""), command).toBe(true);
      expect(session.source()).toBe(doc("One two"));
      expect(paper.history(false)).toBe(true);
      expect(session.source()).toBe(source);
    }
  });
});

it("prints each citation form around the entry's author, year or number", () => {
  const entry = raw`

\begin{thebibliography}{9}\bibitem[de Groot(1999)]{g} Book.\end{thebibliography}`;
  const preamble = raw`\usepackage{natbib}`;
  const citation = (command: string, body = entry, setup = preamble) => {
    const { view } = open(`See ${command} now` + body, setup);
    const find = (node: InkNode | null): string | undefined => {
      if (node?.kind === "row") return node.items.map(find).find(Boolean);
      if (node?.kind !== "symbol" || !node.citation) return;
      const { prefix, labels, suffix } = node.citation;
      return prefix + labels.join(", ") + suffix;
    };
    return find(view.tree);
  };
  for (const [command, text] of [
    [raw`\citealt{g}`, "de Groot 1999"],
    [raw`\citealp[p. 2]{g}`, "de Groot, 1999, p. 2"],
    [raw`\citeauthor{g}`, "de Groot"],
    [raw`\Citeauthor{g}`, "De Groot"],
    [raw`\Citet{g}`, "De Groot [1999]"],
    [raw`\citeyear{g}`, "1999"],
    [raw`\citeyearpar{g}`, "(1999)"],
    [raw`\citep*{g}`, "[de Groot, 1999]"],
  ] as const)
    expect(citation(command), command).toBe(text);
  for (const alias of [raw`\let\cite\citep`, raw`\renewcommand{\cite}{\citep}`])
    expect(citation(raw`\cite{g}`, entry, preamble + alias), alias).toBe("[de Groot, 1999]");
  // A number names no author, so the key stands in for one.
  const numbered = entry.replace("[de Groot(1999)]", "");
  expect(citation(raw`\citenum{g}`, numbered, "")).toBe("1");
  expect(citation(raw`\citeauthor{g}`, numbered, "")).toBe("g");
});

it("reads raised and lowered text, degrees and dollars in formulas", () => {
  expect(shown(raw`H\textsubscript{2}O on the 4\textsuperscript{th} at 20\degree C`)).toBe(
    `"H"subscript("2")"O on the 4"superscript("th")" at 20"\u00b0"C"`,
  );
  types(raw`The 4\textsuperscript{th} day`, "th", 2, "x", raw`The 4\textsuperscript{thx} day`);
  types(raw`H\textsubscript{2}O`, "2", 1, "a", raw`H\textsubscript{2a}O`);
  types(raw`Rate\textsubscript{חדש}`, "חדש", 3, "ה", raw`Rate\textsubscript{חדשה}`);
  // The formula ends at its own dollar, not at a printed one or one inside its text.
  expect(shown(raw`A \emph{b} $\$100$bn and $a\mbox{ if $c$ }$ d`)).toBe(
    `"A "italic("b")" "$"100""bn and ""a"" if ""c"" """" d"`.replace(`""""`, `""`),
  );
  expect(shown("A \\emph{b} $a %$ {\n+b$ d")).toContain(`" d"`);
});

it("keeps the text of a wrapper that only sets its paragraph", () => {
  // LyX writes this definition into every paper that has an address.
  const address = raw`\newcommand{\lyxaddress}[1]{\par {\raggedright #1\vspace{1.4em}\noindent\par}}`;
  expect(shown(raw`\lyxaddress{Some place; here.}`, address)).toBe(`"Some place; here."`);
});

it("prints a number with its unit and edits only the number", () => {
  types(raw`A \SI{5}{\meter\per\second} wind`, "5", 1, "2", raw`A \SI{52}{\meter\per\second} wind`);
  expect(shown(raw`A \SI{5}{\meter\per\second} wind`)).toBe(`"A ""5"\u2009m/s" wind"`);
  // A unit or number form the reader does not know stays visibly unread.
  for (const call of [
    raw`\SI{5}{\kilo\meter}`,
    raw`\SI{1e5}{\meter}`,
    raw`\SI[per-mode=symbol]{5}{\meter}`,
  ])
    expect(shown(`A ${call} wind`), call).toContain("<");
  const { paper, view, session, source } = open(raw`A \SI{5}{\meter} wind`);
  const field = view.fields.findIndex((item) => item.text === "5");
  for (const text of ["5a", "5%", "5}"])
    expect(paper.replace(paper.revision, { block: 0, field, caret: 2 }, text)).toBe(false);
  expect(session.source()).toBe(source);
});
