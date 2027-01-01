import type { JSONContent } from "./nodes";
import {
  latexSourceArgument,
  latexSourceCommands,
  latexSpacesEnd as skipSpaces,
  maskLatexSource,
} from "./latexSourceSyntax";
import {
  latexInnerOrigins,
  latexSlicedOrigins,
  latexWithInnerOrigins,
  type LatexBlockOrigins,
} from "./latexBlockOrigins";
import { latexColorMarkSource, latexInlineColor } from "./latexColorBoxes";

/**
 * Beamer slides in Visual. A frame opens as a slide container whose title arguments and body are
 * separate source slots: an edit patches only the slot it changed, so the frame's options,
 * overlay specifications, comments and spacing keep their bytes. Overlay commands are locked
 * atoms or wrappers that retain their exact source; set-up commands stay locked pieces.
 */

/** Container layouts this module projects and patches. */
const LATEX_SLIDE_LAYOUTS = [
  "slide",
  "slideTitle",
  "slideColumns",
  "slideColumn",
  "slideBlock",
  "slideNote",
  "slideOverlay",
] as const;

export function isLatexSlideLayout(kind: unknown): boolean {
  return LATEX_SLIDE_LAYOUTS.some((layout) => layout === kind);
}

/** The inline atom name for locked overlay commands (`\pause`, `\onslide<2->`, `\alt`). */
export const LATEX_BEAMER_ATOM = "beamer-overlay";
/** An inline atom holding exact source Visual shows but never writes into. */
export const LATEX_SOURCE_PIECE = "source";
/** The inline mark for `\alert`, `\structure` and overlay wrappers such as `\only<2>{…}`. */
export const LATEX_BEAMER_MARK = "latexBeamer";

/** How a project-defined environment opens a frame: which of its parameters are the titles. */
export interface LatexFrameWrapper {
  readonly parameters: number;
  readonly optional: boolean;
  readonly title: number | null;
  readonly subtitle: number | null;
  /** The frame options the definition gives, such as `t`. */
  readonly options?: readonly string[];
  /** The overlay specification the definition gives, such as `<article>`. */
  readonly spec?: string;
  /** The optional parameter's default, printed when a use leaves it out. */
  readonly fallback?: string;
}

export const TITLE_FIELDS = ["title", "subtitle", "author", "institute", "date"] as const;
export type LatexBeamerTitlePage = Readonly<Record<(typeof TITLE_FIELDS)[number], string>>;

export interface LatexBeamerSetup {
  readonly appearance?: ReturnType<typeof slideAppearance>;
  /** The class is beamer (or the source uses frames): blocks, notes and set-up pieces open too. */
  readonly enabled: boolean;
  /** CSS aspect ratio of a slide card. */
  readonly aspect: string;
  readonly poster: boolean;
  /** Frames start at the top unless they say otherwise (class option `t`). */
  readonly top: boolean;
  /** The mode TeX prints: `beamer`, `handout` or `trans` for the class, `article` otherwise. */
  readonly mode: string;
  /** `frame` and plain wrappers around it. */
  readonly frames: ReadonlyMap<string, LatexFrameWrapper | null>;
  /** Null when Visual cannot tell what the title page prints. */
  readonly titlePage: LatexBeamerTitlePage | null;
  readonly titleGraphic?: string;
  /** Text only, for custom pages delegating to named Beamer title components. */
  readonly titlePreview?: {
    readonly order: readonly (keyof LatexBeamerTitlePage)[];
    readonly values: LatexBeamerTitlePage;
  };
  /** Statement environments the class already defines. */
  readonly statements: ReadonlySet<string>;
  /** Beamer commands and environments the preamble defines again: they keep their own meaning. */
  readonly redefined: ReadonlySet<string>;
}

export interface LatexBeamerHooks {
  /** The nested source's blocks, projected with the enclosing document's setup. */
  readonly project: (source: string) => JSONContent[];
  /** Applies a nested block change to `source`; null refuses it. */
  readonly apply: (
    source: string,
    content: JSONContent[],
    origins: LatexBlockOrigins | null,
  ) => string | null;
  readonly parseInline: (source: string) => JSONContent[] | null;
  /** A narrow patch of inline `source` (projected as `previous`) to `next`; null refuses it. */
  readonly patchInline: (
    source: string,
    previous: JSONContent[],
    next: JSONContent[],
  ) => string | null;
  readonly signature: (node: JSONContent) => string;
}

/** Theorem-like environments the Beamer class declares unless given `notheorems` or `noamsthm`. */
const BEAMER_STATEMENTS = [
  "theorem",
  "corollary",
  "definition",
  "definitions",
  "example",
  "examples",
  "fact",
  "lemma",
  "problem",
  "solution",
];

/** Beamer's named ratios; any other `aspectratio=<digits>` is the leading digits to the last one. */
const ASPECT_RATIOS: Readonly<Record<string, string>> = {
  "2013": "20 / 13",
  "1610": "16 / 10",
  "169": "16 / 9",
  "149": "14 / 9",
  "141": "420.95 / 297.64",
  "54": "5 / 4",
  "43": "4 / 3",
  "32": "3 / 2",
};

function aspectRatio(value: string | undefined): string {
  if (!value) return "4 / 3";
  if (ASPECT_RATIOS[value]) return ASPECT_RATIOS[value];
  const width = Number(value.slice(0, -1)),
    height = Number(value.slice(-1));
  return width > 0 && height > 0 ? `${width} / ${height}` : "4 / 3";
}

/** A beamerposter page: landscape A0 unless the options say otherwise; `size=custom` sets both sides. */
function posterAspect(options: string): string {
  const value = (key: string) =>
    [...options.matchAll(new RegExp(`(?:^|,)\\s*${key}\\s*=\\s*([^,]*)`, "gu"))]
      .at(-1)?.[1]
      ?.trim();
  const width = Number(value("width")),
    height = Number(value("height"));
  if (value("size") === "custom" && width > 0 && height > 0) return `${width} / ${height}`;
  return value("orientation") === "portrait" ? "1 / 1.414" : "1.414 / 1";
}

const BLOCK_ENVIRONMENTS = new Set(["block", "alertblock", "exampleblock"]);

/** `overprint`, `onlyenv`, `uncoverenv` …: every step's content is shown, the opening kept. */
const OVERLAY_ENVIRONMENTS = new Set([
  "overprint",
  "onlyenv",
  "uncoverenv",
  "visibleenv",
  "invisibleenv",
  "actionenv",
]);

const WRAPPER_COMMANDS = new Set([
  "alert",
  "structure",
  "only",
  "uncover",
  "visible",
  "invisible",
  "onslide",
  "action",
]);

/** Beamer's own names Visual reads; a preamble that defines one again changes its meaning. */
const BEAMER_NAMES = new Set([
  "slide",
  "verse",
  "overlay",
  "centerslidestrue",
  "centerslidesfalse",
  "stepwise",
  "parstepwise",
  "step",
  "restep",
  "rebstep",
  "steponce",
  "switch",
  "reswitch",
  "liststepwise",
  "phantom",
  "vphantom",
  "hphantom",
  "lefteqn",
  "tikzpicture",
  "figure",
  "minipage",
  "center",
  "selectlanguage",
  "scalebox",
  "algorithm",
  "algorithmic",
  "bstep",
  "thebibliography",
  "bibitem",
  "newblock",
  "beamertemplatebookbibitems",
  "beamertemplatearticlebibitems",
  "frame",
  "frametitle",
  "framesubtitle",
  "note",
  ...BLOCK_ENVIRONMENTS,
  "columns",
  "column",
  ...OVERLAY_ENVIRONMENTS,
  ...WRAPPER_COMMANDS,
  "pause",
  "alt",
  "temporal",
  "item",
  "titlepage",
  "maketitle",
  "tableofcontents",
]);

