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
  /** Each `\author` prints, or the class is unlisted. Elsewhere a second one replaces the first. */
  readonly repeatsAuthors: boolean;
  /** An unlisted class or a package may declare fields this table does not name. */
  readonly extensible: boolean;
  /** Lines `\maketitle` prints that no field edits: a title shown without them is incomplete. */
  readonly displayOnly: ReadonlySet<string>;
}

interface ClassFields {
  readonly titleBlock: string;
  readonly ownPlace?: string;
  readonly keywordEnvironments?: string;
  readonly repeatsAuthors?: true;
  readonly displayOnly?: string;
  /** The class loads authblk. */
  readonly authblk?: true;
}

const AMS: ClassFields = {
  repeatsAuthors: true,
  titleBlock: "address curraddr email urladdr dedicatory thanks subjclass",
  ownPlace: "keywords",
};
const REVTEX: ClassFields = {
  repeatsAuthors: true,
  // `\address` is REVTeX's older name for `\affiliation` (revtex4-1.cls 7498).
  titleBlock:
    "address affiliation altaffiliation noaffiliation collaboration email homepage thanks",
  ownPlace: "keywords",
};
const ELSEVIER: ClassFields = {
  repeatsAuthors: true,
  titleBlock: "address affiliation ead tnotetext cortext fntext",
  keywordEnvironments: "keyword",
};

/** Known journal classes; any other class has the standard `\title`, `\author` and `\date`. */
const CLASSES: Readonly<Record<string, ClassFields>> = {
  aastex: { titleBlock: "affil", ownPlace: "keywords" },
  aastex6: { repeatsAuthors: true, titleBlock: "affil", ownPlace: "keywords" },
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
    repeatsAuthors: true,
    titleBlock: "subtitle affiliation email orcid authornote thanks",
    ownPlace: "keywords ccsdesc",
  },
  llncs: { titleBlock: "subtitle institute email", ownPlace: "keywords" },
  svjour: { titleBlock: "subtitle institute email", ownPlace: "keywords" },
  svjour3: { titleBlock: "subtitle institute email", ownPlace: "keywords" },
  // These class files append or print each author and address in turn.
  iopart: { repeatsAuthors: true, titleBlock: "address ead" },
  blois: { repeatsAuthors: true, titleBlock: "address" },
  moriond: { repeatsAuthors: true, titleBlock: "address" },
  "ws-ijmpc": { repeatsAuthors: true, titleBlock: "address" },
  "ws-ijmpe": { repeatsAuthors: true, titleBlock: "address" },
  spie: { titleBlock: "", displayOnly: "authorinfo", authblk: true },
  wlscirep: { titleBlock: "", authblk: true },
  "sn-jnl": { repeatsAuthors: true, titleBlock: "affil email", ownPlace: "keywords" },
  IEEEtran: { titleBlock: "", keywordEnvironments: "IEEEkeywords" },
  // beamer.cls's \maketitle prints its title page (beamerbasetitle.sty).
  beamer: { titleBlock: "subtitle institute titlegraphic" },
};

const JHEP: ClassFields = {
  repeatsAuthors: true,
  titleBlock: "affiliation collaboration",
  ownPlace: "keywords",
  displayOnly: "subheader proceeding emailAdd abstract arxivnumber dedicated",
};

/** Packages that replace the title block, each read from its own `\maketitle`. */
const PACKAGES: Readonly<Record<string, ClassFields>> = {
  authblk: { titleBlock: "", authblk: true },
  jheppub: JHEP,
  jcappub: JHEP,
  // Proceedings of Science.
  pos: {
    repeatsAuthors: true,
    titleBlock: "affiliation",
    displayOnly: "subheader emailAdd abstract notes dedicated onbehalf FullConference",
  },
  // ICASSP prints `\name`, never `\author`.
  spconf: { titleBlock: "address", displayOnly: "name" },
};

const words = (text = "") => new Set(text.split(" ").filter(Boolean));

/** Every field command a class here declares: what the front-matter reader may draw by name. */
export const LATEX_FRONT_MATTER_FIELD_NAMES: ReadonlySet<string> = words(
  [
    "title author date affil",
    ...Object.values(CLASSES).map((row) => `${row.titleBlock} ${row.ownPlace ?? ""}`),
  ].join(" "),
);

/** Classes with no title field but the title, the author and the date. */
const STANDARD = words("article report book letter memoir scrartcl scrreprt scrbook scrlttr2");

const cache = new Map<string, LatexFrontMatterFields>();

/** The fields of the class `source` (a preamble, or a whole document) loads. */
export function latexFrontMatterFields(source: string): LatexFrontMatterFields {
  const known = cache.get(source);
  if (known) return known;
  const masked = maskLatexSource(source, { literals: true });
  const documentClass =
    /\\documentclass(?![A-Za-z@])\s*(?:\[[^\]]*\]\s*)?\{\s*([^{}\s]+)\s*\}/u.exec(masked)?.[1];
  const packages = loadedPackages(masked);
  const listed = !!documentClass && Object.hasOwn(CLASSES, documentClass);
  const standard = !documentClass || STANDARD.has(documentClass);
  const rows = [
    ...(listed ? [CLASSES[documentClass]!] : []),
    ...packages.flatMap((name) => (Object.hasOwn(PACKAGES, name) ? [PACKAGES[name]!] : [])),
  ];
  const named = (key: "titleBlock" | "ownPlace" | "keywordEnvironments" | "displayOnly") =>
    rows.map((row) => row[key] ?? "").join(" ");
  const authblk = rows.some((row) => row.authblk);
  const fields: LatexFrontMatterFields = {
    documentClass: documentClass ?? "",
    titleBlock: words(`title author date ${named("titleBlock")} ${authblk ? "affil" : ""}`),
    ownPlace: words(named("ownPlace")),
    keywordEnvironments: words(named("keywordEnvironments")),
    literalLabels: authblk,
    repeatsAuthors: (!listed && !standard) || authblk || rows.some((row) => row.repeatsAuthors),
    extensible: !standard || packages.length > 0,
    displayOnly: words(named("displayOnly")),
  };
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  cache.set(source, fields);
  return fields;
}

/** The packages masked source loads, by name. */
function loadedPackages(masked: string): string[] {
  const names: string[] = [];
  for (const match of masked.matchAll(/\\(?:usepackage|RequirePackage)(?![A-Za-z@])\s*/gu)) {
    let at = match.index + match[0].length;
    if (masked[at] === "[") at = latexSourceArgument(masked, at, "[", "]")?.end ?? at;
    const list = latexSourceArgument(masked, at)?.value ?? "";
    names.push(...list.split(",").map((name) => name.trim()));
  }
  return names;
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
