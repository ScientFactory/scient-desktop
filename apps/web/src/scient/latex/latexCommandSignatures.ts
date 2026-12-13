/**
 * Argument grammars of kernel, class and package commands shown as exact source pieces.
 * `s` is an optional star, `o` an optional `[…]` argument, `O` one read only when it
 * follows immediately (glossaries' `\new@ifnextchar`) and `m` a required braced
 * argument, in order. Data only: a command listed here is never expanded.
 */
interface LatexCommandSignature {
  /** The package or class that defines it; "" for the LaTeX kernel. */
  readonly package: string;
  readonly args: string;
}

const signatures = (pkg: string, args: string, names: string) =>
  names.split(" ").map((name) => [name, { package: pkg, args }] as const);

const LATEX_COMMAND_SIGNATURES: ReadonlyMap<string, readonly LatexCommandSignature[]> = (() => {
  const entries = [
    ...signatures("siunitx", "omom", "SI"),
    ...signatures("siunitx", "om", "si num unit ang"),
    ...signatures("siunitx", "omm", "qty numrange"),
    ...signatures("siunitx", "ommm", "qtyrange SIrange"),
    ...signatures("todonotes", "om", "todo missingfigure"),
    ...signatures("glossaries", "sOmO", "gls Gls GLS glspl Glspl GLSpl acrshort acrlong acrfull"),
    ...signatures(
      "glossaries-extra",
      "sOmO",
      "gls Gls GLS glspl Glspl GLSpl acrshort acrlong acrfull",
    ),
    ...signatures("acronym", "sm", "ac acp acs acl acf acsp aclp acfp"),
    ...signatures("changes", "om", "added deleted highlight comment"),
    ...signatures("changes", "omm", "replaced"),
    ...signatures("soul", "m", "hl ul st so caps"),
    ...signatures("soulutf8", "m", "hl ul st so caps"),
    ...signatures("ulem", "m", "uline sout uuline uwave xout dashuline dotuline"),
    ...signatures("hyperref", "m", "nolinkurl Autoref"),
    ...signatures("hyperref", "mm", "texorpdfstring"),
    ...signatures("cleveref", "sm", "cpageref Cpageref labelcref labelcpageref namecref nameCref"),
    ...signatures("cleveref", "smm", "crefrange Crefrange cpagerefrange Cpagerefrange"),
    ...signatures("varioref", "sm", "vref Vref vpageref"),
    ...signatures("xspace", "", "xspace"),
    ...signatures("csquotes", "sm", "enquote"),
    ...signatures("csquotes", "soom", "textquote"),
    ...signatures("exam", "oo", "fillin"),
    ...signatures("", "o", "footnotemark linebreak nolinebreak pagebreak nopagebreak"),
    ...signatures("", "", "today allowbreak nobreak smallbreak medbreak bigbreak"),
    ...signatures("", "om", "marginpar"),
    ...signatures(
      "",
      "m",
      "mbox fbox hbox centerline phantom hphantom vphantom index glossary hyphenation t " +
        "MakeUppercase MakeLowercase ensuremath nocite",
    ),
    ...signatures("", "oom", "makebox framebox"),
    ...signatures("", "moom", "raisebox"),
    ...signatures("", "sm", "hspace vspace"),
    ...signatures("", "mm", "setcounter addtocounter"),
    ...signatures("", "m", "stepcounter refstepcounter"),
  ];
  const map = new Map<string, LatexCommandSignature[]>();
  for (const [name, signature] of entries) map.set(name, [...(map.get(name) ?? []), signature]);
  return map;
})();

/** Whether some package or the kernel gives `name` an argument grammar Visual reads. */
export function latexCommandHasSignature(name: string): boolean {
  return LATEX_COMMAND_SIGNATURES.has(name);
}

/** The argument grammar of `name` when a package that defines it is loaded. */
export function latexCommandSignature(name: string, loaded: ReadonlySet<string>): string | null {
  const found = LATEX_COMMAND_SIGNATURES.get(name)?.filter(
    (signature) => !signature.package || loaded.has(signature.package),
  );
  // Two loaded packages with different grammars leave the call unknown.
  if (!found?.length || found.some((signature) => signature.args !== found[0]!.args)) return null;
  return found[0]!.args;
}

