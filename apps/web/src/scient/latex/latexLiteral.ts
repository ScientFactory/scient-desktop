import { latexExamNested } from "./latexExamSettings";
import { latexWithoutComments } from "./latexSourceSyntax";
import { latexColorCss, latexDocumentColors, latexColorBoxOpening } from "./latexColorBoxes";

/**
 * Literal contents never enter the prose, structure or package-command grammar. Any
 * delimiter may follow optional spaces. As TeX reads braces: listings ends `{` at the
 * first `}`, minted takes a balanced group and `\\verb` uses `{` as an ordinary delimiter.
 */
export function inlineLatexLiteral(source: string, from = 0) {
  const command = /^\\(verb|lstinline|mintinline)(?![A-Za-z])(\*)?/u.exec(source.slice(from));
  if (!command) return null;
  const name = command[1]!;
  if (command[2] && name !== "verb") return null;
  const gap = (at: number) => at + /^[\t ]*/u.exec(source.slice(at))![0].length;
  let opening = gap(from + command[0].length);
  let options = "",
    language = "";
  if (name !== "verb") {
    const optional = group(source, opening, "[", "]");
    if (
      source[opening] === "[" &&
      (!optional || /[\r\n]/u.test(source.slice(opening, optional.end)))
    )
      return null;
    if (optional) opening = gap(optional.end);
    options = optional ? source.slice(optional.from, optional.to) : "";
  }
  if (name === "mintinline") {
    const range = group(source, opening);
    language = range ? source.slice(range.from, range.to) : "";
    if (!range || !/^[\w#+.-]+$/u.test(language)) return null;
    opening = gap(range.end);
  }
  const delimiter = source[opening];
  if (!delimiter || /\s/u.test(delimiter) || (name === "verb" && /[A-Za-z*]/u.test(delimiter)))
    return null;
  const braced = delimiter === "{" && name !== "verb";
  let closing = -1;
  if (braced && name === "mintinline") {
    for (let at = opening + 1, depth = 1; at < source.length; at++) {
      if (source[at] === "{") depth++;
      else if (source[at] === "}" && --depth === 0) {
        closing = at;
        break;
      }
    }
  } else closing = source.indexOf(braced ? "}" : delimiter, opening + 1);
  if (closing < 0 || /[\r\n]/u.test(source.slice(opening + 1, closing))) return null;
  return {
    name,
    from: opening + 1,
    to: closing,
    end: closing + 1,
    starred: !!command[2],
    delimiter,
    /** `{…}` read as listings or minted read it, not as a pair of `{` delimiters. */
    braced,
    /** The command with its options, language and spaces, up to the opening delimiter. */
    prefix: source.slice(from, opening),
    text: source.slice(opening + 1, closing),
    /** The text of the local options, without brackets. */
    options,
    language,
  };
}

/** A `\\verb`-like command whose literal span cannot be bounded the way TeX reads it. */
export function unboundedInlineLatexLiteral(source: string, from = 0) {
  return (
    /^\\(verb|lstinline|mintinline)(?![A-Za-z])/u.test(source.slice(from)) &&
    !inlineLatexLiteral(source, from)
  );
}

/**
 * Inline code may change its delimiter only where verbatim reading works: in running text,
 * not in a heading, a mark's command argument or an algorithm row's argument.
 */
export function inlineLatexLiteralOutsideArguments(
  position: { depth: number; node: (depth: number) => { type: { name: string } } },
  node: { marks: readonly unknown[] },
) {
  if (node.marks.length) return false;
  for (let depth = position.depth; depth >= 0; depth--)
    if (
      !["doc", "paragraph", "bulletList", "orderedList", "listItem", "latexScientific"].includes(
        position.node(depth).type.name,
      )
    )
      return false;
  return true;
}

const balancedBraces = (text: string) => {
  let depth = 0;
  for (const character of text) {
    if (character === "{") depth++;
    else if (character === "}" && --depth < 0) return false;
  }
  return depth === 0;
};

/**
 * Source for edited inline code. The original delimiter stays while the text allows it;
 * a brace form changes to a character delimiter only where `delimiterChange` says the
 * command does not sit in another command's argument, where verbatim cannot change.
 */
export function inlineLatexLiteralSource(text: string, raw: string, delimiterChange = true) {
  if (/[\r\n]/u.test(text)) return null;
  // Protection changes expansion, not the code: it stays in front of the same command.
  const protection = /^(?:\\protect(?![A-Za-z])[\t\r\n ]*)+/u.exec(raw)?.[0] ?? "";
  const original = inlineLatexLiteral(raw, protection.length);
  if (raw && !original) return null;
  if (original?.text === text && original.end === raw.length) return raw;
  const prefix = protection + (original?.prefix ?? "\\verb");
  if (original?.braced) {
    const fits = original.name === "mintinline" ? balancedBraces(text) : !text.includes("}");
    if (fits) return `${prefix}{${text}}`;
    if (!delimiterChange) return null;
  }
  const delimiter = [
    original?.braced ? undefined : original?.delimiter,
    "|",
    "!",
    "/",
    "+",
    ";",
    ":",
    "?",
    "@",
    "=",
    "-",
    "~",
  ].find((candidate) => candidate && !text.includes(candidate));
  return delimiter ? `${prefix}${delimiter}${text}${delimiter}` : null;
}

function group(source: string, from: number, open = "{", close = "}") {
  if (source[from] !== open) return null;
  let depth = 1,
    braces = 0;
  for (let at = from + 1; at < source.length; at++) {
    if (source[at] === "\\") at++;
    else if (open === "[" && source[at] === "{") braces++;
    else if (open === "[" && source[at] === "}") braces--;
    else if (braces === 0 && source[at] === open) depth++;
    else if (braces === 0 && source[at] === close && --depth === 0)
      return { from: from + 1, to: at, end: at + 1 };
  }
  return null;
}

function literalOptions(source: string, from = 0, to = source.length, allowFlags = false) {
  const clean = latexWithoutComments(source);
  const entries = new Map<string, { value: string; from: number; to: number }>();
  let cursor = from;
  while (cursor < to) {
    while (/[\s,]/u.test(clean[cursor] ?? "") && cursor < to) cursor++;
    if (cursor === to) break;
    const key = (allowFlags ? /^[A-Za-z][A-Za-z ]*\s*(?:=|(?=,|$))/u : /^[A-Za-z]+\s*=/u).exec(
      clean.slice(cursor, to),
    );
    if (!key) return null;
    const name = key[0].split("=")[0]!.trim();
    cursor += key[0].length;
    if (!key[0].includes("=")) {
      entries.set(name, { value: "true", from: cursor, to: cursor });
      continue;
    }
    while (/\s/u.test(clean[cursor] ?? "") && cursor < to) cursor++;
    const start = cursor;
    let depth = 0;
    for (; cursor < to; cursor++) {
      if (clean[cursor] === "\\") cursor++;
      else if (clean[cursor] === "{") depth++;
      else if (clean[cursor] === "}") depth--;
      else if (clean[cursor] === "," && depth === 0) break;
      if (depth < 0) return null;
    }
    if (depth !== 0) return null;
    let valueTo = cursor;
    while (valueTo > start && /\s/u.test(clean[valueTo - 1]!)) valueTo--;
    const braced = group(clean, start);
    const valueFrom = braced?.end === valueTo ? braced.from : start;
    if (braced?.end === valueTo) valueTo = braced.to;
    entries.set(name, { value: clean.slice(valueFrom, valueTo), from: valueFrom, to: valueTo });
  }
  return entries;
}

/** Block environments whose body is literal text edited in place. */
export const LATEX_LITERAL_BLOCK_ENVIRONMENTS: ReadonlySet<string> = new Set([
  "verbatim",
  "verbatim*",
  "lstlisting",
  "tcblisting",
  "minted",
  "Verbatim",
  "Verbatim*",
]);

/** An optional argument may follow its command on the next line, never after a blank line. */
const ARGUMENT_GAP = /^[\t ]*(?:\r?\n[\t ]*)?/u;

export function latexLiteralBlock(source: string, from = 0) {
  const opening = /^\\begin\{(verbatim\*?|Verbatim\*?|lstlisting|tcblisting|minted)\}/u.exec(
    source.slice(from),
  );
  if (!opening) return null;
  const environment = opening[1]!;
  let bodyFrom = from + opening[0].length;
  let options = new Map<string, { value: string; from: number; to: number }>();
  let language: { value: string; from: number; to: number } | undefined;
  let box: ReturnType<typeof latexColorBoxOpening> = null;
  let boxTitle: { value: string; from: number; to: number } | undefined;
  if (environment === "tcblisting") {
    const gap = /^\s*/u.exec(source.slice(bodyFrom))![0];
    const openingOptions = group(source, bodyFrom + gap.length);
    const parsed =
      openingOptions && literalOptions(source, openingOptions.from, openingOptions.to, true);
    if (
      !parsed ||
      !openingOptions ||
      parsed.get("listing only")?.value !== "true" ||
      (parsed.get("listing engine")?.value ?? "listings") !== "listings"
    )
      return null;
    const listing = parsed.get("listing options");
    const listingOptions = listing
      ? literalOptions(source, listing.from, listing.to)
      : new Map<string, { value: string; from: number; to: number }>();
    if (!listingOptions) return null;
    options = listingOptions;
    const frame = [...parsed].filter(
      ([key]) => !["listing only", "listing engine", "listing options"].includes(key),
    );
    box = latexColorBoxOpening(
      `\\begin{tcolorbox}[${frame.map(([key, entry]) => `${key}={${entry.value}}`).join(",")}]\\end{tcolorbox}`,
    );
    if (!box) return null;
    boxTitle = parsed.get("title");
    bodyFrom = openingOptions.end;
  }
  if (environment === "lstlisting" || environment.startsWith("Verbatim")) {
    // listings and fancyvrb read options only on the opening line; a bracket on the
    // next line is printed as code.
    const at = bodyFrom + /^[\t ]*/u.exec(source.slice(bodyFrom))![0].length;
    const optional = group(source, at, "[", "]");
    const parsed =
      optional && literalOptions(source, optional.from, optional.to, environment !== "lstlisting");
    if (source[at] === "[" && !parsed) return null;
    if (optional && parsed) {
      options = parsed;
      bodyFrom = optional.end;
    }
  }
  if (environment === "minted") {
    let at = bodyFrom + ARGUMENT_GAP.exec(source.slice(bodyFrom))![0].length;
    const optional = group(source, at, "[", "]");
    if (source[at] === "[" && !optional) return null;
    if (optional) {
      const parsed = literalOptions(source, optional.from, optional.to, true);
      if (!parsed) return null;
      options = parsed;
      at = optional.end + ARGUMENT_GAP.exec(source.slice(optional.end))![0].length;
    }
    const name = group(source, at);
    if (!name || !/^[\w#+.-]+$/u.test(source.slice(name.from, name.to))) return null;
    language = { value: source.slice(name.from, name.to), from: name.from, to: name.to };
    bodyFrom = name.end;
  }
  const firstBreak = /^[\t ]*\r?\n/u.exec(source.slice(bodyFrom));
  if (firstBreak) bodyFrom += firstBreak[0].length;
  // Every one of these packages ends the body at the first `\end{name}`, wherever it
  // stands in a line. Visual reads only a closing line of its own.
  const closing = `\\end{${environment}}`;
  const at = source.indexOf(closing, bodyFrom);
  if (at < 0) return null;
  const lineFrom = source.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = source.indexOf("\n", at);
  if (
    source.slice(Math.max(lineFrom, bodyFrom), at).trim() ||
    source.slice(at + closing.length, lineEnd < 0 ? source.length : lineEnd).trim()
  )
    return null;
  let bodyTo = Math.max(lineFrom, bodyFrom);
  if (bodyTo > bodyFrom && source[bodyTo - 1] === "\n") {
    bodyTo--;
    if (source[bodyTo - 1] === "\r") bodyTo--;
  }
  return {
    environment,
    bodyFrom,
    bodyTo,
    /** Where the closing line starts; an empty body with no line of its own starts there too. */
    closingLineFrom: Math.max(lineFrom, bodyFrom),
    end: at + closing.length,
    options,
    box,
    boxTitle,
    language,
  };
}

/** A minted `listing` float: one code block with an optional plain caption and label. */
function latexLiteralFloat(source: string) {
  const opening = /^\\begin\{listing\}(?:\[([htbpH!]*)\])?/u.exec(source);
  const closing = "\\end{listing}";
  if (!opening || !source.endsWith(closing)) return null;
  const end = source.length - closing.length;
  let at = opening[0].length,
    block: ReturnType<typeof latexLiteralBlock> = null,
    captionFirst = false;
  let caption: { value: string; from: number; to: number } | undefined,
    label: { value: string; from: number; to: number } | undefined;
  for (;;) {
    at += /^\s*/u.exec(source.slice(at))![0].length;
    if (at >= end) break;
    const centering = /^\\centering(?![A-Za-z])/u.exec(source.slice(at));
    if (centering) {
      at += centering[0].length;
      continue;
    }
    const command = /^\\(caption|label)(?![A-Za-z])\s*/u.exec(source.slice(at));
    if (command) {
      const argument = group(source, at + command[0].length);
      if (!argument) return null;
      const value = { value: source.slice(argument.from, argument.to), ...argument };
      if (command[1] === "caption") {
        if (caption) return null;
        caption = value;
        captionFirst = !block;
      } else {
        if (label || !/^[^{}\\%\s#$&~^]+$/u.test(value.value)) return null;
        label = value;
      }
      at = argument.end;
      continue;
    }
    if (block) return null;
    block = latexLiteralBlock(source, at);
    if (!block || block.environment !== "minted" || block.end > end) return null;
    at = block.end;
  }
  return block && (!label || caption)
    ? { block, caption, label, placement: opening[1] ?? null, captionFirst }
    : null;
}

/** A literal block filling `source`, directly or as the code of a listing float. */
export function latexLiteralObject(source: string) {
  const float = latexLiteralFloat(source);
  const block = float?.block ?? latexLiteralBlock(source);
  if (!block || (!float && block.end !== source.length)) return null;
  // Only listings has caption and label keys; fancyvrb's and minted's `label` is frame text.
  const listings = block.environment === "lstlisting" || block.environment === "tcblisting";
  return {
    ...block,
    float,
    caption: (listings ? block.options.get("caption") : undefined) ?? float?.caption,
    label: (listings ? block.options.get("label") : undefined) ?? float?.label,
  };
}

/** Code read from another file: shown as a reference to that file, never edited here. */
export function latexLiteralFileInput(source: string, from = 0) {
  const command = /^\\(inputminted|lstinputlisting|verbatiminput|VerbatimInput)(?![A-Za-z])/u.exec(
    source.slice(from),
  );
  if (!command) return null;
  let at = from + command[0].length;
  const skip = () => (at += ARGUMENT_GAP.exec(source.slice(at))![0].length);
  skip();
  const optional = group(source, at, "[", "]");
  if (source[at] === "[" && !optional) return null;
  if (optional) {
    if (command[1] === "verbatiminput") return null;
    at = optional.end;
    skip();
  }
  let language = "";
  if (command[1] === "inputminted") {
    const name = group(source, at);
    if (!name || !/^[\w#+.-]+$/u.test(source.slice(name.from, name.to))) return null;
    language = source.slice(name.from, name.to);
    at = name.end;
    skip();
  }
  const file = group(source, at);
  const path = file && source.slice(file.from, file.to).trim();
  if (!file || !path || /[{}\\%]/u.test(path)) return null;
  const options = optional && literalOptions(source, optional.from, optional.to, true);
  const languageOption = options?.get("language")?.value.replace(/^\[[^\]]*\]/u, "");
  const listing = command[1] === "lstinputlisting";
  return {
    command: command[1]!,
    end: file.end,
    path,
    language:
      language || (languageOption && /^[\w#+.-]+$/u.test(languageOption) ? languageOption : ""),
    /** An included listing's caption and label number it like `lstlisting`. */
    caption: listing ? options?.get("caption") : undefined,
    label: listing ? options?.get("label") : undefined,
    /** Options Visual cannot read may hold a caption that changes later numbers. */
    optionsUnread: listing && !!optional && !options,
  };
}

/** Preserve offsets and line boundaries while excluding literal code from command scans. */
export function activeLatexSource(source: string) {
  let result = "",
    cursor = 0,
    skip = 0;
  for (const token of source.matchAll(/\\([A-Za-z]+|[^\r\n])|%/gu)) {
    const at = token.index;
    if (at < skip) continue;
    if (token[0] === "%") {
      const end = source.indexOf("\n", at);
      skip = end < 0 ? source.length : end + 1;
      continue;
    }
    const inline = ["verb", "lstinline", "mintinline"].includes(token[1] ?? "")
      ? inlineLatexLiteral(source, at)
      : null;
    const block = token[1] === "begin" ? latexLiteralBlock(source, at) : null;
    if (!inline && !block) continue;
    const from = inline ? at : block!.bodyFrom;
    const to = inline?.end ?? block!.bodyTo;
    result += source.slice(cursor, from) + source.slice(from, to).replace(/[^\r\n]/g, " ");
    cursor = to;
    skip = inline?.end ?? block!.end;
  }
  return result + source.slice(cursor);
}

export function latexListingDefaults(preamble: string) {
  const clean = latexWithoutComments(activeLatexSource(preamble));
  const options = new Map<string, string>();
  let skip = 0,
    depth = 0;
  for (const match of clean.matchAll(/\\([A-Za-z]+|[^\r\n])|[{}]/gu)) {
    if (match.index < skip) continue;
    if (match[0] === "{") depth++;
    else if (match[0] === "}") depth--;
    if (depth !== 0 || match[1] !== "lstset") continue;
    const opening = match.index + match[0].length;
    const gap = /^\s*/u.exec(clean.slice(opening))![0];
    const range = group(clean, opening + gap.length);
    const entries = range && literalOptions(clean, range.from, range.to);
    if (!range || !entries) return null;
    skip = range.end;
    for (const [name, entry] of entries) options.set(name, entry.value);
  }
  return options;
}

/**
 * Keys that make code text active TeX (escapes, math, command characters, TeX comments,
 * delimiters with their own TeX): such code is shown but locked.
 */
const ACTIVE_KEYS = {
  listings: /^(?:escapeinside|escapechar|escapebegin|escapeend|mathescape|texcl|moredelim)$/u,
  fancyvrb: /^(?:commandchars|codes\*?)$/u,
  minted: /^(?:escapeinside|mathescape|texcomments|texcl|commandchars|codes\*?)$/u,
};
/** Keys that print only some lines: the drawing would differ, so the code opens as source. */
const LINE_KEYS = /^(?:firstline|lastline|linerange)$/u;
/** Either kind written anywhere Visual does not read as settings. */
const UNREAD_KEYS = {
  listings: {
    locked: /\b(?:escapeinside|escapechar|escapebegin|escapeend|mathescape|texcl|moredelim)\b/u,
    source: /\b(?:firstline|lastline|linerange)\b/u,
  },
  fancyvrb: {
    locked: /\b(?:commandchars|codes)\b|\\(?:Recustom|Define)VerbatimEnvironment\b/u,
    source: /\b(?:firstline|lastline)\b/u,
  },
  minted: {
    locked:
      /\b(?:escapeinside|mathescape|texcomments|texcl|commandchars|codes)\b|\\(?:newminted|newmint|newmintedfile)\b/u,
    source: /\b(?:firstline|lastline)\b/u,
  },
};
const unreadState = (keys: { locked: RegExp; source: RegExp }, text: string) =>
  keys.source.test(text) ? "source" : keys.locked.test(text) ? "locked" : null;
const set = (value: string) => !["", "false", "{}"].includes(value.trim());
/** "source" when only some lines print, "locked" when TeX is active, else null. */
const optionState = (pattern: RegExp, key: string, value: string) =>
  !set(value) ? null : LINE_KEYS.test(key) ? "source" : pattern.test(key) ? "locked" : null;
const worse = (a: "source" | "locked" | null, b: "source" | "locked" | null) =>
  a === "source" || b === "source" ? "source" : (a ?? b);

/**
 * Settings read in order: `lstset`, `fvset`, `setminted` and `setmintedinline`, the minted
 * ones for one language under `setminted[python]`; null when a value cannot be read.
 */
function literalSettings(preamble: string) {
  const clean = latexWithoutComments(activeLatexSource(preamble));
  const read = new Map<string, Map<string, string> | null>([
    ["lstset", new Map()],
    ["fvset", new Map()],
  ]);
  // listings settings and style definitions in order: a style applies as defined when used.
  const listings: { style: string | null; values: Map<string, string> | null }[] = [];
  let unread = "",
    cursor = 0,
    depth = 0;
  for (const match of clean.matchAll(/\\([A-Za-z]+|[^\r\n])|[{}]/gu)) {
    if (match.index < cursor) continue;
    if (match[0] === "{") depth++;
    else if (match[0] === "}") depth--;
    const name = match[1] ?? "";
    if (
      depth !== 0 ||
      !["lstset", "lstdefinestyle", "fvset", "setminted", "setmintedinline"].includes(name)
    )
      continue;
    let at = match.index + match[0].length;
    const skip = () => (at += /^\s*/u.exec(clean.slice(at))![0].length);
    skip();
    const style = name === "lstdefinestyle" ? group(clean, at) : null;
    if (style) {
      at = style.end;
      skip();
    }
    const language = name.startsWith("setminted") ? group(clean, at, "[", "]") : null;
    if (language) {
      at = language.end;
      skip();
    }
    const range = group(clean, at);
    const entries = range && literalOptions(clean, range.from, range.to, true);
    unread += clean.slice(cursor, match.index);
    cursor = range?.end ?? at;
    const values = entries && new Map([...entries].map(([key, entry]) => [key, entry.value]));
    if (name === "lstdefinestyle") {
      if (style) listings.push({ style: clean.slice(style.from, style.to).trim(), values });
      continue;
    }
    if (name === "lstset") listings.push({ style: null, values });
    const key = language
      ? `${name}[${clean.slice(language.from, language.to).trim().toLowerCase()}]`
      : name;
    const target = read.has(key) ? read.get(key)! : new Map<string, string>();
    if (values && target) for (const [option, value] of values) target.set(option, value);
    read.set(key, values ? target : null);
  }
  unread += clean.slice(cursor);
  return { read, listings, unread };
}

/** Commands in a document body that set code options, with their arguments. */
const BODY_SETTINGS =
  /\\(?:lstset|lstdefinestyle|lstdefinelanguage|setminted|setmintedinline|fvset|newminted|newmint|newmintinline|newmintedfile|(?:Define|Recustom)Verbatim(?:Environment|Command)|CustomVerbatimCommand)(?![A-Za-z])/gu;

/** Commands in a preamble that set code options, read in order. */
const PREAMBLE_SETTINGS =
  /\\(?:lstset|lstdefinestyle|fvset|setminted|setmintedinline)(?![A-Za-z])/gu;

/** Settings read from one place; `proved: false` when TeX does not certainly run them there. */
type LiteralLayer = ReturnType<typeof literalSettings> & { proved?: boolean };

/**
 * Whether TeX certainly runs what stands at a place of `clean`: outside every condition, group,
 * environment (the document's own excepted) and argument, as the exam settings are read.
 */
function settingRuns(clean: string): (index: number) => boolean {
  const masked = clean.replace(/\\(?:begin|end)\s*\{\s*document\s*\}/gu, (text) =>
    " ".repeat(text.length),
  );
  const nested = latexExamNested(masked);
  return (index) => !nested(index);
}

/** Each command of `pattern` in `clean` with its arguments: where it starts and ends. */
function settingCommands(clean: string, pattern: RegExp) {
  const found: { at: number; end: number }[] = [];
  for (const match of clean.matchAll(pattern)) {
    let at = match.index + match[0].length;
    for (let count = 0; count < 4; count++) {
      at += /^\s*/u.exec(clean.slice(at))![0].length;
      const argument = group(clean, at, "[", "]") ?? group(clean, at);
      if (argument) at = argument.end;
      // An argument that does not close leaves the rest unread.
      else if (/^[[{]/u.test(clean.slice(at))) at = clean.length;
      if (!argument) break;
    }
    found.push({ at: match.index, end: at });
  }
  return found;
}

/**
 * A preamble's code settings: those TeX certainly runs, read in order, then each other one on
 * its own, which can only make the code stricter.
 */
function preambleSettings(preamble: string): LiteralLayer[] {
  const clean = latexWithoutComments(activeLatexSource(preamble));
  const runs = settingRuns(clean);
  const skipped = settingCommands(clean, PREAMBLE_SETTINGS).filter(({ at }) => !runs(at));
  let proved = clean;
  for (const { at, end } of skipped)
    proved =
      proved.slice(0, at) + clean.slice(at, end).replace(/[^\r\n]/gu, " ") + proved.slice(end);
  return [
    literalSettings(proved),
    ...skipped.map(({ at, end }) => ({ ...literalSettings(clean.slice(at, end)), proved: false })),
  ];
}

/** Each code setting in a document body, read on its own, with whether TeX certainly runs it. */
function bodySettings(body: string) {
  const result: { at: number; settings: LiteralLayer }[] = [];
  if (
    !/\\(?:lst|setminted|fvset|newmint|DefineVerbatim|RecustomVerbatim|CustomVerbatim)/u.test(body)
  )
    return result;
  const clean = latexWithoutComments(activeLatexSource(body));
  const runs = settingRuns(clean);
  for (const { at, end } of settingCommands(clean, BODY_SETTINGS)) {
    const settings = literalSettings(clean.slice(at, end));
    result.push({ at, settings: { ...settings, proved: runs(at) } });
  }
  return result;
}

/** The code settings of the document being read; inline readers do not carry the setup. */
let reading: {
  preamble: string;
  body: string;
  settings?: LiteralLayer[];
  bodySettings?: ReturnType<typeof bodySettings>;
  /** The source whose text from `offset` on is `body`, and where in `body` code is read. */
  origin?: { source: string; offset: number };
  place?: number;
} | null = null;

/**
 * Reads with a document's code settings: its `preamble` in order, and each setting in its
 * `body` before the code; one in a group or an argument can only make the code stricter.
 * An outer read keeps its own settings.
 */
export function withLatexLiteralSettings<T>(
  preamble: string,
  body: string,
  read: () => T,
  origin?: { source: string; offset: number },
): T {
  if (reading) return read();
  reading = { preamble, body, ...(origin ? { origin } : {}) };
  try {
    return read();
  } finally {
    reading = null;
  }
}

/** Reads code that ends by `to` in `source`: only body settings before `to` count for it. */
export function withLatexLiteralPlace<T>(source: string, to: number, read: () => T): T {
  const context = reading;
  if (context?.origin?.source !== source || context.place !== undefined) return read();
  context.place = to - context.origin.offset;
  try {
    return read();
  } finally {
    delete context.place;
  }
}

/**
 * How code must be shown: "source" when it prints only some of its lines, "locked" when TeX
 * is active in it or the settings in force cannot be read, else null. Local options, the
 * document's defaults (minted ones for the code's language too) and body settings before the
 * code's place (else `raw`'s last place; else all of them) count.
 */
function literalState(
  family: "listings" | "fancyvrb" | "minted",
  local: ReadonlyMap<string, { value: string }> | null,
  language: string,
  inline: boolean,
  raw: string,
): "source" | "locked" | null {
  if (!local) return "locked";
  const context = reading;
  const preamble = context
    ? (context.settings ??= preambleSettings(context.preamble))
    : [literalSettings("")];
  const place = context?.place ?? (context && raw ? context.body.lastIndexOf(raw) : -1);
  const layers = [
    ...preamble,
    ...(context ? (context.bodySettings ??= bodySettings(context.body)) : [])
      .filter((entry) => place < 0 || entry.at < place)
      .map((entry) => entry.settings),
  ];
  const own = [...local].map(([key, entry]) => [key, entry.value] as const);
  if (family === "listings") return listingsState(layers, own);
  const minted = family === "minted";
  const name = language.toLowerCase();
  // minted: a language's settings override the global ones, inline ones override both.
  const keys = [
    "fvset",
    ...(minted ? ["setminted", `setminted[${name}]`] : []),
    ...(minted && inline ? ["setmintedinline", `setmintedinline[${name}]`] : []),
  ];
  const pattern = minted ? ACTIVE_KEYS.minted : ACTIVE_KEYS.fancyvrb;
  // The preamble's settings resolve in order under the local options; a body one may hold too.
  return layers.reduce<"source" | "locked" | null>((result, layer, index) => {
    const unread = worse(
      unreadState(UNREAD_KEYS.fancyvrb, layer.unread),
      minted ? unreadState(UNREAD_KEYS.minted, layer.unread) : null,
    );
    const maps = keys.map((key) =>
      layer.read.has(key) ? layer.read.get(key)! : new Map<string, string>(),
    );
    if (maps.some((map) => !map)) return worse(result, worse(unread, "locked"));
    const entries = maps.flatMap((map) => [...map!]);
    const resolved = index === 0 ? new Map([...entries, ...own]) : entries;
    return [...resolved].reduce<"source" | "locked" | null>(
      (state, [key, value]) => worse(state, optionState(pattern, key, value)),
      worse(result, unread),
    );
  }, null);
}

/**
 * listings settings resolved in order, a style as defined where it is used. A style reached
 * again through itself, or too much expansion, opens the code as source; an unknown or
 * unreadable one locks it, as does a style named where Visual does not read settings.
 */
function listingsState(
  layers: readonly LiteralLayer[],
  own: readonly (readonly [string, string])[],
): "source" | "locked" | null {
  type Style = Map<string, string> | null;
  // A definition not known to hold (in a group or a macro) may hold anywhere after it.
  const styles = new Map<string, Style>();
  const unproved = new Map<string, Style[]>();
  const every = new Map<string, Style[]>();
  const inForce = (name: string) => [
    styles.has(name) ? styles.get(name)! : null,
    ...(unproved.get(name) ?? []),
  ];
  const anyDefinition = (name: string) => every.get(name) ?? [null];
  let result: "source" | "locked" | null = null;
  let budget = 1000;
  const apply = (
    entries: Iterable<readonly [string, string]>,
    into: Map<string, string>,
    chain: readonly string[],
    lookup: (name: string) => readonly Style[],
  ) => {
    for (const [key, value] of entries) {
      const name = value.trim();
      if (key !== "style") into.set(key, value);
      else if (chain.includes(name) || --budget < 0) result = worse(result, "source");
      else {
        const found = lookup(name);
        if (found.some((style) => !style)) result = worse(result, "locked");
        if (found.length === 1 && found[0]) apply(found[0], into, [...chain, name], lookup);
        // Which definition holds is not known: each counts only where it is stricter.
        else
          for (const style of found) {
            const reached = new Map<string, string>();
            if (style) apply(style, reached, [...chain, name], lookup);
            for (const [option, set] of reached)
              if (optionState(ACTIVE_KEYS.listings, option, set)) into.set(option, set);
          }
      }
    }
  };
  const stateOf = (options: ReadonlyMap<string, string>) =>
    [...options].reduce<"source" | "locked" | null>(
      (state, [key, value]) => worse(state, optionState(ACTIVE_KEYS.listings, key, value)),
      null,
    );
  const options = new Map<string, string>();
  const anywhere: (readonly (readonly [string, string])[])[] = [];
  const define = (style: string, values: Style, proved: boolean) => {
    every.set(style, [...(every.get(style) ?? []), values]);
    if (proved) styles.set(style, values);
    else unproved.set(style, [...(unproved.get(style) ?? []), values]);
  };
  // A definition TeX may or may not run may hold wherever its style is used, before it too.
  for (const layer of layers)
    if (layer.proved === false)
      for (const entry of layer.listings)
        if (entry.style !== null) define(entry.style, entry.values, false);
  for (const layer of layers) {
    const proved = layer.proved !== false;
    for (const entry of layer.listings)
      if (entry.style !== null) {
        if (proved) define(entry.style, entry.values, true);
      } else if (!entry.values) result = worse(result, "locked");
      else if (proved) apply(entry.values, options, [], inForce);
      else anywhere.push([...entry.values]);
    result = worse(result, unreadState(UNREAD_KEYS.listings, layer.unread));
    // A style named in text not read as settings, such as a macro's body, may apply.
    for (const named of layer.unread.matchAll(/\bstyle\s*=\s*\{?\s*([^,{}\s]+)/gu))
      anywhere.push([["style", named[1]!]]);
  }
  // Those may act anywhere up to the code, with any definition seen: only the stricter counts.
  for (const entries of anywhere) {
    const reached = new Map<string, string>();
    apply(entries, reached, [], anyDefinition);
    result = worse(result, stateOf(reached));
  }
  apply(own, options, [], inForce);
  return worse(result, stateOf(options));
}

/** Whether inline code must stay locked: TeX may be active in it; see `literalState`. */
export function latexInlineLiteralLocked(
  literal: NonNullable<ReturnType<typeof inlineLatexLiteral>>,
  raw: string,
) {
  if (literal.name === "verb") return false;
  const local = literal.options
    ? literalOptions(literal.options, 0, literal.options.length, true)
    : new Map<string, { value: string }>();
  const family = literal.name === "lstinline" ? "listings" : "minted";
  return literalState(family, local, literal.language, true, raw) !== null;
}

/** How a code block's body must be shown; see `literalState`. */
export function latexLiteralBlockState(
  environment: string,
  options: ReadonlyMap<string, { value: string }>,
  language: string,
  raw: string,
) {
  if (environment === "verbatim" || environment === "verbatim*") return null;
  const family =
    environment === "lstlisting" || environment === "tcblisting"
      ? "listings"
      : environment === "minted"
        ? "minted"
        : "fancyvrb";
  return literalState(family, options, language, false, raw);
}

const colors: Record<string, readonly number[]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
  cyan: [0, 255, 255],
  magenta: [255, 0, 255],
  yellow: [255, 255, 0],
  gray: [128, 128, 128],
  darkgray: [64, 64, 64],
  lightgray: [191, 191, 191],
};
function color(value: string) {
  const match = /^([a-z]+)(?:!(\d{1,3})(?:!([a-z]+))?)?$/u.exec(value);
  const first = match && colors[match[1]!],
    second = match && colors[match[3] ?? "white"];
  const fraction = match?.[2] === undefined ? 1 : Number(match[2]) / 100;
  return first && second && fraction <= 1
    ? `rgb(${first.map((channel, index) => Math.round(channel * fraction + second[index]! * (1 - fraction))).join(", ")})`
    : null;
}
function textStyle(value: string, colors: Record<string, string>) {
  const result = {
    size: "inherit",
    color: "inherit",
    bold: null as boolean | null,
    italic: null as boolean | null,
    family: "inherit",
  };
  const rest = value.replace(
    /\\color\s*\{([^{}]+)\}|\\(ttfamily|rmfamily|sffamily|tiny|scriptsize|footnotesize|small|normalsize|large|Large|bfseries|mdseries|itshape|upshape)/gu,
    (_token, name: string | undefined, command: string | undefined) => {
      if (name) result.color = color(name) ?? latexColorCss(name, colors) ?? "";
      else if (command === "bfseries" || command === "mdseries")
        result.bold = command === "bfseries";
      else if (command === "itshape" || command === "upshape")
        result.italic = command === "itshape";
      else if (command?.endsWith("family")) result.family = command.slice(0, -6);
      else if (command) result.size = command;
      return "";
    },
  );
  return rest.trim() || !result.color ? null : result;
}

/**
 * The supported presentation stays data; it never evaluates preamble TeX. Styles,
 * escapes and other keys Visual does not model are approximated with the defaults,
 * so the code still renders; the source keeps every option.
 */
export function latexListingPresentation(
  preamble: string,
  local: Map<string, { value: string }>,
): LatexListingPresentation {
  const strict = strictListingPresentation(latexListingDefaults(preamble), local, preamble);
  if (strict) return strict;
  const modelled = (options: Map<string, { value: string }> | Map<string, string> | null) =>
    new Map(
      [...(options ?? [])]
        .filter(([key]) => LISTING_KEYS.has(key))
        .map(([key, entry]) => [key, typeof entry === "string" ? entry : entry.value]),
    );
  const defaults = modelled(latexListingDefaults(preamble));
  const own = new Map([...modelled(local)].map(([key, value]) => [key, { value }]));
  return (
    strictListingPresentation(defaults, own, preamble) ??
    strictListingPresentation(new Map(), new Map(), preamble)!
  );
}

const LISTING_KEYS = new Set([
  "language",
  "caption",
  "label",
  "basicstyle",
  "keywordstyle",
  "commentstyle",
  "stringstyle",
  "numberstyle",
  "numbers",
  "frame",
  "breaklines",
  "showstringspaces",
  "firstnumber",
  "stepnumber",
  "numberblanklines",
  "tabsize",
  "captionpos",
  "numbersep",
  "columns",
]);

function strictListingPresentation(
  defaults: Map<string, string> | null,
  local: Map<string, { value: string }>,
  preamble: string,
) {
  if (!defaults) return null;
  const options = new Map(defaults);
  for (const [key, entry] of local) options.set(key, entry.value);
  if ([...options.keys()].some((key) => !LISTING_KEYS.has(key))) return null;
  const colors = latexDocumentColors(preamble);
  const basic = textStyle(options.get("basicstyle") ?? "", colors),
    keyword = textStyle(options.get("keywordstyle") ?? "\\bfseries", colors),
    comment = textStyle(options.get("commentstyle") ?? "\\itshape", colors),
    string = textStyle(options.get("stringstyle") ?? "", colors),
    number = textStyle(options.get("numberstyle") ?? "", colors);
  const numbers = options.get("numbers") ?? "none",
    frame = options.get("frame") ?? "none",
    captionPosition = options.get("captionpos") ?? "t";
  const integer = (key: string, fallback: number) => {
    const value = options.get(key);
    return value === undefined || (key === "firstnumber" && value === "auto")
      ? fallback
      : /^\d+$/u.test(value) && Number(value) <= 100000
        ? Number(value)
        : -1;
  };
  const bool = (key: string, fallback: boolean) =>
    options.has(key) ? options.get(key) === "true" : fallback;
  const firstNumber = integer("firstnumber", 1),
    step = integer("stepnumber", 1),
    tabSize = integer("tabsize", 8);
  const numberSep = options.has("numbersep")
    ? /^(\d+(?:\.\d+)?)pt$/u.exec(options.get("numbersep")!)
    : null;
  if (options.has("numbersep") && !numberSep) return null;
  if (
    (options.has("columns") && !["flexible", "fullflexible"].includes(options.get("columns")!)) ||
    !basic ||
    !keyword ||
    !comment ||
    !string ||
    !number ||
    !["none", "left", "right"].includes(numbers) ||
    !["none", "single", "lines", "topline", "bottomline"].includes(frame) ||
    !["t", "b"].includes(captionPosition) ||
    firstNumber < 0 ||
    step < 0 ||
    tabSize < 1 ||
    tabSize > 32 ||
    ["breaklines", "showstringspaces", "numberblanklines"].some(
      (key) => options.has(key) && !["true", "false"].includes(options.get(key)!),
    )
  )
    return null;
  return {
    basic,
    keyword,
    comment,
    string,
    number,
    language: options.get("language") ?? "",
    numbers,
    frame,
    captionPosition,
    firstNumber,
    step,
    tabSize,
    numberSep: numberSep ? `${(Number(numberSep[1]) * 96) / 72.27}px` : undefined,
    breakLines: bool("breaklines", false),
    showStringSpaces: bool("showstringspaces", true),
    numberBlankLines: bool("numberblanklines", true),
  };
}
export type LatexListingPresentation = NonNullable<ReturnType<typeof strictListingPresentation>>;

/**
 * fancyvrb (`Verbatim`) and minted presentation from local options. Pygments styles, colors and escapes are
 * approximated with the listing defaults; unknown keys only change the printed layout.
 */
export function latexVerbatimPresentation(
  options: Map<string, { value: string }>,
  language: string,
): LatexListingPresentation {
  const value = (key: string) => options.get(key)?.value;
  const integer = (key: string, fallback: number, minimum = 0) => {
    const raw = value(key);
    return raw !== undefined && /^\d+$/u.test(raw.trim()) && Number(raw) <= 100000
      ? Math.max(minimum, Number(raw))
      : fallback;
  };
  const flag = (key: string) => value(key) === "true";
  const size = /^\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large)$/u.exec(
    value("fontsize")?.trim() ?? "",
  );
  const style = (bold: boolean | null, italic: boolean | null) => ({
    size: "inherit",
    color: "inherit",
    bold,
    italic,
    family: "inherit",
  });
  const frame = value("frame")?.trim() ?? "none";
  const numberSep = /^(\d+(?:\.\d+)?)pt$/u.exec(value("numbersep")?.trim() ?? "");
  const tabSize = integer("tabsize", 8, 1);
  return {
    basic: { ...style(null, null), size: size?.[1] ?? "inherit", family: "tt" },
    keyword: style(true, null),
    comment: style(null, true),
    string: style(null, null),
    number: style(null, null),
    language,
    numbers: ["left", "right"].includes(value("numbers")?.trim() ?? "")
      ? value("numbers")!.trim()
      : flag("linenos")
        ? "left"
        : "none",
    frame: ["single", "lines", "topline", "bottomline"].includes(frame) ? frame : "none",
    captionPosition: "b",
    firstNumber: integer("firstnumber", 1),
    step: integer("stepnumber", 1, 1),
    tabSize: tabSize > 32 ? 8 : tabSize,
    numberSep: numberSep ? `${(Number(numberSep[1]) * 96) / 72.27}px` : undefined,
    breakLines: flag("breaklines"),
    showStringSpaces: false,
    numberBlankLines: true,
  };
}
