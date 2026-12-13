import { latexPreambleDefinedNames } from "./latexCommandSignatures";
import { latexSourceArgument, maskLatexSource } from "./latexSourceSyntax";

/**
 * A journal class's title-block layout, as its class file (revtex4-2, elsarticle, acmart,
 * llncs, IEEEtran) sets it for the options in use. An unread class, option, setting or
 * definition leaves `verified` false, and the block locked.
 */
export interface LatexFrontMatterLayout {
  readonly documentClass: string;
  /** The class, every option and every setting that changes the title block were read. */
  readonly verified: boolean;
  /** The class hides who wrote the paper (acmart `anonymous`, elsarticle `doubleblind`). */
  readonly anonymous: boolean;
  /** Declarations the class prints elsewhere (footnotes, the end of the paper) or never. */
  readonly elsewhere: ReadonlySet<string>;
  /** Whether a `\keywords` declaration prints at all. */
  readonly keywords: boolean;
  /** Whether acmart's CCS concepts print. */
  readonly concepts: boolean;
  /** Whether `\date` prints in the title block. */
  readonly date: boolean;
  /** An abstract declared before `\maketitle` prints after the authors. */
  readonly abstractInTitle: boolean;
  /** Affiliation marks print as letters in the order affiliations are declared. */
  readonly letterMarks: boolean;
  /** All authors print first, then all addresses (elsarticle). */
  readonly authorsFirst: boolean;
  /** Authors that share an affiliation print together, under one copy of it (REVTeX). */
  readonly groupedAffiliations: boolean;
  /** The title block spans both columns of a two-column page. */
  readonly fullWidth: boolean;
}

/** Article's own options (classes.dtx); classes that pass options on to article. */
const ARTICLE_OPTIONS = [
  "a4paper",
  "a5paper",
  "b5paper",
  "letterpaper",
  "legalpaper",
  "executivepaper",
  "landscape",
  "10pt",
  "11pt",
  "12pt",
  "oneside",
  "twoside",
  "draft",
  "final",
  "titlepage",
  "notitlepage",
  "onecolumn",
  "twocolumn",
  "leqno",
  "fleqn",
  "openbib",
];

interface ClassRules {
  /** Options the class file declares. */
  readonly options: readonly string[];
  /** The class ignores any other option (`\OptionNotUsed`, or passed to article, which does). */
  readonly ignoresOthers: boolean;
  readonly layout: (options: ReadonlySet<string>) => Omit<
    LatexFrontMatterLayout,
    "documentClass" | "verified" | "anonymous" | "concepts"
  > & {
    readonly anonymous?: boolean;
    readonly verified?: boolean;
  };
}

const FOOTNOTES = ["thanks", "email", "homepage", "altaffiliation"];