/** Names any definition in `masked` gives a new meaning, macro bodies included. */
function redefinedNames(masked: string): Set<string> {
  const names = new Set<string>();
  const definitions =
    /\\(?:(?:re)?newcommand|providecommand|(?:New|Renew|Declare|Provide)DocumentCommand|def|gdef|edef|xdef|let|(?:re)?newenvironment|(?:New|Renew|Declare|Provide)DocumentEnvironment)(?![A-Za-z@])\*?\s*\{?\s*\\?([A-Za-z@]+)/gu;
  for (const match of masked.matchAll(definitions)) {
    const name = match[1]!;
    names.add(name);
    // `\let\endframe` redefines the environment's end.
    if (name.startsWith("end")) names.add(name.slice(3));
  }
  return new Set([...names].filter((name) => BEAMER_NAMES.has(name)));
}

/** Brace depth before each offset of masked source, escaped braces skipped. */
function braceDepths(masked: string): Int32Array {
  const depths = new Int32Array(masked.length + 1);
  let depth = 0;
  for (let at = 0; at < masked.length; at++) {
    depths[at] = depth;
    const ch = masked[at];
    if (ch === "\\") {
      depths[++at] = depth;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
  }
  depths[masked.length] = depth;
  return depths;
}

/**
 * The value the last top-level `\name{…}` declares, or null when Visual cannot tell: a declaration
 * inside a group or a definition may or may not run, and a redefinition changes what it means.
 */
function declarationValue(
  source: string,
  masked: string,
  name: string,
  depths: Int32Array,
): string | null {
  if (new RegExp(`\\\\(?:let|[egx]?def)\\s*\\\\${name}(?![A-Za-z@])`, "u").test(masked))
    return null;
  const pattern = new RegExp(`\\\\${name}(?![A-Za-z@])`, "gu");
  let value = "";
  for (const match of masked.matchAll(pattern)) {
    if (depths[match.index]! > 0) return null;
    let at = match.index + match[0].length;
    const short = /^\s*\[/u.test(masked.slice(at))
      ? latexSourceArgument(source, at, "[", "]")
      : null;
    if (short) at = short.end;
    const argument = latexSourceArgument(source, at);
    if (argument) value = argument.value;
  }
  return value;
}

/** A preamble whose title page Visual cannot draw: its own template, or Beamer's fields defined again. */
const TITLE_PAGE_TEMPLATE =
  /\\(?:(?:set|def|add)beamertemplate\*?\s*\{\s*title page\s*\}|(?:(?:re)?newcommand|providecommand|let|[egx]?def)\*?\s*\{?\s*\\insert(?:short)?(?:title|subtitle|author|institute|date)(?![A-Za-z@]))/u;

function titleTemplateOrder(masked: string, depths: Int32Array) {
  const [definition, other] = masked.matchAll(new RegExp(TITLE_PAGE_TEMPLATE, "gu"));
  if (
    !definition ||
    other ||
    depths[definition.index] !== 0 ||
    !definition[0].startsWith("\\setbeamertemplate")
  )
    return;
  const body = latexSourceArgument(masked, definition.index + definition[0].length)?.value;
  if (
    !body ||
    /\\(?:[egx]?def|let|(?:re)?newcommand|(?:set|add|def)beamertemplate|only|alt|if(?:false|true))\b/u.test(
      body,
    )
  )
    return;
  const order: (keyof LatexBeamerTitlePage)[] = [];
  for (const match of body.matchAll(/\\usebeamertemplate\*{0,3}\s*\{\s*(\w+)\s*\}/gu)) {
    const name = TITLE_FIELDS.find((field) => field === match[1]);
    if (!name) continue;
    if (order.includes(name)) return;
    order.push(name);
  }
  return order.includes("title") ? order : undefined;
}

function skipBlanks(source: string, at: number, to = source.length): number {
  while (at < to && /[\t ]/u.test(source[at]!)) at++;
  return at;
}

/** Spaces, line ends and comments, blank lines included. */
function skipTrivia(source: string, at: number, to = source.length): number {
  for (;;) {
    while (at < to && /\s/u.test(source[at]!)) at++;
    if (source[at] !== "%" || at >= to) return at;
    const end = source.indexOf("\n", at);
    if (end < 0 || end >= to) return to;
    at = end + 1;
  }
}

/** `<…>` at `at`: an overlay specification never spans lines or braces. */
function overlaySpecification(source: string, at: number): number | null {
  if (source[at] !== "<") return null;
  const match = /^<[^<>{}\r\n]*>/u.exec(source.slice(at));
  return match ? at + match[0].length : null;
}

const MODES: Readonly<Record<string, readonly string[]>> = {
  beamer: ["beamer"],
  second: ["second"],
  handout: ["handout"],
  trans: ["trans"],
  presentation: ["beamer", "second", "handout", "trans"],
  article: ["article"],
  all: ["beamer", "second", "handout", "trans", "article"],
};

/** Whether content with the overlay specification `spec` prints in `mode`, or unknown. */
function latexOverlayModeVisibility(spec: string, mode: string): "shown" | "hidden" | "unknown" {
  let bare = 0,
    prefixed = 0,
    shown = false,
    hidden = false;
  for (const part of spec.slice(1, -1).split("|")) {
    const match = /^\s*([A-Za-z]+)(?:\s*:([^]*))?$/u.exec(part);
    const modes = match ? MODES[match[1]!] : undefined;
    if (!match || !modes) {
      // A plain specification shows the content on some slide, unless it names none.
      if (part.trim() === "0") hidden = true;
      else shown = true;
      continue;
    }
    const here = modes.includes(mode);
    if (match[2] === undefined) {
      bare++;
      shown ||= here;
    } else {
      prefixed++;
      if (here && match[2].trim() === "0") hidden = true;
      else if (here) shown = true;
    }
  }
  if ((bare && prefixed) || (shown && hidden)) return "unknown";
  if (shown) return "shown";
  // Only other modes' specifications leave this mode's content in place.
  return hidden || bare ? "hidden" : "shown";
}

/**
 * Whether a list's default overlay specification (`[<+->]`) leaves its items printed in the
 * deck's mode: it applies to every item without one of its own.
 */
export function latexListOverlayShown(spec: string, beamer: LatexBeamerSetup): boolean {
  return beamer.enabled && latexOverlayModeVisibility(spec.trim(), beamer.mode) === "shown";
}

/** Whether every overlay specification in `head` prints in the deck's mode. */
function shownInMode(head: string, beamer: LatexBeamerSetup): boolean {
  return [...head.matchAll(/<[^<>{}\r\n]*>/gu)].every(
    ([spec]) => latexOverlayModeVisibility(spec, beamer.mode) === "shown",
  );
}

/**
 * The end of a `\mode<…>` switch to a mode TeX does not print here, or null. Beamer then skips
 * source line by line; a later `\mode<presentation>` or `\mode<all>` does not reliably bring
 * frames back, so the range runs to a `\mode*` line or the end.
 */
function hiddenModeEnd(source: string, at: number, beamer: LatexBeamerSetup): number | null {
  if (!beamer.enabled || !/^\\mode(?![A-Za-z@*])/u.test(source.slice(at, at + 6))) return null;
  const next = skipSpaces(source, at + 5);
  const spec = overlaySpecification(source, next);
  if (spec === null || source[skipSpaces(source, spec)] === "{") return null;
  if (latexOverlayModeVisibility(source.slice(next, spec), beamer.mode) === "shown") return null;
  const resume = /\n[\t ]*\\mode\*/u.exec(maskLatexSource(source.slice(spec), { literals: true }));
  return resume ? spec + resume.index + resume[0].length - "\\mode*".length : source.length;
}

/** Every definition that can give an environment a meaning: the name it defines, at its offset. */
const ENVIRONMENT_DEFINITIONS =
  /\\(?:(?:re)?newenvironment|(?:New|Renew|Declare|Provide)DocumentEnvironment|(?:re)?newcommand|providecommand|(?:New|Renew|Declare|Provide)DocumentCommand|def|gdef|edef|xdef|let)(?![A-Za-z@])\*?\s*/gu;

/**
 * Plain `\newenvironment{name}[n][default]{\begin{frame}…{#k}}{\end{frame}}` wrappers in effect
 * after `declarations`: a later definition of the name, or one inside a group or macro body, which
 * may or may not run, leaves it to TeX.
 */
export function latexFrameWrappers(declarations: string): Map<string, LatexFrameWrapper> {
  const wrappers = new Map<string, LatexFrameWrapper>();
  const masked = maskLatexSource(declarations);
  let depth = 0,
    scanned = 0;
  const depthAt = (index: number) => {
    for (; scanned < index; scanned++) {
      const character = masked[scanned];
      if (character === "\\") scanned++;
      else if (character === "{") depth++;
      else if (character === "}") depth--;
    }
    return depth;
  };
  for (const match of masked.matchAll(ENVIRONMENT_DEFINITIONS)) {
    const at = match.index + match[0].length;
    const environment = /^\\(?:re)?newenvironment/u.test(match[0]);
    const defined = environment
      ? latexSourceArgument(declarations, at)?.value.trim()
      : /^\{?\s*\\?([A-Za-z@]+)/u.exec(masked.slice(at))?.[1]?.replace(/^end(?=.)/u, "");
    if (!defined) continue;
    const wrapper =
      environment && depthAt(match.index) === 0 ? frameWrapper(declarations, at) : null;
    if (wrapper) wrappers.set(defined, wrapper);
    else wrappers.delete(defined);
  }
  return wrappers;
}

/** The wrapper `\newenvironment` defines from `at` (its name argument), or null. */
function frameWrapper(declarations: string, at: number): LatexFrameWrapper | null {
  const masked = maskLatexSource(declarations);
  const name = latexSourceArgument(declarations, at);
  if (!name || !/^[A-Za-z]+\*?$/u.test(name.value.trim())) return null;
  at = name.end;
  const count = /^\s*\[/u.test(masked.slice(at))
    ? latexSourceArgument(declarations, at, "[", "]")
    : null;
  if (count) at = count.end;
  const optional =
    count && /^\s*\[/u.test(masked.slice(at))
      ? latexSourceArgument(declarations, at, "[", "]")
      : null;
  if (optional) at = optional.end;
  const begin = latexSourceArgument(declarations, at);
  const end = begin && latexSourceArgument(declarations, begin.end);
  if (!begin || !end) return null;
  const parameters = count ? Number(count.value.trim()) : 0;
  if (!Number.isInteger(parameters) || parameters < 0 || parameters > 9) return null;
  const code = (value: string) => maskLatexSource(value).replace(/\s+/gu, " ").trim();
  if (code(end.value) !== "\\end{frame}") return null;
  const opening = code(begin.value);
  const head = /^\\begin\{frame\}/u.exec(opening);
  const start = head ? frameOpening(opening, head[0].length, opening.length) : null;
  if (!start) return null;
  const titles: number[] = [];
  for (let cursor = skipBlanks(opening, start.at); cursor < opening.length;) {
    const group = opening[cursor] === "{" ? latexSourceArgument(opening, cursor) : null;
    const parameter = group && /^\s*#([1-9])\s*$/u.exec(group.value);
    if (!group || !parameter || titles.length === 2) return null;
    titles.push(Number(parameter[1]));
    cursor = skipBlanks(opening, group.end);
  }
  if (titles.some((title) => title > parameters)) return null;
  return {
    parameters,
    optional: optional !== null,
    title: titles[0] ?? null,
    subtitle: titles[1] ?? null,
    options: start.options,
    ...(start.spec === null ? {} : { spec: start.spec }),
    ...(optional ? { fallback: optional.value } : {}),
  };
}

// Only literal preamble settings describe the whole deck. Never pick up
// commands hidden in arbitrary definitions or a different output mode.
function slideAppearance(masked: string) {
  let theme = "",
    serif = false,
    background = "",
    foreground = "",
    author = "",
    title = "";
  function read(text: string, presentation: boolean) {
    for (const cmd of latexSourceCommands(text)) {
      if (cmd.depth !== 0) continue;
      if (cmd.name === "mode" && !presentation) {
        const mode = latexSourceArgument(text, cmd.to, "<", ">");
        if (mode?.value === "presentation" || mode?.value === "beamer") {
          const body = latexSourceArgument(text, mode.end);
          if (body) read(body.value, true);
        }
        continue;
      }
      if (
        !["usetheme", "usepackage", "usefonttheme", "setbeamercolor", "author", "title"].includes(
          cmd.name,
        )
      )
        continue;
      const short = latexSourceArgument(text, cmd.to, "[", "]");
      const arg = latexSourceArgument(text, short?.end ?? cmd.to);
      if (!arg) continue;
      const value = arg.value.trim();
      if (cmd.name === "usetheme") theme = value;
      if (cmd.name === "usepackage" && value.startsWith("beamertheme"))
        theme = value.slice("beamertheme".length);
      if (cmd.name === "usefonttheme" && value === "serif") serif = true;
      if (cmd.name === "author") author = short?.value ?? value;
      if (cmd.name === "title") title = short?.value ?? value;
      if (cmd.name === "setbeamercolor") {
        const options = latexSourceArgument(text, arg.end)?.value;
        if (!options) continue;
        for (const option of options.split(",")) {
          const [key, color] = option.split("=").map((s) => s.trim());
          if (color) {
            if (value === "background canvas" && key === "bg") background = color;
            if (value === "normal text" && key === "fg") foreground = color;
          }
        }
      }
    }
  }
  read(masked, false);
  const style =
    theme === "Warsaw" || theme === "shadow"
      ? "split"
      : theme === "metropolis"
        ? "minimal"
        : theme === "classic"
          ? "faded"
          : undefined;
  return { style, serif, background, foreground, author, title } as const;
}

/** Beamer facts from a preamble (or a fragment's complete source). */
export function latexBeamerSetup(
  preamble: string,
  extraFrames: ReadonlyMap<string, LatexFrameWrapper> = new Map(),
): LatexBeamerSetup {
  const masked = maskLatexSource(preamble);
  const documentClass = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/u.exec(masked);
  const classOptions = optionNames(documentClass?.[1] ?? "");
  const beamerClass = documentClass?.[2]?.trim() === "beamer";
  const poster = /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bbeamerposter\b[^}]*\}/u.exec(masked);
  const enabled =
    beamerClass ||
    /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bbeamerarticle\b/u.test(masked) ||
    (!documentClass && /\\begin\{frame\}|\\frame(?![A-Za-z@])|\\frametitle\b/u.test(masked));
  // The last `aspectratio` option is the one Beamer keeps.
  const ratio = classOptions
    .map((option) => /^aspectratio\s*=\s*(\d+)$/u.exec(option)?.[1])
    .filter(Boolean)
    .at(-1);
  const aspect = poster
    ? posterAspect(
        latexSourceArgument(preamble, poster.index + "\\usepackage".length, "[", "]")?.value ?? "",
      )
    : aspectRatio(ratio);
  const frames = new Map<string, LatexFrameWrapper | null>([
    ["frame", null],
    ...latexFrameWrappers(preamble),
    ...extraFrames,
  ]);
  const depths = braceDepths(masked);
  const fields = TITLE_FIELDS.map(
    (field) => [field, declarationValue(preamble, masked, field, depths)] as const,
  );
  const values = fields.some(([, value]) => value === null)
    ? null
    : (Object.fromEntries(fields) as unknown as LatexBeamerTitlePage);
  const customTitle = TITLE_PAGE_TEMPLATE.test(masked);
  const order = enabled && customTitle ? titleTemplateOrder(masked, depths) : undefined;
  const titleGraphic =
    beamerClass && (!customTitle || /\\inserttitlegraphic\b/u.test(masked))
      ? declarationValue(preamble, masked, "titlegraphic", depths)
      : undefined;
  return {
    enabled,
    aspect,
    poster: poster !== null,
    top: classOptions.includes("t") || classOptions.includes("slidestop"),
    ...(enabled && beamerClass ? { appearance: slideAppearance(masked) } : {}),
    mode: !beamerClass
      ? "article"
      : classOptions.includes("handout")
        ? "handout"
        : classOptions.includes("trans")
          ? "trans"
          : "beamer",
    frames,
    titlePage: customTitle ? null : values,
    ...(titleGraphic ? { titleGraphic } : {}),
    ...(order && values ? { titlePreview: { order, values } } : {}),
    // `noamsthm` leaves out amsthm, so theorems and proof; `notheorems` only the theorems.
    statements: new Set(
      !beamerClass || classOptions.includes("noamsthm")
        ? []
        : [...(classOptions.includes("notheorems") ? [] : BEAMER_STATEMENTS), "proof"],
    ),
    redefined: redefinedNames(masked),
  };
}

// The deck being read. Inline overlay syntax is shared with every reader of inline text, which
// does not carry the setup; projection and patching set it here for their synchronous run.
let reading: LatexBeamerSetup | null = null;

/** Runs `read` with `beamer` as the deck whose inline overlay commands are recognised. */
export function withLatexBeamerSetup<T>(beamer: LatexBeamerSetup, read: () => T): T {
  const previous = reading;
  reading = beamer;
  try {
    return read();
  } finally {
    reading = previous;
  }
}

// A slide body is patched as a document of its own, at depth 0, yet it is still inside the slide:
// the patch must read its title-page and contents commands as projection did.
let insideSlide = 0;

/** Runs `patch` on a slide body, whose commands are read as inside the slide. */
export function withinLatexSlideBody<T>(patch: () => T): T {
  insideSlide++;
  try {
    return patch();
  } finally {
    insideSlide--;
  }
}

/** Whether `name` is Beamer's own command here; without a document every reader keeps it. */
function beamerCommand(name: string, beamer: LatexBeamerSetup | null = reading): boolean {
  return !beamer || (beamer.enabled && !beamer.redefined.has(name));
}

/**
 * The end of `\item` and, in a deck, its overlay specification, which stays with the item
 * opening and which TeX finds past spaces, a line end and comments.
 */
export function latexItemOpeningEnd(source: string): number | null {
  const item = /^\\item(?![a-zA-Z])\s*/u.exec(source);
  if (!item) return null;
  return latexItemSpecificationEnd(source, 5) ?? item[0].length;
}

/**
 * In a deck, the end of an item's overlay specification at `at`, after `\item` or after its
 * marker `[…]` (Beamer reads either order), with the spaces after it; else null.
 */
export function latexItemSpecificationEnd(source: string, at: number): number | null {
  const spec = beamerCommand("item") ? overlaySpecification(source, skipSpaces(source, at)) : null;
  return spec === null ? null : spec + /^\s*/u.exec(source.slice(spec))![0].length;
}

type SlotRange = { readonly from: number; readonly to: number };
type TitleSlot = SlotRange & { readonly role: "title" | "subtitle" | "block" } & (
    | { readonly type: "title" }
    | { readonly type: "inherited"; readonly value: string }
  );
type Slot =
  | TitleSlot
  | (SlotRange &
      (
        | { readonly type: "body" }
        | { readonly type: "fixed" }
        | { readonly type: "child"; readonly child: Container }
      ));

interface Container {
  readonly environment: string;
  readonly layout: Record<string, unknown>;
  readonly slots: readonly Slot[];
  /** The overlay specification a wrapper's definition gives the frame. */
  readonly inherited?: string;
}

/** The argument range trimmed of surrounding whitespace, which TeX ignores. */
function trimmed(source: string, from: number, to: number): SlotRange {
  while (from < to && /\s/u.test(source[from]!)) from++;
  while (to > from && /\s/u.test(source[to - 1]!)) to--;
  return { from, to };
}

function closingAt(source: string, environment: string): number | null {
  const closing = `\\end{${environment}}`;
  const end = source.replace(/[\t ]+$/u, "");
  return end.endsWith(closing) ? end.length - closing.length : null;
}

function optionNames(value: string) {
  return value
    .split(",")
    .map((option) => option.trim())
    .filter(Boolean);
}

/** One group after TeX spaces, never across a blank line. */
function groupAfter(source: string, at: number, to = source.length) {
  const next = skipSpaces(source, at, to);
  const group = source[next] === "{" ? latexSourceArgument(source, next) : null;
  return group && group.end <= to ? group : null;
}

/** Keep trailing spaces in the body. Columns scan masked tokens but skip comments on the source. */
function scanArguments(
  source: string,
  at: number,
  to = source.length,
  { tokens = source, braces = false } = {},
) {
  let item = false;
  for (;;) {
    const next = skipSpaces(source, at, to);
    const spec = overlaySpecification(tokens, next);
    if (spec !== null) {
      at = spec;
      continue;
    }
    const open = tokens[next];
    if (open !== "[" && !(braces && open === "{")) return { at, item };
    const arg = latexSourceArgument(tokens, next, open, open === "[" ? "]" : "}");
    if (!arg || arg.end > to) return null;
    if (open === "[") item ||= /(?:^|,)\s*item\s*(?:,|$)/u.test(arg.value);
    at = arg.end;
  }
}

/**
 * `<spec>`, `[<default spec>]` and `[options]` after `\begin{frame}` or `\frame`, in the order
 * Beamer reads them; anything else is left for the titles or the body.
 */
function frameOpening(source: string, at: number, to: number) {
  let options: string[] = [];
  let spec: string | null = null;
  let next = skipSpaces(source, at, to);
  const overlay = overlaySpecification(source, next);
  if (overlay !== null) {
    spec = source.slice(next, overlay);
    at = overlay;
    next = skipSpaces(source, at, to);
  }
  for (let brackets = 0; brackets < 2 && source[next] === "["; brackets++) {
    const argument = latexSourceArgument(source, next, "[", "]");
    if (!argument || argument.end > to) return null;
    const defaults = argument.value.trimStart().startsWith("<");
    if (defaults && brackets) break;
    at = argument.end;
    next = skipSpaces(source, at, to);
    if (!defaults) {
      options = optionNames(argument.value);
      break;
    }
  }
  return { at, options, spec };
}

const FRAME_ROLES = ["title", "subtitle"] as const;

function titleSlot(source: string, range: SlotRange, role: TitleSlot["role"]): TitleSlot {
  return { ...trimmed(source, range.from, range.to), type: "title", role };
}

/**
 * The titles a frame prints. `\frametitle` and `\framesubtitle` at the start of the body replace
 * the header's; one shown only on some overlays, or one later in the body, leaves that title to
 * TeX, so the card shows none rather than a title the slide does not print.
 */
function frameTitles(source: string, header: readonly TitleSlot[], from: number, to: number) {
  const titles = new Map<string, TitleSlot | null>(header.map((title) => [title.role, title]));
  let bodyFrom = from;
  for (;;) {
    const cursor = skipTrivia(source, bodyFrom, to);
    const command = /^\\frame(sub)?title(?![A-Za-z@])/u.exec(source.slice(cursor, to));
    if (!command) break;
    let next = skipSpaces(source, cursor + command[0].length, to);
    const spec = overlaySpecification(source, next);
    next = skipSpaces(source, spec ?? next, to);
    if (source[next] === "[") {
      const short = latexSourceArgument(source, next, "[", "]");
      if (!short || short.end > to) break;
      next = skipSpaces(source, short.end, to);
    }
    const argument = source[next] === "{" ? latexSourceArgument(source, next) : null;
    if (!argument || argument.end > to) break;
    const role = command[1] ? "subtitle" : "title";
    titles.set(role, spec !== null && titles.has(role) ? null : titleSlot(source, argument, role));
    bodyFrom = argument.end;
  }
  const later = maskLatexSource(source.slice(bodyFrom, to), { literals: true });
  for (const match of later.matchAll(/\\frame(sub)?title(?![A-Za-z@])/gu))
    titles.set(match[1] ? "subtitle" : "title", null);
  return {
    titles: FRAME_ROLES.flatMap((role) => titles.get(role) ?? []),
    bodyFrom,
  };
}

// A legacy seminar slide can wrap the complete frame body. Only lift its
// title if there is a single wrapper and no competing outer title. All
// ranges remain relative to the original frame, including its commands.
export function seminarFrameSlots(source: string, slots: readonly Slot[]): readonly Slot[] {
  const body = slots[0];
  if (slots.length !== 1 || body?.type !== "body") return slots;
  const start = skipTrivia(source, body.from, body.to);
  const opening = /^\\begin\{(slide\*?)\}/u.exec(source.slice(start, body.to));
  if (!opening) return slots;
  const end = environmentEnd(source, start, opening[1]!, body.to);
  if (end === null || skipTrivia(source, end, body.to) !== body.to) return slots;
  const close = end - ("\\end{" + opening[1] + "}").length;
  let at = skipTrivia(source, start + opening[0].length, close);
  const centering = /^\\centerslides(?:true|false)(?![A-Za-z@])/u.exec(source.slice(at, close));
  if (centering) at += centering[0].length;
  const { titles, bodyFrom } = frameTitles(source, [], at, close);
  return titles.length ? [...titles, { type: "body", from: bodyFrom, to: close }] : slots;
}

function frameLayout(options: readonly string[], form: string, beamer: LatexBeamerSetup) {
  const align = options.find((option) => ["t", "c", "b", "T"].includes(option));
  return {
    kind: "slide",
    form,
    aspect: beamer.aspect,
    align: align === "T" ? "t" : (align ?? (beamer.top ? "t" : "c")),
    ...(options.includes("plain") ? { plain: true } : {}),
    ...(beamer.poster ? { poster: true } : {}),
  };
}

/** Both frame forms read the same titles once inside the body. */
function frameContainer(
  source: string,
  beamer: LatexBeamerSetup,
  environment: string,
  at: number,
  close: number,
  command = false,
): Container | null {
  const wrapper = command ? null : beamer.frames.get(environment);
  const header: TitleSlot[] = [];
  let options = wrapper?.options ?? [];
  let given = 0;
  if (wrapper) {
    for (let parameter = 1; parameter <= wrapper.parameters; parameter++) {
      const optional = wrapper.optional && parameter === 1;
      const role =
        parameter === wrapper.title ? "title" : parameter === wrapper.subtitle ? "subtitle" : null;
      const next = skipSpaces(source, at, close);
      if (optional && source[next] !== "[") {
        // The definition's default is the title TeX prints; it is not in this source.
        if (role && wrapper.fallback?.trim())
          header.push({ from: at, to: at, type: "inherited", role, value: wrapper.fallback });
        continue;
      }
      const argument = optional
        ? latexSourceArgument(source, next, "[", "]")
        : source[next] === "{"
          ? latexSourceArgument(source, next)
          : null;
      if (!argument || argument.end > close) return null;
      if (role) {
        if (optional) return null;
        header.push(titleSlot(source, argument, role));
      }
      at = argument.end;
    }
    // Titles the definition leaves out are read from the use, as a frame reads its own.
    given = [wrapper.title, wrapper.subtitle].filter((title) => title !== null).length;
  } else {
    const start = frameOpening(source, at, close);
    if (!start) return null;
    options = start.options;
    at = start.at;
    if (command) {
      const body = groupAfter(source, at);
      if (!body || source.slice(body.end).trim()) return null;
      at = body.from;
      close = body.to;
    }
  }
  for (const role of FRAME_ROLES.slice(given)) {
    const next = skipSpaces(source, at, close);
    if (source[next] !== "{") break;
    const argument = latexSourceArgument(source, next);
    if (!argument || argument.end > close) return null;
    header.push(titleSlot(source, argument, role));
    at = argument.end;
  }
  const { titles, bodyFrom } = frameTitles(source, header, at, close);
  return {
    environment,
    layout: frameLayout(options, command ? "command" : "environment", beamer),
    slots: [...titles, { from: bodyFrom, to: close, type: "body" }],
    ...(wrapper?.spec ? { inherited: wrapper.spec } : {}),
  };
}

function blockContainer(
  source: string,
  environment: string,
  start: number,
  close: number,
): Container | null {
  let at = skipSpaces(source, start, close);
  at = overlaySpecification(source, at) ?? at;
  const title = latexSourceArgument(source, skipSpaces(source, at, close));
  if (!title || title.end > close) return null;
  at = title.end;
  const after = skipSpaces(source, at, close);
  at = overlaySpecification(source, after) ?? at;
  return {
    environment,
    layout: { kind: "slideBlock", variant: environment },
    slots: [titleSlot(source, title, "block"), { from: at, to: close, type: "body" }],
  };
}

/** `\begin{name}` … `\end{name}` from `from`, counting nested uses and skipping comments. */
function environmentEnd(source: string, from: number, name: string, to: number): number | null {
  const opening = `\\begin{${name}}`;
  const closing = `\\end{${name}}`;
  let depth = 0;
  for (let at = from; at < to; at++) {
    if (source[at] === "%") {
      const end = source.indexOf("\n", at);
      if (end < 0) return null;
      at = end;
    } else if (source.startsWith(opening, at)) {
      depth++;
      at += opening.length - 1;
    } else if (source.startsWith(closing, at)) {
      if (--depth === 0) return at + closing.length;
      at += closing.length - 1;
    } else if (source[at] === "\\") at++;
  }
  return null;
}

/** Where the next column of this `columns` body starts, or `to`. */
function nextColumnStart(source: string, from: number, to: number): number | null {
  for (let at = from; at < to; at++) {
    const character = source[at];
    if (character === "%") {
      const end = source.indexOf("\n", at);
      if (end < 0 || end >= to) return to;
      at = end;
    } else if (character === "{") {
      const group = latexSourceArgument(source, at);
      if (!group || group.end > to) return null;
      at = group.end - 1;
    } else if (character === "\\") {
      if (/^\\column(?![A-Za-z@])/u.test(source.slice(at, at + 8))) return at;
      const environment = /^\\begin\{([^{}]+)\}/u.exec(source.slice(at, at + 64));
      if (environment) {
        if (environment[1] === "column") return at;
        const end = environmentEnd(source, at, environment[1]!, to);
        if (end === null) return null;
        at = end - 1;
      } else at++;
    }
  }
  return to;
}

/** A fraction of the line, as a CSS percentage; other widths leave the columns equal. */
function latexSlideColumnWidth(width: string): string | null {
  const match =
    /^\s*(\d*\.?\d+)?\s*\\(?:textwidth|linewidth|columnwidth|paperwidth|hsize)\s*$/u.exec(width);
  if (!match) return null;
  const fraction = match[1] === undefined ? 1 : Number(match[1]);
  return fraction > 0 && fraction <= 1 ? `${Math.round(fraction * 10000) / 100}%` : null;
}

function columnHead(source: string, at: number, to: number) {
  const head = scanArguments(source, at, to);
  return head && groupAfter(source, head.at, to);
}

function columnsContainer(
  source: string,
  beamer: LatexBeamerSetup,
  start: number,
  close: number,
): Container | null {
  // Boundaries are read with verbatim text and comments blanked, so code cannot end a column.
  const masked = maskLatexSource(source, { literals: true });
  const opening = scanArguments(source, start, close, { tokens: masked });
  if (!opening) return null;
  let at = opening.at;
  const slots: Slot[] = [];
  let hasColumn = false;
  // A column the deck's mode may not print stays locked source.
  const column = (from: number, to: number): Slot => {
    hasColumn = true;
    const raw = source.slice(from, to);
    const child = columnContainer(raw);
    return child && shownInMode(maskLatexSource(openingSource(raw, child)), beamer)
      ? { from, to, type: "child", child }
      : { from, to, type: "fixed" };
  };
  for (let count = 0; count < 64; count++) {
    const cursor = skipTrivia(masked, at, close);
    if (cursor >= close) break;
    if (masked.startsWith("\\begin{column}", cursor)) {
      const end = environmentEnd(masked, cursor, "column", close);
      if (end === null) return null;
      slots.push(column(cursor, end));
      at = end;
      continue;
    }
    if (/^\\column(?![A-Za-z@])/u.test(masked.slice(cursor, cursor + 8))) {
      const head = columnHead(source, cursor + "\\column".length, close);
      if (!head) return null;
      const end = nextColumnStart(masked, head.end, close);
      if (end === null) return null;
      slots.push(column(cursor, trimmed(source, cursor, end).to));
      at = end;
      continue;
    }
    const end = nextColumnStart(masked, cursor, close);
    if (end === null || end === cursor) return null;
    slots.push({ ...trimmed(source, cursor, end), type: "fixed" });
    at = end;
  }
  // A row Visual did not read to its end stays source, rather than losing its last columns.
  if (skipTrivia(masked, at, close) < close) return null;
  if (!hasColumn) return null;
  return { environment: "columns", layout: { kind: "slideColumns" }, slots };
}

function columnContainer(source: string): Container | null {
  const command = /^\\column(?![A-Za-z@])/u.test(source);
  if (!command && !source.startsWith("\\begin{column}")) return null;
  const to = command ? source.length : closingAt(source, "column");
  if (to === null) return null;
  const head = columnHead(source, command ? "\\column".length : "\\begin{column}".length, to);
  if (!head) return null;
  return {
    environment: "column",
    layout: {
      kind: "slideColumn",
      ...(command ? { form: "command" } : {}),
      width: latexSlideColumnWidth(head.value),
    },
    slots: [{ from: head.end, to, type: "body" }],
  };
}

function titleEnvironment(role: TitleSlot["role"]): string {
  return role === "subtitle" ? "framesubtitle" : role === "block" ? "blocktitle" : "frametitle";
}

function container(source: string, beamer: LatexBeamerSetup, kind?: string): Container | null {
  if (kind === "slideColumn") return columnContainer(source);
  if (kind === "slideTitle" || !beamer.enabled) return null;
  const command = /^\\(frame|note)(?![A-Za-z@])/u.exec(source);
  if (command) {
    const name = command[1]!;
    if (!beamerCommand(name, beamer)) return null;
    const at = command[0].length;
    if (name === "frame") return frameContainer(source, beamer, name, at, source.length, true);
    const head = scanArguments(source, at);
    const body = head && groupAfter(source, head.at);
    if (!head || !body || source.slice(body.end).trim()) return null;
    return {
      environment: name,
      layout: { kind: "slideNote", ...(head.item ? { item: true } : {}) },
      slots: [{ from: body.from, to: body.to, type: "body" }],
    };
  }
  const opening = /^\\begin\{([A-Za-z@]+\*?)\}/u.exec(source);
  if (!opening) return null;
  const name = opening[1]!;
  if (!beamerCommand(name, beamer)) return null;
  const at = opening[0].length;
  const close = closingAt(source, name);
  if (close === null || close < at) return null;
  if (beamer.frames.has(name)) {
    const frame = frameContainer(source, beamer, name, at, close);
    if (frame) return frame;
  }
  if (BLOCK_ENVIRONMENTS.has(name)) return blockContainer(source, name, at, close);
  if (name === "columns" && beamerCommand("column", beamer))
    return columnsContainer(source, beamer, at, close);
  if (!OVERLAY_ENVIRONMENTS.has(name)) return null;
  const head = scanArguments(source, at, close);
  return (
    head && {
      environment: name,
      layout: { kind: "slideOverlay" },
      slots: [{ from: head.at, to: close, type: "body" }],
    }
  );
}

export function readLatexBeamerContainer(source: string, beamer: LatexBeamerSetup, kind?: string) {
  return container(source, beamer, kind);
}

const SETUP_COMMANDS = new Set([
  "setbeamertemplate",
  "setbeamercolor",
  "setbeamerfont",
  "setbeamersize",
  "setbeamercovered",
  "usetheme",
  "usecolortheme",
  "usefonttheme",
  "useinnertheme",
  "useoutertheme",
  "mode",
  "AtBeginSection",
  "AtBeginSubsection",
  "AtBeginPart",
  "AtBeginLecture",
  "againframe",
  "addtocounter",
  "setcounter",
  "logo",
  "titlegraphic",
  "frametitle",
  "framesubtitle",
  "framezoom",
  "beamerdefaultoverlayspecification",
  "lecture",
  "appendix",
  "transdissolve",
  "transduration",
  "transfade",
  "transwipe",
  "transblindshorizontal",
  "transblindsvertical",
  "transboxin",
  "transboxout",
  "transglitter",
  "transsplithorizontalin",
  "transsplitverticalin",
  // Spacing Visual cannot measure (negative or relative lengths) prints nothing to edit.
  "vspace",
]);

function lockedPiece(raw: string, role: string, extra: Record<string, unknown> = {}): JSONContent {
  return {
    type: "latexRichPreview",
    attrs: { kind: "beamer", raw, editable: false, sourceMeta: { role, ...extra } },
  };
}

/** The commands of a block made only of slide commands that print no editable text, or null. */
function pieceCommands(source: string, depth: number, beamer: LatexBeamerSetup): string[] | null {
  const names: string[] = [];
  let at = 0;
  for (;;) {
    at = skipTrivia(source, at);
    if (at >= source.length) return names.length ? names : null;
    const command = /^\\([A-Za-z@]+)\*?/u.exec(source.slice(at));
    const name = command?.[1];
    if (!command || !name || !beamerCommand(name, beamer)) return null;
    const inside = depth > 0 || insideSlide > 0;
    if (
      name !== "pause" &&
      name !== "titlepage" &&
      !SETUP_COMMANDS.has(name) &&
      !(inside && (name === "maketitle" || name === "tableofcontents"))
    )
      return null;
    const head = scanArguments(source, at + command[0].length, source.length, { braces: true });
    if (!head) return null;
    at = head.at;
    names.push(name);
  }
}

function beamerPiece(source: string, depth: number, beamer: LatexBeamerSetup): JSONContent | null {
  const names = pieceCommands(source, depth, beamer);
  if (!names) return null;
  if (names.includes("titlepage") || names.includes("maketitle"))
    return beamer.titlePage
      ? lockedPiece(source, "titlepage", { ...beamer.titlePage })
      : lockedPiece(source, "setup");
  if (names.includes("tableofcontents")) return lockedPiece(source, "contents");
  return lockedPiece(source, names.every((name) => name === "pause") ? "pause" : "setup");
}

/** Locked pieces must survive an edit around them, as raw source blocks do. */
function protectedKind(node: JSONContent) {
  if (node.type === "latexRichPreview" && node.attrs?.kind === "beamer") return "piece";
  if (node.type === "latexInlineCommand" && node.attrs?.name === LATEX_BEAMER_ATOM) return "atom";
  return null;
}

export function isProtectedLatexBeamerNode(node: JSONContent): boolean {
  return protectedKind(node) !== null;
}

function scientific(
  environment: string,
  raw: string,
  layout: Container["layout"],
  content: JSONContent[],
): JSONContent {
  return {
    type: "latexScientific",
    attrs: { environment, title: "", raw, layout },
    content: content.length ? content : [{ type: "paragraph" }],
  };
}

type BeamerReader = Pick<LatexBeamerHooks, "project" | "parseInline">;

function project(source: string, shape: Container, hooks: BeamerReader): JSONContent {
  const content = shape.slots.flatMap<JSONContent>((slot): JSONContent | JSONContent[] => {
    const value = slot.type === "inherited" ? slot.value : source.slice(slot.from, slot.to);
    if (slot.type === "body") return hooks.project(value);
    if (slot.type === "fixed") return lockedPiece(value, "setup");
    if (slot.type === "child") return project(value, slot.child, hooks);
    const inline = hooks.parseInline(value);
    const title =
      inline && slot.type === "title"
        ? { type: "paragraph", content: inline }
        : lockedPiece(value, "text");
    return scientific(titleEnvironment(slot.role), value, { kind: "slideTitle", role: slot.role }, [
      title,
    ]);
  });
  return scientific(shape.environment, source, withLock(source, shape), content);
}

/**
 * The container's own source before its body, title text left out: where its overlay
 * specifications are, a block's after its title too, and a wrapper's from its definition.
 */
function openingSource(source: string, shape: Container): string {
  const end =
    shape.slots.find((slot) => slot.type === "body")?.from ??
    Math.min(...shape.slots.map((slot) => slot.from));
  let opening = "";
  let at = 0;
  for (const slot of shape.slots) {
    if (slot.type !== "title" || slot.from >= end) continue;
    opening += source.slice(at, slot.from);
    at = slot.to;
  }
  return opening + source.slice(at, end) + (shape.inherited ?? "");
}

/**
 * A container with an overlay specification, or an overlay environment, carries its opening as
 * `lock`: the edit check keeps it, so the container cannot be removed, copied or moved.
 */
function withLock(source: string, shape: Container): Record<string, unknown> {
  const head = openingSource(source, shape);
  return shape.layout.kind === "slideOverlay" ||
    /<[^<>{}\r\n]*>/u.test(maskLatexSource(head, { literals: true }))
    ? { ...shape.layout, lock: head }
    : shape.layout;
}

/** Locked overlay source in document order: pieces, atoms, wrappers and locked containers. */
export function latexBeamerLocks(nodes: readonly JSONContent[]): string[] {
  return lockWalk(nodes).locks;
}

/**
 * The locks, and the text between each lock and the next: `text[i]` follows `locks[i - 1]`.
 * Without `wrappers`, overlay wrappers are not counted.
 */
function lockWalk(nodes: readonly JSONContent[], wrappers = true) {
  const locks: string[] = [];
  const text: string[] = [];
  const visit = (node: JSONContent) => {
    const lock = protectedKind(node);
    if (lock !== null) locks.push(`${lock}:${node.attrs?.raw}`);
    // Text counts by its letters, a container as a break, any other object (a formula, a
    // reference) as itself, so moving it past a lock is seen too.
    else if (node.type === "text") text[locks.length] = (text[locks.length] ?? "") + node.text;
    else if (node.content) text[locks.length] = (text[locks.length] ?? "") + "\n";
    else
      text[locks.length] =
        `${text[locks.length] ?? ""}\uFFFC${node.type}${JSON.stringify(node.attrs ?? {})}\uFFFC`;
    if (typeof node.attrs?.layout?.lock === "string")
      locks.push(`container:${node.attrs.environment}:${node.attrs.layout.lock}`);
    locks.push(...itemLocks(node));
    // Each run of text under one wrapper is one wrapper in the source; `run` parts equal neighbours.
    let open: Set<string> | undefined;
    for (const child of node.content ?? []) {
      let keys: Set<string> | undefined;
      if (wrappers)
        for (const mark of child.marks ?? []) {
          if (mark.type !== LATEX_BEAMER_MARK) continue;
          const wrapper = `wrapper:${mark.attrs?.prefix}…${mark.attrs?.suffix ?? "}"}`;
          const key = `${wrapper}|${mark.attrs?.run ?? ""}`;
          keys ??= new Set();
          if (!open?.has(key) && !keys.has(key)) locks.push(wrapper);
          keys.add(key);
        }
      open = keys;
      visit(child);
    }
  };
  const locked = nodes.map((node) => {
    const count = locks.length;
    visit(node);
    return count !== locks.length;
  });
  return {
    locks,
    locked,
    text: Array.from({ length: locks.length + 1 }, (_, index) => text[index] ?? ""),
  };
}

/** Whether text left one stretch between locks and came back in another: a lock moved past it. */
function textCrossesLock(before: readonly string[], after: readonly string[]): boolean {
  const changes = before.map((old, index) => {
    const next = after[index] ?? "";
    // Compare a lone atom as a unit. A changed subscript in its JSON is
    // not prose that moved across a wrapper into a neighbouring word.
    if (
      old !== next &&
      /^\uFFFC[^\uFFFC]*\uFFFC$/u.test(old) &&
      /^\uFFFC[^\uFFFC]*\uFFFC$/u.test(next)
    )
      return { removed: old, inserted: next };
    let start = 0;
    while (start < old.length && start < next.length && old[start] === next[start]) start++;
    let end = 0;
    while (
      end < old.length - start &&
      end < next.length - start &&
      old[old.length - 1 - end] === next[next.length - 1 - end]
    )
      end++;
    return {
      removed: old.slice(start, old.length - end).trim(),
      inserted: next.slice(start, next.length - end),
    };
  });
  return changes.some(
    ({ removed }, index) =>
      removed !== "" &&
      changes.some((other, at) => at !== index && other.inserted.includes(removed)),
  );
}

/**
 * Item openings with an overlay specification, `\\item<2->`, in list order. A split copies the
 * item's source position to the new part, which gets a plain `\\item`, so only the first part of
 * each original item counts.
 */
function itemLocks(node: JSONContent): string[] {
  const meta = node.attrs?.sourceMeta as
    | { raw?: unknown; items?: readonly { from: number; bodyFrom: number }[] }
    | undefined;
  if (
    !["bulletList", "orderedList"].includes(node.type ?? "") ||
    typeof meta?.raw !== "string" ||
    !Array.isArray(meta.items)
  )
    return [];
  const raw = meta.raw;
  const seen = new Set<unknown>();
  return (node.content ?? []).flatMap((item) => {
    const from: unknown = item.attrs?.sourceMeta?.from;
    if (seen.has(from)) return [];
    seen.add(from);
    const range = meta.items!.find((candidate) => candidate.from === from);
    const opening = range ? raw.slice(range.from, range.bodyFrom) : "";
    const marker = /^\\item\s*\[/u.test(opening) ? latexSourceArgument(opening, 5, "[", "]") : null;
    return overlaySpecification(opening, skipSpaces(opening, 5)) === null &&
      (!marker || overlaySpecification(opening, skipSpaces(opening, marker.end)) === null)
      ? []
      : [`item:${opening}`];
  });
}

/**
 * Whether an edit from `before` to `after` keeps every lock, in order, with no unchanged block or
 * surviving text moved across one. A wrapper whose text is all deleted stays in the source, empty
 * and unseen; typing into an `emptied` one (empty in the source) shows it again.
 */
export function latexBeamerLocksRetained(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
  signature: (node: JSONContent) => string,
  emptied: readonly string[] = [],
  retained?: () => { before: JSONContent[]; after: JSONContent[] } | undefined,
): boolean {
  let walked = lockWalk(before);
  let walk = lockWalk(after);
  const { locks: old, locked: beforeLocked } = walked;
  const { locks: next, locked: afterLocked } = walk;
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((lock, index) => lock === b[index]);
  if (!same(old, next)) {
    // Removing a whole wrapper may change neighbouring text only when the transaction
    // proves it kept every other lock. A pause, item opening or container stays locked.
    if (!wrappersEmptiedOrRefilled(old, next, emptied)) return false;
    if (outsideWrappers(before) !== outsideWrappers(after)) {
      const kept = retained?.();
      if (!kept || !same(lockWalk(kept.before).locks, lockWalk(kept.after).locks)) return false;
    }
    walked = lockWalk(before, false);
    walk = lockWalk(after, false);
  }
  if (!walked.locks.length) return true;
  if (textCrossesLock(walked.text, walk.text)) return false;
  // Count sides with the original wrapper locks even when comparing text without them.
  const positions = new Map<string, Set<number>>();
  let side = 0;
  for (const [index, node] of before.entries()) {
    if (beforeLocked[index]) side++;
    else {
      const key = signature(node);
      const seen = positions.get(key) ?? new Set<number>();
      seen.add(side);
      positions.set(key, seen);
    }
  }
  side = 0;
  for (const [index, node] of after.entries()) {
    if (afterLocked[index]) side++;
    else if (positions.get(signature(node))?.has(side) === false) return false;
  }
  return true;
}

/**
 * Whether `next` is `old` with some wrappers emptied (gone from view) and some of the wrappers
 * `emptied` in the source refilled, every other lock in place and in order.
 */
function wrappersEmptiedOrRefilled(
  old: readonly string[],
  next: readonly string[],
  emptied: readonly string[],
): boolean {
  const refill = [...emptied];
  let at = 0;
  for (const lock of next) {
    while (at < old.length && old[at] !== lock && old[at]!.startsWith("wrapper:")) at++;
    if (old[at] === lock) {
      at++;
      continue;
    }
    const index = refill.indexOf(lock);
    if (index < 0) return false;
    refill.splice(index, 1);
  }
  return old.slice(at).every((lock) => lock.startsWith("wrapper:"));
}

/** Everything `nodes` show but the text inside overlay wrappers, text runs joined. */
function outsideWrappers(nodes: readonly JSONContent[]): string {
  const strip = (list: readonly JSONContent[]): unknown[] => {
    const parts: unknown[] = [];
    for (const node of list) {
      // What stands in an overlay wrapper, its empty piece too, is the wrapper's own.
      const part = node.marks?.some((mark) => mark.type === LATEX_BEAMER_MARK)
        ? ""
        : node.type === "text"
          ? (node.text ?? "")
          : [node.type, setAttrs(node.attrs), strip(node.content ?? [])];
      if (part === "") continue;
      if (typeof part === "string" && typeof parts.at(-1) === "string")
        parts[parts.length - 1] += part;
      else parts.push(part);
    }
    return parts;
  };
  return JSON.stringify(strip(nodes));
}

/** The attributes set to a value, so a node with its defaults filled in compares equal. */
function setAttrs(attrs: JSONContent["attrs"]): unknown {
  return Object.entries(attrs ?? {})
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The locks of the overlay wrappers in `source` that hold no text, which no view shows. */
export function latexEmptyWrapperLocks(source: string): string[] {
  const locks: string[] = [];
  for (let at = source.indexOf("\\"); at >= 0; at = source.indexOf("\\", at + 1)) {
    const wrapper = latexBeamerInlineWrapper(source, at);
    if (wrapper && !wrapper.body.value)
      locks.push(`wrapper:${wrapper.attrs.prefix}…${wrapper.attrs.suffix}`);
  }
  return locks;
}

/** A Beamer block: a frame, block, columns, note or locked piece; null when it is none. */
export function parseLatexBeamerBlock(
  source: string,
  depth: number,
  beamer: LatexBeamerSetup,
  hooks: BeamerReader,
): JSONContent | null {
  if (depth >= 32) return null;
  // What the deck's mode does not print, or might not, stays exact locked source.
  if (hiddenModeEnd(source, 0, beamer) !== null) return lockedPiece(source, "setup");
  const shape = container(source, beamer);
  const head = shape && openingSource(source, shape);
  if (head && !shownInMode(maskLatexSource(head), beamer)) return lockedPiece(source, "setup");
  return shape ? project(source, shape, hooks) : beamerPiece(source, depth, beamer);
}

/** Presentation fields that follow the document's setup, not the block's own source. */
function ownLayout(layout: unknown): string {
  const {
    aspect: _aspect,
    align: _align,
    poster: _poster,
    ...own
  } = (layout ?? {}) as Record<string, unknown>;
  return JSON.stringify(own);
}

function titleContent(node: JSONContent) {
  const children = node.content;
  return children?.length === 1 && children[0]?.type === "paragraph"
    ? (children[0].content ?? [])
    : null;
}

/**
 * The block's source with only the changed slots rewritten: titles through the narrow inline
 * mapper, bodies through the nested document change, columns recursively. Null refuses.
 */
export function patchLatexBeamerBlock(
  raw: string,
  next: JSONContent,
  beamer: LatexBeamerSetup,
  hooks: LatexBeamerHooks,
): string | null {
  const kind = String(next.attrs?.layout?.kind ?? "");
  if (kind === "slideTitle") {
    // A title copied on its own: its source is the argument text.
    const range = trimmed(raw, 0, raw.length);
    const value = raw.slice(range.from, range.to);
    const old = hooks.parseInline(value);
    const content = titleContent(next);
    if (!old || !content) return null;
    const patched = hooks.patchInline(value, old, content);
    return patched === null ? null : raw.slice(0, range.from) + patched + raw.slice(range.to);
  }
  const shape = container(raw, beamer, kind);
  if (!shape || String(shape.layout.kind) !== kind) return null;
  if (
    next.attrs?.environment !== shape.environment ||
    ownLayout(next.attrs?.layout) !== ownLayout(withLock(raw, shape))
  )
    return null;
  const before = project(raw, shape, hooks).content ?? [];
  const after = next.content ?? [];
  // Each slot owns one node. Only the final body can grow to own the rest.
  const slots = shape.slots;
  if (
    after.length < slots.length ||
    (slots.at(-1)?.type !== "body" && after.length !== slots.length)
  )
    return null;
  const patches: { from: number; to: number; value: string }[] = [];
  for (const [index, slot] of slots.entries()) {
    const end = slot.type === "body" ? undefined : index + 1;
    const previous = before.slice(index, end);
    const changed = after.slice(index, end);
    const same =
      previous.length === changed.length &&
      previous.every((node, index) => hooks.signature(node) === hooks.signature(changed[index]!));
    if (same) continue;
    const value = raw.slice(slot.from, slot.to);
    // The slot's blocks are told apart by the edit's positions, never by equal content.
    const origins = latexSlicedOrigins(
      latexInnerOrigins(next),
      index,
      changed.length,
      index,
      previous.length,
    );
    let replacement: string | null = null;
    if (slot.type === "body") replacement = hooks.apply(value, changed, origins);
    else if (slot.type === "child") {
      const child = changed[0]!;
      latexWithInnerOrigins(child, origins?.inner[0] ?? null);
      if (child.attrs?.layout?.kind !== "slideColumn") return null;
      replacement = patchLatexBeamerBlock(value, child, beamer, hooks);
    } else if (slot.type === "title") {
      const title = changed[0]!;
      const owner = previous[0]!;
      if (
        title.type !== "latexScientific" ||
        title.attrs?.layout?.kind !== "slideTitle" ||
        title.attrs.layout.role !== slot.role
      )
        return null;
      const old = titleContent(owner);
      const content = titleContent(title);
      if (!old || !content) return null;
      replacement = hooks.patchInline(value, old, content);
    }
    if (replacement === null) return null;
    patches.push({ from: slot.from, to: slot.to, value: replacement });
  }
  let result = raw;
  for (const patch of patches.toSorted((left, right) => right.from - left.from))
    result = result.slice(0, patch.from) + patch.value + result.slice(patch.to);
  return result;
}

const OVERLAY_STYLE_COMMANDS = new Set([
  "textbf",
  "textit",
  "textsl",
  "textrm",
  "textsf",
  "texttt",
  "textsc",
  "textmd",
  "textup",
  "emph",
  "underline",
]);

/**
 * Commands that also take their overlay specification after the argument. Tectonic reads
 * `\only{x}<2>`, `\alert{x}<2>`, `\structure{x}<2>`, `\emph{x}<2>` and `\alt{a}{b}<2>` so, and
 * prints the `<2>` after `\uncover`, `\visible`, `\textbf` and the other wrappers as text.
 */
const TRAILING_SPECIFICATION = new Set(["only", "alert", "structure", "emph"]);

/** The overlay specification after TeX spaces from `at`, or null. */
function specificationAfter(source: string, at: number) {
  const from = skipSpaces(source, at);
  const to = overlaySpecification(source, from);
  return to === null ? null : { from, to, value: source.slice(from, to) };
}

function onslideModifierEnd(source: string, at: number) {
  const next = skipSpaces(source, at);
  return /^[+*]/u.test(source[next] ?? "") ? next + 1 : at;
}

/** A wrapper command at `at` with its specification, modifier and argument, or null. */
function beamerWrapperAt(source: string, at: number) {
  const command = /^\\([A-Za-z]+)(?![A-Za-z@])/u.exec(source.slice(at, at + 32));
  const name = command?.[1] ?? "";
  if (
    !command ||
    (!WRAPPER_COMMANDS.has(name) && !OVERLAY_STYLE_COMMANDS.has(name)) ||
    !beamerCommand(name)
  )
    return null;
  const start = at + command[0].length;
  const cursor = name === "onslide" ? onslideModifierEnd(source, start) : start;
  const leading = specificationAfter(source, cursor);
  const body = groupAfter(source, leading?.to ?? cursor);
  if (!body) return null;
  const trailing = specificationAfter(source, body.end);
  const consumed = trailing && TRAILING_SPECIFICATION.has(name) ? trailing : null;
  // Two specifications are not one Visual can show.
  if (leading && consumed) return null;
  if (!leading && !consumed && !WRAPPER_COMMANDS.has(name)) return null;
  const spec = leading ?? consumed;
  const end = consumed?.to ?? body.end;
  return {
    shown: !spec || latexOverlayModeVisibility(spec.value, reading?.mode ?? "beamer") === "shown",
    body: { from: body.from, to: body.to, end, value: body.value },
    attrs: {
      command: name,
      prefix: source.slice(at, body.from),
      suffix: source.slice(body.to, end),
    },
  };
}

/**
 * `\alert{…}`, `\only<2>{…}`, `\textbf<2>{…}`: content stays editable, the source around it exact.
 */
function latexBeamerInlineWrapper(source: string, at: number) {
  const wrapper = beamerWrapperAt(source, at);
  if (!wrapper?.shown) return null;
  return { body: wrapper.body, attrs: wrapper.attrs };
}

/** How many wrappers of each kind one text block has read so far. */
export type LatexWrapperRuns = Map<string, number>;

const wrapperKind = (type: string, attrs: object) => {
  const { run: _run, ...rest } = attrs as Record<string, unknown>;
  return `${type}${JSON.stringify(rest)}`;
};

/**
 * A color wrapper or a Beamer wrapper at `at`. Its `run` is how many equal wrappers with text
 * its block read before it. Keep identical commands distinct when deleting
 * the text between them would otherwise join runs with equal marks.
 */
function printedTitleWrapper(source: string, at: number) {
  const prefix = "\\texorpdfstring{";
  if (!source.startsWith(prefix, at)) return null;
  const printed = latexSourceArgument(source, at + prefix.length - 1);
  if (!printed || source[printed.end] !== "{") return null;
  const bookmark = latexSourceArgument(source, printed.end);
  if (!bookmark || /[\\{}%$#\r\n]/u.test(bookmark.value)) return null;
  return {
    body: { ...printed, end: bookmark.end },
    attrs: { command: "texorpdfstring", prefix, suffix: source.slice(printed.to, bookmark.end) },
  };
}

export function latexInlineWrapper(source: string, at: number, runs: LatexWrapperRuns) {
  const wrapper =
    latexInlineColor(source, at) ??
    printedTitleWrapper(source, at) ??
    latexBeamerInlineWrapper(source, at);
  if (!wrapper) return null;
  // An empty wrapper counts too: it stands in the text as its empty piece.
  const kind = wrapperKind(latexInlineWrapperMark(wrapper.attrs), wrapper.attrs);
  const run = runs.get(kind) ?? 0;
  runs.set(kind, run + 1);
  return run ? { ...wrapper, attrs: { ...wrapper.attrs, run } } : wrapper;
}

type WrapperMark = NonNullable<JSONContent["marks"]>[number];

/**
 * A wrapper with no text: a locked piece that writes nothing itself. It shows the source of the
 * empty wrapper, `inner`, and carries its mark with the marks around it, `outer`.
 */
export function latexEmptyWrapperNode(
  inner: WrapperMark,
  outer: readonly WrapperMark[],
): JSONContent {
  return {
    type: "latexInlineCommand",
    attrs: {
      name: LATEX_SOURCE_PIECE,
      argument: latexInlineWrapperSource(inner, "") ?? "",
      linkText: "",
      raw: "",
    },
    // From the outside in, as the reader nests them: two overlays stay in their order.
    marks: [...outer.filter((mark) => mark !== inner), inner],
  };
}

/** Whether `node` is a wrapper's empty piece. */
export const isLatexEmptyWrapper = (node: {
  readonly type?: string | { readonly name: string } | undefined;
  readonly attrs?: Record<string, unknown> | null | undefined;
  readonly marks?: readonly { readonly type: string | { readonly name: string } }[] | undefined;
}) =>
  (typeof node.type === "string" ? node.type : node.type?.name) === "latexInlineCommand" &&
  node.attrs?.name === LATEX_SOURCE_PIECE &&
  node.attrs.raw === "" &&
  (node.marks ?? []).some((mark) =>
    WRAPPER_MARKS.has(typeof mark.type === "string" ? mark.type : mark.type.name),
  );

/** The wrappers `node` stands in, each with its number: one key per wrapper in the source. */
export const latexWrapperKeys = (node: JSONContent) =>
  (node.marks ?? [])
    .filter((mark) => WRAPPER_MARKS.has(mark.type))
    .map((mark) => JSON.stringify(mark));

/** `node` without its wrappers' numbers: equal wrappers are matched by their place. */
export function latexWithoutWrapperRuns(node: JSONContent): JSONContent {
  if (!node.marks?.some((mark) => WRAPPER_MARKS.has(mark.type) && mark.attrs?.run !== undefined))
    return node;
  return {
    ...node,
    marks: node.marks.map((mark) => {
      if (!WRAPPER_MARKS.has(mark.type) || mark.attrs?.run === undefined) return mark;
      const { run: _run, ...attrs } = mark.attrs;
      return { ...mark, attrs };
    }),
  };
}
export const LATEX_WRAPPER_MARK_NAMES: readonly string[] = [
  "latexColor",
  "latexBackground",
  LATEX_BEAMER_MARK,
];
const WRAPPER_MARKS = new Set(LATEX_WRAPPER_MARK_NAMES);
const sameWrapper = (a: WrapperMark, b: WrapperMark) =>
  a.type === b.type &&
  (a.attrs?.run ?? null) === (b.attrs?.run ?? null) &&
  wrapperKind(a.type, a.attrs ?? {}) === wrapperKind(b.type, b.attrs ?? {});

/** A text block's inline content with each wrapper's `run` as reading its source gives it. */
function inlineWrapperRuns(children: readonly JSONContent[]): JSONContent[] | null {
  const runs: LatexWrapperRuns = new Map();
  let changed = false;
  let previous: { marks: readonly WrapperMark[]; written: readonly WrapperMark[] } = {
    marks: [],
    written: [],
  };
  const next = children.map((child) => {
    const marks = child.marks ?? [];
    const written = marks.map((mark) => {
      if (!WRAPPER_MARKS.has(mark.type)) return mark;
      // Text that continues a wrapper's own run belongs to it; any other starts a new one.
      const continued = previous.marks.findIndex((other) => sameWrapper(mark, other));
      if (continued >= 0) return previous.written[continued]!;
      const kind = wrapperKind(mark.type, mark.attrs ?? {});
      const run = runs.get(kind) ?? 0;
      runs.set(kind, run + 1);
      if ((mark.attrs?.run ?? 0) === run) return mark;
      const { run: _run, ...attrs } = mark.attrs ?? {};
      return { ...mark, attrs: run ? { ...attrs, run } : attrs };
    });
    previous = { marks, written };
    if (written.every((mark, index) => mark === marks[index])) return child;
    changed = true;
    return { ...child, marks: written };
  });
  return changed ? next : null;
}

/**
 * `content` with each wrapper's `run` as reading its source gives it, in the text blocks that
 * differ (`same`) from `before`'s, all of them without it. Text typed into a wrapper continues it.
 */
export function latexWrapperRuns(
  content: JSONContent,
  before?: JSONContent,
  same: (a: JSONContent, b: JSONContent) => boolean = (a, b) => a === b,
): JSONContent {
  const children = content.content;
  if (!children?.length) return content;
  if (children.some((child) => child.type === "text" || child.marks?.length)) {
    const runs = inlineWrapperRuns(children);
    return runs ? { ...content, content: runs } : content;
  }
  let changed = false;
  const next = children.map((child, index) => {
    const old = before?.content?.[index];
    if (old && same(old, child)) return child;
    const normal = latexWrapperRuns(child, old, same);
    if (normal !== child) changed = true;
    return normal;
  });
  return changed ? { ...content, content: next } : content;
}

export function latexInlineWrapperMark(attrs: { readonly command: string }): string {
  return "prefix" in attrs
    ? LATEX_BEAMER_MARK
    : attrs.command === "textcolor"
      ? "latexColor"
      : "latexBackground";
}

/** The source of a wrapper mark around already serialised `text`. */
export function latexInlineWrapperSource(
  mark: { readonly type: string; readonly attrs?: Record<string, unknown> },
  text: string,
): string | null {
  if (mark.type !== LATEX_BEAMER_MARK) return latexColorMarkSource(mark.attrs, text);
  const prefix = String(mark.attrs?.prefix ?? "");
  const suffix = String(mark.attrs?.suffix ?? "}");
  if (prefix === "\\texorpdfstring{")
    return /^\}\{[^\\{}%$#\r\n]*\}$/u.test(suffix) ? prefix + text + suffix : null;
  return /^\\[A-Za-z]+[^{}]*\{$/u.test(prefix) && /^\}(?:\s*<[^<>{}\r\n]*>)?$/u.test(suffix)
    ? `${prefix}${text}${suffix}`
    : null;
}

function overlayAtom(source: string, at: number, end: number, name: string) {
  return {
    end,
    node: {
      type: "latexInlineCommand",
      attrs: { name: LATEX_BEAMER_ATOM, argument: name, raw: source.slice(at, end) },
    },
  };
}

function alternatives(source: string, at: number, limit = Infinity) {
  const spec = specificationAfter(source, at);
  let end = spec?.to ?? at;
  const parts: string[] = [];
  while (parts.length < limit) {
    const group = groupAfter(source, end);
    if (!group) break;
    parts.push(group.value);
    end = group.end;
  }
  return { parts, end, spec };
}

/**
 * `\pause`, an `\onslide<…>` switch, `\alt` and `\temporal`: locked atoms with exact source. A
 * wrapper whose content the deck's mode may not print is one too.
 */
export function latexBeamerInlineAtom(
  source: string,
  at: number,
): { end: number; node: JSONContent } | null {
  const wrapper = beamerWrapperAt(source, at);
  if (wrapper) {
    return wrapper.shown ? null : overlayAtom(source, at, wrapper.body.end, wrapper.attrs.command);
  }
  const command = /^\\(pause|onslide|alt|temporal)(?![A-Za-z@])/u.exec(source.slice(at, at + 16));
  if (!command || !beamerCommand(command[1]!)) return null;
  const name = command[1]!;
  let end = at + command[0].length;
  if (name === "pause") {
    // TeX looks for the optional count past spaces and one line end.
    const next = skipSpaces(source, end);
    const count = source[next] === "[" ? latexSourceArgument(source, next, "[", "]") : null;
    if (count) end = count.end;
  } else if (name === "onslide") {
    end = onslideModifierEnd(source, end);
    end = specificationAfter(source, end)?.to ?? end;
    // `\onslide<2>{…}` is a wrapper, read before atoms.
    if (source[skipSpaces(source, end)] === "{") return null;
  } else {
    const count = name === "alt" ? 2 : 3;
    const { spec, parts, end: last } = alternatives(source, end, count);
    if (parts.length !== count) return null;
    end = last;
    // `\alt{a}{b}<2>` takes its specification last; `\temporal` does not.
    const trailing = spec || name !== "alt" ? null : specificationAfter(source, end);
    if (!spec && !trailing) return null;
    if (trailing) end = trailing.to;
  }
  return overlayAtom(source, at, end, name);
}

/** What a locked overlay atom shows: its kind and the content of its alternatives. */
export function latexBeamerAtomParts(raw: string): { kind: string; parts: string[] } {
  const kind = /^\\([A-Za-z]+)/u.exec(raw)?.[1] ?? "";
  const parts =
    kind === "alt" || kind === "temporal" ? alternatives(raw, kind.length + 1).parts : [];
  return { kind, parts };
}

/**
 * Where a Beamer block starts in a body scan: `\frame{…}` and `\note{…}` end at their closing
 * brace, so the next frame or note is a block of its own. Returns the block's end.
 */
export function latexBeamerBlockEnd(
  source: string,
  at: number,
  beamer: LatexBeamerSetup,
): number | null {
  const hidden = hiddenModeEnd(source, at, beamer);
  if (hidden !== null) return hidden;
  // Beamer reads `[options]` after `\tableofcontents`, across one line end.
  if (/^\\tableofcontents(?![A-Za-z@])/u.test(source.slice(at, at + 17))) {
    if (!beamerCommand("tableofcontents", beamer)) return null;
    const end = at + "\\tableofcontents".length;
    const next = skipSpaces(source, end);
    if (source[next] !== "[") return end;
    return latexSourceArgument(source, next, "[", "]")?.end ?? null;
  }
  const command = /^\\(frame|note)(?![A-Za-z@])/u.exec(source.slice(at, at + 8));
  if (!command || !beamerCommand(command[1]!, beamer)) return null;
  const head = scanArguments(source, at + command[0].length);
  return head ? (groupAfter(source, head.at)?.end ?? null) : null;
}
