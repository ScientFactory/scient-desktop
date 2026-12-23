import { latexSourceArgument, maskLatexSource } from "./latexSourceSyntax";

/**
 * The front-matter fields a document's class declares: the only class knowledge Visual has
 * about a title block. Visual draws what the document declares, never what a class would
 * typeset from it, so this names fields and says nothing about marks, order or hiding.
 */
export interface LatexFrontMatterFields {
  readonly documentClass: string;
  /** Declarations drawn in the title block: the title, the authors and their lines. */
  readonly titleBlock: ReadonlySet<string>;
  /** Declarations drawn where they stand in the body, or in the title block from the preamble. */
  readonly ownPlace: ReadonlySet<string>;
  /** Keyword environments, drawn where they stand. */
  readonly keywordEnvironments: ReadonlySet<string>;
  /** authblk: `\author[…]` and `\affil[…]` print their label as written, as a superscript. */
  readonly literalLabels: boolean;
}

interface ClassFields {
  readonly titleBlock: string;
  readonly ownPlace?: string;
  readonly keywordEnvironments?: string;
}

const AMS: ClassFields = {
  titleBlock: "address curraddr email urladdr dedicatory thanks subjclass",
  ownPlace: "keywords",
};
const REVTEX: ClassFields = {
  titleBlock: "affiliation altaffiliation noaffiliation collaboration email homepage thanks",
  ownPlace: "keywords",
};
const ELSEVIER: ClassFields = {
  titleBlock: "address affiliation ead tnotetext cortext fntext",
  keywordEnvironments: "keyword",
};

/** Known journal classes; any other class has the standard `\title`, `\author` and `\date`. */
const CLASSES: Readonly<Record<string, ClassFields>> = {
  aastex: { titleBlock: "affil", ownPlace: "keywords" },
  aastex6: { titleBlock: "affil", ownPlace: "keywords" },
  amsart: AMS,
  amsproc: AMS,
  amsbook: AMS,
  revtex4: REVTEX,
  "revtex4-1": REVTEX,
  "revtex4-2": REVTEX,
  elsarticle: ELSEVIER,
  "cas-sc": ELSEVIER,
  "cas-dc": ELSEVIER,
  acmart: {
    titleBlock: "subtitle affiliation email orcid authornote thanks",
    ownPlace: "keywords ccsdesc",
  },
  llncs: { titleBlock: "subtitle institute email", ownPlace: "keywords" },
  svjour3: { titleBlock: "subtitle institute email", ownPlace: "keywords" },
  "sn-jnl": { titleBlock: "affil email", ownPlace: "keywords" },
  IEEEtran: { titleBlock: "", keywordEnvironments: "IEEEkeywords" },
  // beamer.cls's \maketitle prints its title page (beamerbasetitle.sty).
  beamer: { titleBlock: "subtitle institute titlegraphic" },
};

const words = (text = "") => new Set(text.split(" ").filter(Boolean));

/** Every field command a class here declares: what the front-matter reader may draw by name. */
export const LATEX_FRONT_MATTER_FIELD_NAMES: ReadonlySet<string> = words(
  [
    "title author date affil",
    ...Object.values(CLASSES).map((row) => `${row.titleBlock} ${row.ownPlace ?? ""}`),
  ].join(" "),
);

const cache = new Map<string, LatexFrontMatterFields>();

/** The fields of the class `source` (a preamble, or a whole document) loads. */
export function latexFrontMatterFields(source: string): LatexFrontMatterFields {
  const known = cache.get(source);
  if (known) return known;
  const masked = maskLatexSource(source, { literals: true });
  const documentClass =
    /\\documentclass(?![A-Za-z@])\s*(?:\[[^\]]*\]\s*)?\{\s*([^{}\s]+)\s*\}/u.exec(masked)?.[1];
  const row =
    documentClass && Object.hasOwn(CLASSES, documentClass) ? CLASSES[documentClass] : null;
  const authblk = usesAuthblk(masked);
  const fields: LatexFrontMatterFields = {
    documentClass: documentClass ?? "",
    titleBlock: words(`title author date ${row?.titleBlock ?? ""} ${authblk ? "affil" : ""}`),
    ownPlace: words(row?.ownPlace),
    keywordEnvironments: words(row?.keywordEnvironments),
    literalLabels: authblk,
  };
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  cache.set(source, fields);
  return fields;
}

/** Whether masked source loads the authblk package. */
function usesAuthblk(masked: string): boolean {
  for (const match of masked.matchAll(/\\(?:usepackage|RequirePackage)(?![A-Za-z@])\s*/gu)) {
    let at = match.index + match[0].length;
    if (masked[at] === "[") at = latexSourceArgument(masked, at, "[", "]")?.end ?? at;
    const names = latexSourceArgument(masked, at)?.value ?? "";
    if (names.split(",").some((name) => name.trim() === "authblk")) return true;
  }
  return false;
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