const CLASSES: Record<string, ClassRules> = {
  // revtex4-2.dtx 1970 and ltxfront.dtx 980: other options are not used.
  "revtex4-2": {
    options: [
      ...ARTICLE_OPTIONS,
      ..."aps aip osa osameet opex tops josa pra prb prc prd pre prl prab prper rmp prx prapplied prmaterials prfluids physrev".split(
        " ",
      ),
      ..."checkin preprint reprint manuscript showpacs noshowpacs showkeys noshowkeys balancelastpage nobalancelastpage nopreprintnumbers preprintnumbers hyperref a4paper bibnotes nobibnotes footinbib nofootinbib altaffilletter altaffilsymbol superbib citeautoscript longbibliography nolongbibliography eprint noeprint author-year numerical galley raggedbottom flushbottom tightenlines lengthcheck eqsecnum secnumarabic floats endfloats endfloats* amsfonts noamsfonts amssymb noamssymb amsmath noamsmath byrevtex floatfix nofloatfix ltxgridinfo outputdebug raggedfooter noraggedfooter frontmatterverbose linenumbers nomerge hypertext".split(
        " ",
      ),
      ..."groupedaddress unsortedaddress runinaddress superscriptaddress".split(" "),
    ],
    ignoresOthers: true,
    layout: (options) => ({
      // Only the default grouped style is drawn; the others reorder authors and marks.
      verified: !["unsortedaddress", "runinaddress", "superscriptaddress"].some((option) =>
        options.has(option),
      ),
      // ltxfront.dtx 660-690: these print as footnotes to the author.
      elsewhere: new Set(FOOTNOTES),
      // revtex4-2.dtx 872-879: keywords print only with an explicit showkeys.
      keywords: lastOf(options, ["showkeys", "noshowkeys"]) === "showkeys",
      date: true,
      abstractInTitle: true,
      letterMarks: false,
      authorsFirst: false,
      groupedAffiliations: true,
      fullWidth: true,
    }),
  },
  // elsarticle.dtx 136-178: other options go to article.
  elsarticle: {
    options: [
      ...ARTICLE_OPTIONS,
      ..."preprint nopreprintline review authoryear number numbers nonatbib longtitle 5p 3p 1p times endfloat endfloats numafflabel lefttitle centertitle reversenotenum doubleblind".split(
        " ",
      ),
    ],
    ignoresOthers: true,
    layout: (options) => ({
      // elsarticle.dtx 835-880: doubleblind prints no authors, addresses or notes.
      anonymous: options.has("doubleblind"),
      // `numafflabel` numbers the marks instead; not drawn.
      verified: !options.has("numafflabel"),
      // elsarticle.dtx 831-848: emails, URLs and notes are first-page footnotes.
      elsewhere: new Set(["ead", "tnotetext", "cortext", "fntext", "thanks"]),
      keywords: true,
      date: false,
      abstractInTitle: true,
      // elsarticle.dtx 321-337 and 731-736: marks are letters in address order.
      letterMarks: true,
      authorsFirst: true,
      groupedAffiliations: false,
      // elsarticle.dtx 1053-1058: the title spans the columns.
      fullWidth: true,
    }),
  },
  // acmart.dtx 2610-2876: other options go to amsart, which Visual has not read.
  acmart: {
    options: [
      ..."manuscript acmsmall acmlarge acmtog sigconf siggraph sigplan sigchi sigchi-a acmengage acmcp".split(
        " ",
      ),
      ..."8pt 9pt 10pt 11pt 12pt draft".split(" "),
      ..."screen urlbreakonhyphens acmthm review authorversion nonacm balance pbalance natbib anonymous timestamp authordraft"
        .split(" ")
        .flatMap((name) => [name, `${name}=true`, `${name}=false`]),
    ],
    ignoresOthers: false,
    layout: (options) => ({
      anonymous: options.has("anonymous") || options.has("anonymous=true"),
      // acmart prints `\thanks` as a footnote.
      elsewhere: new Set(["thanks"]),
      // acmart.dtx 6773-6779: no keywords in the acmcp format.
      keywords: !options.has("acmcp"),
      date: false,
      abstractInTitle: true,
      letterMarks: false,
      authorsFirst: false,
      groupedAffiliations: false,
      fullWidth: true,
    }),
  },
  // llncs.cls: other options go to article.
  llncs: {
    options: [
      ...ARTICLE_OPTIONS,
      ..."envcountreset citeauthoryear oribibl orivec envcountsame envcountsect runningheads openbib".split(
        " ",
      ),
    ],
    ignoresOthers: true,
    layout: () => ({
      elsewhere: new Set(),
      keywords: true,
      // llncs.cls 1006-1038: the title block has no date.
      date: false,
      abstractInTitle: false,
      letterMarks: false,
      authorsFirst: false,
      groupedAffiliations: false,
      fullWidth: true,
    }),
  },
  // IEEEtran.cls declares no catch-all: other options are unused.
  IEEEtran: {
    options:
      "9pt 10pt 11pt 12pt letterpaper a4paper cspaper oneside twoside onecolumn twocolumn draft draftcls draftclsnofoot final journal conference technote peerreview peerreviewca nofonttune captionsoff comsoc compsoc transmag romanappendices".split(
        " ",
      ),
    ignoresOthers: true,
    layout: () => ({
      elsewhere: new Set(),
      keywords: true,
      // IEEEtran prints the date only in draft footers.
      date: false,
      abstractInTitle: false,
      letterMarks: false,
      authorsFirst: false,
      groupedAffiliations: false,
      fullWidth: true,
    }),
  },
};

/** Journal classes Visual has not read: their title block is drawn locked. */
const UNREAD_JOURNAL_CLASS =
  /^(?:amsart|amsproc|amsbook|cas-sc|cas-dc|svjour3|sn-jnl|revtex4|revtex4-1|aa|mnras|aastex\d*|IEEEconf|sigplanconf|acmsmall|acm_proc_article-sp)$/u;

/** Commands that make a title block: a document that defines one has its own layout. */
const TITLE_BLOCK_DEFINITIONS =
  /^(?:maketitle|@maketitle|title|author|date|address|affiliation|affil|email|ead|thanks|keywords|ccsdesc|institute|and|frontmatter|endfrontmatter|settopmatter|tnotetext|cortext|fntext)$/u;

function lastOf(options: ReadonlySet<string>, names: readonly string[]): string | undefined {
  return [...options].filter((option) => names.includes(option)).at(-1);
}

const cache = new Map<string, LatexFrontMatterLayout | null>();

