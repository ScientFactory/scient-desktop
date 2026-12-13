/**
 * Argument grammars of package commands that Visual shows as exact source pieces.
 * `s` is an optional star, `o` an optional `[…]` argument and `m` a required braced
 * argument, in order. Data only: a command listed here is never expanded.
 */
interface LatexCommandSignature {
  /** The package that defines it; "" for the LaTeX kernel. */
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
    ...signatures("glossaries", "somo", "gls Gls GLS glspl Glspl GLSpl acrshort acrlong acrfull"),
    ...signatures(
      "glossaries-extra",
      "somo",
      "gls Gls GLS glspl Glspl GLSpl acrshort acrlong acrfull",
    ),
    ...signatures("acronym", "sm", "ac acp acs acl acf acsp aclp acfp"),
    ...signatures("changes", "om", "added deleted highlight comment"),
    ...signatures("changes", "omm", "replaced"),
    ...signatures("soul", "m", "hl ul st so caps"),
    ...signatures("soulutf8", "m", "hl ul st so caps"),
    ...signatures("ulem", "m", "uline sout uuline uwave xout dashuline dotuline"),
    ...signatures("hyperref", "m", "nolinkurl"),
    ...signatures("", "o", "footnotemark"),
    ...signatures("", "om", "marginpar"),
    ...signatures("", "m", "mbox fbox phantom hphantom vphantom"),
    ...signatures("", "sm", "hspace vspace"),
  ];
  const map = new Map<string, LatexCommandSignature[]>();
  for (const [name, signature] of entries) map.set(name, [...(map.get(name) ?? []), signature]);
  return map;
})();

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
  /\\(?:[egx]?def|let|newcommand|renewcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|DeclareMathOperator|DeclarePairedDelimiter[A-Za-z]*|NewCommandCopy|RenewCommandCopy|DeclareCommandCopy|newrobustcmd|renewrobustcmd|providerobustcmd|csdef|csletcs)\*?\s*\{?\s*\\([A-Za-z@]+)/gu;

/** Every command name the masked preamble defines, however it is defined. */
export function latexPreambleDefinedNames(maskedPreamble: string): ReadonlySet<string> {
  return new Set(Array.from(maskedPreamble.matchAll(DEFINERS), (match) => match[1]!));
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

/**
 * Reads the arguments of a call from `at`, just after its control word. `end` follows
 * the last argument present; `open` is true when a trailing optional slot was left
 * empty, so a following `*` or `[` would be read as part of the call. Null when a
 * required argument is not braced or a group does not close.
 */
export function readLatexSignature(
  source: string,
  at: number,
  args: string,
): { readonly end: number; readonly open: boolean } | null {
  let end = at;
  let open = false;
  for (const kind of args) {
    const next = argumentGap(source, end);
    if (kind === "s") {
      open = source[next] !== "*";
      if (!open) end = next + 1;
    } else if (kind === "o") {
      open = source[next] !== "[";
      if (!open) {
        const close = balancedEnd(source, next, "]");
        if (close === null) return null;
        end = close;
      }
    } else {
      if (source[next] !== "{") return null;
      const close = balancedEnd(source, next, "}");
      if (close === null) return null;
      end = close;
      open = false;
    }
  }
  return { end, open };
}