const DEFINERS =
  /\\(?:[egx]?def|let|newcommand|renewcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|DeclareMathOperator|DeclarePairedDelimiter[A-Za-z]*|NewCommandCopy|RenewCommandCopy|DeclareCommandCopy|newrobustcmd|renewrobustcmd|providerobustcmd|letcs)\*?\s*\{?\s*\\([A-Za-z@]+)/gu;

// etoolbox and the kernel also name the command as letters: `\csdef{name}`, `\cslet{name}`,
// `\@namedef{name}`, and `\expandafter\def\csname name\endcsname`.
const LITERAL_DEFINERS =
  /\\(?:cs[egx]?def|cslet|csletcs|csundef|@namedef)\s*\{\s*([A-Za-z@]+)\s*\}|\\expandafter\s*(?:\\(?:global|long|protected)\s*)*\\(?:[egx]?def|let|newcommand|renewcommand|providecommand)\*?\s*\{?\s*\\csname\s*([A-Za-z@]+)\s*\\endcsname/gu;

// Forms that error on, or keep, a name already defined never change a built-in command.
const FRESH_DEFINER =
  /^\\(?:newcommand|providecommand|(?:New|Provide)(?:Expandable)?DocumentCommand|DeclareMathOperator|DeclarePairedDelimiter[A-Za-z]*|NewCommandCopy|newrobustcmd|providerobustcmd)|^\\expandafter[^]*\\(?:newcommand|providecommand)/u;

/** Every command name the masked preamble defines, however it is defined. */
export function latexPreambleDefinedNames(maskedPreamble: string): ReadonlySet<string> {
  return new Set(latexDefinitionSites(maskedPreamble).map((site) => site.name));
}

/**
 * Where masked source defines a command, however it is defined, and the name it defines;
 * `overrides` when the form can replace a command already defined, as a built-in one.
 */
export function latexDefinitionSites(
  masked: string,
): { name: string; index: number; overrides: boolean }[] {
  return [
    ...Array.from(masked.matchAll(DEFINERS), (match) => ({
      name: match[1]!,
      index: match.index,
      overrides: !FRESH_DEFINER.test(match[0]),
    })).filter((site) => site.name !== "csname"),
    ...Array.from(masked.matchAll(LITERAL_DEFINERS), (match) => ({
      name: (match[1] ?? match[2])!,
      index: match.index,
      overrides: !FRESH_DEFINER.test(match[0]),
    })),
  ].sort((left, right) => left.index - right.index);
}

/** Whitespace TeX skips between arguments: spaces and at most one line break. */
function argumentGap(source: string, at: number): number {
  return at + /^[\t ]*(?:\r?\n[\t ]*)?/u.exec(source.slice(at))![0].length;
}

function balancedEnd(source: string, from: number, close: "}" | "]"): number | null {
  let depth = 0;
  for (let at = from + 1; at < source.length; at++) {
    const character = source[at]!;
    if (character === "\\") at++;
    else if (character === "{") depth++;
    else if (character === "}") {
      if (depth === 0) return close === "}" ? at + 1 : null;
      depth--;
    } else if (character === "]" && close === "]" && depth === 0) return at + 1;
    // A paragraph break ends every argument.
    else if (character === "\n" && /^\n[\t ]*\r?\n/u.test(source.slice(at))) return null;
  }
  return null;
}

/** An empty optional slot at the end of a call: the token that would fill it. */
export interface LatexOpenSlot {
  readonly token: "*" | "[";
  /** Read only when it follows the call immediately (comments aside). */
  readonly adjacent: boolean;
}

/**
 * Reads the arguments of a call from `at`, just after its control word. `end` follows
 * the last argument present; `open` lists the trailing optional slots left empty, so a
 * following `*` or `[` would be read as part of the call. Null when a required argument
 * is not braced or a group does not close.
 */
export function readLatexSignature(
  source: string,
  at: number,
  args: string,
): { readonly end: number; readonly open: readonly LatexOpenSlot[] } | null {
  let end = at;
  let open: LatexOpenSlot[] = [];
  for (const kind of args) {
    const next = kind === "O" ? end : argumentGap(source, end);
    if (kind === "s") {
      if (source[next] === "*") {
        end = next + 1;
        open = [];
      } else open.push({ token: "*", adjacent: false });
    } else if (kind === "o" || kind === "O") {
      if (source[next] === "[") {
        const close = balancedEnd(source, next, "]");
        if (close === null) return null;
        end = close;
        open = [];
      } else open.push({ token: "[", adjacent: kind === "O" });
    } else {
      if (source[next] !== "{") return null;
      const close = balancedEnd(source, next, "}");
      if (close === null) return null;
      end = close;
      open = [];
    }
  }
  return { end, open };
}

/**
 * Whether `after`, the source that follows a call, fills one of its open slots. TeX
 * looks past spaces, one line break and comments for an ordinary optional argument, and
 * past comments only for an adjacent one.
 */
export function latexFillsOpenSlot(after: string, open: readonly LatexOpenSlot[]): boolean {
  if (!open.length) return false;
  let at = 0;
  let spaced = false;
  for (let breaks = 0; at < after.length;) {
    const character = after[at]!;
    if (character === "%") {
      const line = after.indexOf("\n", at);
      if (line < 0) return false;
      // The next line's leading spaces are skipped too.
      at = line + 1 + /^[\t ]*/u.exec(after.slice(line + 1))![0].length;
    } else if (character === " " || character === "\t" || character === "\r") {
      spaced = true;
      at++;
    } else if (character === "\n") {
      // A blank line is a paragraph break, which ends the search.
      if (++breaks > 1) return false;
      spaced = true;
      at++;
    } else break;
  }
  const token = after[at];
  return open.some((slot) => slot.token === token && !(slot.adjacent && spaced));
}