/**
 * The title-block layout of the journal class `source` (a preamble, or a whole document)
 * loads, or null for a class that is not a journal class.
 */
export function latexFrontMatterLayout(source: string): LatexFrontMatterLayout | null {
  const known = cache.get(source);
  if (known !== undefined) return known;
  const layout = readLayout(source);
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  cache.set(source, layout);
  return layout;
}

function readLayout(source: string): LatexFrontMatterLayout | null {
  const masked = maskLatexSource(source, { literals: true });
  const declaration = /\\documentclass(?![A-Za-z@])\s*/u.exec(masked);
  if (!declaration) return null;
  let at = declaration.index + declaration[0].length;
  let optionText = "";
  if (masked[at] === "[") {
    const option = latexSourceArgument(masked, at, "[", "]");
    if (!option) return null;
    optionText = option.value;
    at = option.end;
    while (/\s/u.test(masked[at] ?? "")) at++;
  }
  const name = latexSourceArgument(masked, at)?.value.trim();
  if (!name) return null;
  const rules = Object.hasOwn(CLASSES, name) ? CLASSES[name] : undefined;
  if (!rules) {
    if (!UNREAD_JOURNAL_CLASS.test(name)) return null;
    // The AMS classes print addresses and emails at the end of the paper and notes as
    // footnotes (AMS class implementation, p. 21): never title lines, even locked ones.
    return /^ams/u.test(name)
      ? {
          ...unread(name),
          elsewhere: new Set(["address", "curraddr", "email", "urladdr", "thanks"]),
        }
      : unread(name);
  }
  const options = new Set(
    optionText
      .split(",")
      .map((option) => option.replace(/\s+/gu, ""))
      .filter(Boolean),
  );
  const layout = rules.layout(options);
  const optionsRead =
    rules.ignoresOthers ||
    [...options].every(
      (option) => rules.options.includes(option) || option.startsWith("language="),
    );
  const topmatter = acmTopmatter(masked);
  const defined = [...latexPreambleDefinedNames(masked)].some((command) =>
    TITLE_BLOCK_DEFINITIONS.test(command),
  );
  return {
    documentClass: name,
    ...layout,
    anonymous: layout.anonymous ?? false,
    concepts: topmatter.printccs,
    verified:
      (layout.verified ?? true) && optionsRead && !defined && (name !== "acmart" || topmatter.read),
  };
}

function unread(documentClass: string): LatexFrontMatterLayout {
  return {
    documentClass,
    verified: false,
    anonymous: false,
    elsewhere: new Set(),
    keywords: false,
    concepts: false,
    date: false,
    abstractInTitle: false,
    letterMarks: false,
    authorsFirst: false,
    groupedAffiliations: false,
    fullWidth: false,
  };
}

/** acmart's `\settopmatter` keys (acmart.dtx 5821-5894): printccs defaults to true. */
function acmTopmatter(masked: string): { read: boolean; used: boolean; printccs: boolean } {
  let printccs = true;
  let read = true;
  let used = false;
  for (const match of masked.matchAll(/\\settopmatter(?![A-Za-z@])\s*/gu)) {
    used = true;
    const argument = latexSourceArgument(masked, match.index + match[0].length);
    if (!argument) {
      read = false;
      continue;
    }
    for (const part of argument.value.split(",")) {
      const [key, value = "true"] = part.split("=").map((piece) => piece.trim());
      if (!key) continue;
      if (!["printccs", "printacmref", "printfolios", "authorsperrow"].includes(key)) read = false;
      else if (key === "printccs") {
        if (value === "true") printccs = true;
        else if (value === "false") printccs = false;
        else read = false;
      }
    }
  }
  return { read, used, printccs };
}

/**
 * Columns the class sets for the options in use, from its class file: IEEEtran is two-column
 * unless `onecolumn` (IEEEtran.cls 374); elsarticle's `5p` is two-column and `1p` one
 * (elsarticle.dtx 147-152); otherwise an explicit `twocolumn`.
 */
export function latexClassColumns(source: string): 1 | 2 {
  const masked = maskLatexSource(source, { literals: true });
  const declaration = /\\documentclass(?![A-Za-z@])\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/u.exec(
    masked,
  );
  const options = (declaration?.[1] ?? "").split(",").map((option) => option.trim());
  const name = declaration?.[2]?.trim();
  if (name === "IEEEtran")
    return options.some((option) => ["onecolumn", "peerreview", "peerreviewca"].includes(option))
      ? 1
      : 2;
  if (name === "elsarticle" && options.includes("1p")) return 1;
  if (name === "elsarticle" && options.includes("5p")) return 2;
  return options.includes("twocolumn") ? 2 : 1;
}
