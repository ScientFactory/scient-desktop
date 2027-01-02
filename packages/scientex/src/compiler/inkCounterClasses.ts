/** How document classes number. Each rule was read from the class file. */
import { LATEX_HEADING_COMMANDS } from "../latexHeadingSource";
import { latexSourceArgument, latexSourceCommands } from "../latexSourceSyntax";

/** A counter's printed form, or how the class computes it from where the document stands. */
export type NumberFormat =
  | string
  | ((at: {
      readonly value: (name: string) => number | undefined;
      /** Outside `\frontmatter` and `\backmatter`. */
      readonly main: boolean;
    }) => string | undefined);
type Formats = Readonly<Record<string, NumberFormat>>;

/** Sectioning commands by level. `\part` stands beside `\chapter` or above it. */
export const HEADING_LEVELS: ReadonlyMap<string, number> = new Map([
  ["part", -1],
  ...LATEX_HEADING_COMMANDS.map((name, level) => [name, level] as const),
]);

export interface ClassNumbering {
  /** Whether the class has chapters, which then carry the appendix letters. */
  readonly chapters: boolean;
  readonly formats: Formats;
  /** What `\ref` prints before a number, kept by the class in `\p@subsection`. */
  readonly prefixes: Readonly<Record<string, string>>;
  /** What a heading prints, where the class does not use the counter's own format. */
  readonly headings: Readonly<Record<string, string>>;
  /** The deepest level that takes a number. */
  readonly depth: number;
  /** The counter that restarts equations. */
  readonly equationWithin?: string | undefined;
  /** Which headings `\frontmatter` leaves unnumbered, if the class says. */
  readonly matter?: "chapters" | "all" | "none" | undefined;
  readonly appendix?:
    | {
        readonly formats: Formats;
        /** Equations restart where the appendix starts, in each of its sections, or both. */
        readonly restarts?: boolean;
        readonly equationWithin?: string;
        /** The document's own equation format outlives `\appendix`. */
        readonly keepsOwn?: boolean;
      }
    | undefined;
  /** `\appendix` opens one appendix that takes the number itself, and `\appendices` several. */
  readonly single?: Formats | undefined;
}
type Rules = Partial<Omit<ClassNumbering, "chapters">>;

const STANDARD: Formats = {
  part: "\\Roman{part}",
  chapter: "\\arabic{chapter}",
  section: "\\arabic{section}",
  subsection: "\\thesection.\\arabic{subsection}",
  subsubsection: "\\thesubsection.\\arabic{subsubsection}",
  paragraph: "\\thesubsubsection.\\arabic{paragraph}",
  subparagraph: "\\theparagraph.\\arabic{subparagraph}",
  equation: "\\arabic{equation}",
};

/** An equation number that prints its chapter or section only once there is one. */
const equationAfter =
  (parent: string): NumberFormat =>
  ({ value }) => {
    const before = value(parent);
    return before === undefined
      ? undefined
      : (before > 0 ? `\\the${parent}.` : "") + "\\arabic{equation}";
  };
const CHAPTERS: Rules = {
  formats: { section: "\\thechapter.\\arabic{section}", equation: equationAfter("chapter") },
  depth: 2,
  equationWithin: "chapter",
};
const BOOK: Rules = { ...CHAPTERS, matter: "chapters" };
/** KOMA-Script leaves the chapter out of front matter numbers, and prints it even when zero. */
const komaNumber =
  (counter: string): NumberFormat =>
  ({ main }) =>
    (main ? "\\thechapter." : "") + `\\arabic{${counter}}`;
const KOMA: Rules = {
  ...BOOK,
  formats: { section: komaNumber("section"), equation: komaNumber("equation") },
};

const ALPH_SECTION = "\\Alph{section}";
const IEEE: Rules = {
  formats: {
    section: "\\Roman{section}",
    subsection: "\\thesection-\\Alph{subsection}",
    subsubsection: "\\thesubsection\\arabic{subsubsection}",
    paragraph: "\\thesubsubsection\\alph{paragraph}",
    statementsection: "\\arabic{section}",
  },
  headings: {
    subsection: "\\Alph{subsection}",
    subsubsection: "\\arabic{subsubsection}",
    paragraph: "\\alph{paragraph}",
  },
  depth: 4,
  appendix: { formats: { statementsection: ALPH_SECTION } },
  single: {
    section: ALPH_SECTION,
    subsection: "\\Alph{subsection}",
    statementsection: ALPH_SECTION,
  },
};
const REVTEX: Rules = {
  formats: {
    section: "\\Roman{section}",
    subsection: "\\Alph{subsection}",
    subsubsection: "\\arabic{subsubsection}",
    paragraph: "\\alph{paragraph}",
    subparagraph: "\\arabic{subparagraph}",
  },
  prefixes: {
    subsection: "\\thesection\\,",
    subsubsection: "\\thesection\\,\\thesubsection\\,",
    paragraph: "\\thesection\\,\\thesubsection\\,\\thesubsubsection\\,",
    subparagraph: "\\thesection\\,\\thesubsection\\,\\thesubsubsection\\,\\theparagraph\\,",
  },
  depth: 4,
  appendix: {
    formats: {
      subsection: "\\arabic{subsection}",
      subsubsection: "\\alph{subsubsection}",
      equation: "\\thesection\\arabic{equation}",
    },
    equationWithin: "section",
    keepsOwn: true,
  },
};
const letteredEquations = (
  separator: string,
  rest: Omit<NonNullable<ClassNumbering["appendix"]>, "formats">,
  formats: Formats = {},
): Rules => ({
  appendix: {
    formats: { equation: `${ALPH_SECTION}${separator}\\arabic{equation}`, ...formats },
    ...rest,
  },
});

/** The rules for a class, given its options. A class without a row numbers as `article` does. */
const CLASSES: readonly (readonly [RegExp, (options: ReadonlySet<string>) => Rules])[] = [
  [/^(?:book|extbook)$/u, () => BOOK],
  [/^(?:report|extreport)$/u, () => CHAPTERS],
  [/^scrbook$/u, () => KOMA],
  [/^scrreprt$/u, () => ({ ...KOMA, matter: undefined })],
  [
    /^memoir$/u,
    (options) => ({
      ...CHAPTERS,
      depth: 1,
      matter: "all",
      ...(options.has("article")
        ? { formats: { section: CHAPTERS.formats!.section! }, equationWithin: undefined }
        : {}),
    }),
  ],
  [/^amsbook$/u, () => ({ formats: { part: "\\arabic{part}" }, matter: "none" })],
  [/^ams(?:art|proc)$/u, () => ({ formats: { part: "\\arabic{part}" } })],
  [/^tufte-handout$/u, () => ({ depth: -1 })],
  [/^tufte-book$/u, () => ({ ...BOOK, depth: -1 })],
  [
    /^revtex4(?:-\d)?$/u,
    (options) => ({
      ...REVTEX,
      ...(options.has("secnumarabic")
        ? { formats: { section: REVTEX.formats!.section! }, prefixes: {} }
        : {}),
      ...(options.has("prl") ? { depth: -1 } : {}),
      ...(options.has("eqsecnum") ? { equationWithin: "section" } : {}),
    }),
  ],
  [
    /^IEEEtran$/iu,
    (options) => {
      // IEEEtran's Computer Society papers number sections in plain digits.
      const plain = options.has("compsoc");
      return {
        ...IEEE,
        ...(plain ? { formats: {}, headings: {} } : {}),
        ...(options.has("technote") || (plain && options.has("conference")) ? { depth: 3 } : {}),
      };
    },
  ],
  [
    /^ieee(?:conf|color)$/u,
    () => ({
      ...IEEE,
      formats: { ...IEEE.formats, subsubsection: "\\thesubsection.\\arabic{subsubsection}" },
      appendix: { formats: { section: "\\Roman{section}", statementsection: "\\Roman{section}" } },
      single: { section: "", subsection: "\\Alph{subsection}", statementsection: "" },
    }),
  ],
  [
    /^(?:elsarticle|iopart)$/u,
    () =>
      letteredEquations(
        ".",
        { restarts: true, equationWithin: "section" },
        { section: `Appendix ${ALPH_SECTION}` },
      ),
  ],
  [/^aa$/u, () => letteredEquations(".", { equationWithin: "section" })],
  [/^aastex$/u, () => letteredEquations("", { restarts: true, equationWithin: "section" })],
  [/^(?:aastex\d+|emulateapj|sn-jnl)$/u, () => letteredEquations("", { restarts: true })],
  [
    /^mnras$/u,
    () => ({
      depth: 4,
      ...letteredEquations(
        "",
        { restarts: true, equationWithin: "section" },
        { subsection: "\\thesection\\arabic{subsection}" },
      ),
    }),
  ],
  [
    /^PoS$/u,
    () => ({ formats: { equation: equationAfter("section") }, equationWithin: "section" }),
  ],
  [/^llncs$/u, () => ({ depth: 2 })],
  [/^acmart$/u, (options) => (options.has("sigchi") ? { depth: 1 } : {})],
];

/** Local classes contribute their certain loads to the assembled preamble.
 * Prefer a class's own rules, then follow literal base classes in load order.
 * A command in a macro body or an option list does not select a class. */
export function declaredClass(source: string) {
  const declared = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/u.exec(source);
  let name = declared?.[2]?.trim() ?? "";
  let options = declared?.[1] ?? "";
  if (declared && source.includes("\\LoadClass")) {
    const start = declared.index + declared[0].length;
    for (const command of latexSourceCommands(source)) {
      if (command.from < start || command.depth !== 0) continue;
      if (command.name !== "LoadClass" && command.name !== "LoadClassWithOptions") continue;
      if (name === "article" || CLASSES.some(([pattern]) => pattern.test(name))) break;
      const args = latexSourceArgument(source, command.to, "[", "]");
      const base = latexSourceArgument(source, args?.end ?? command.to)?.value.trim();
      if (!base || /[\\{}#,]/u.test(base)) break;
      name = base;
      if (command.name === "LoadClass") options = args?.value ?? "";
    }
  }
  return { name, options: new Set(options.split(",").map((option) => option.trim())) };
}

/** What a class defines that bears on numbers, in LaTeX. */
export function classDefinitions(documentClass: string): string {
  // Frontiers' template writes its keywords as a `\section` inside the abstract.
  return /^frontiers/iu.test(documentClass)
    ? "\\newenvironment{abstract}{\\renewcommand{\\section}[1]{}}{}"
    : "";
}

/** How a class numbers, with what it leaves unsaid filled in from `article`. */
export function classNumbering(
  documentClass: string,
  options: ReadonlySet<string>,
  /** Whether the document itself uses `\chapter`. */
  chapterHeadings: boolean,
): ClassNumbering {
  const rules = CLASSES.find(([name]) => name.test(documentClass))?.[1](options) ?? {};
  return {
    depth: 3,
    prefixes: {},
    headings: {},
    ...rules,
    chapters: chapterHeadings || rules.equationWithin === "chapter" || documentClass === "memoir",
    formats: {
      ...STANDARD,
      ...(options.has("eqsecnum") && documentClass.startsWith("revtex4")
        ? { equation: "\\arabic{section}.\\arabic{equation}" }
        : {}),
      ...rules.formats,
    },
  };
}
