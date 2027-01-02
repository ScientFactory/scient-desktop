import { latexPackageInventory } from "./latexPackages";
import { latexOpensConditional } from "./latexDocumentOwnCommands";
import {
  latexCommands,
  latexLoopEnd,
  latexSourceArgument as argument,
  latexWithoutComments,
} from "./latexSourceSyntax";

export interface LatexEnvironmentDeclaration {
  name: string;
  title: string;
  kind: "theorem" | "quote";
  style: "plain" | "definition" | "remark";
  /** Null when unnumbered, or when its number depends on a counter Visual cannot follow. */
  counter: string | null;
  /** Its labels refer to the enclosing target, even if its name also denotes a float. */
  unnumbered?: true;
  within: "section" | "chapter" | null;
  boldPrefix: boolean;
}

type StatementStyle = LatexEnvironmentDeclaration["style"];

const THEOREM_DECLARATIONS = new Set([
  "newtheorem",
  "newmdtheoremenv",
  "spnewtheorem",
  "declaretheorem",
  "newtheoremstyle",
  "declaretheoremstyle",
]);
const MACRO_DEFINITIONS = new Set(["newcommand", "renewcommand", "providecommand", "def", "let"]);
// ntheorem's own styles; the `nonumber` ones print no number.
const NTHEOREM_STYLES = new Set([
  "break",
  "change",
  "margin",
  "changebreak",
  "marginbreak",
  "nonumberplain",
  "nonumberbreak",
]);

function literalText(value: string): boolean {
  return !/[\\{}%#$&_^~]/u.test(value);
}

// Declarations that change only how a statement's title looks, or the space before it.
const TITLE_STYLE =
  /\\(?:protect|noindent|indent|hskip\s*\\parindent|(?:bf|md|rm|sf|tt|it|sl|sc|up)(?:series|family|shape)?|em|normalfont|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|text(?:bf|md|rm|sf|tt|it|sl|sc|up|normal)(?=\s*\{))(?![A-Za-z@])\s*/gu;

/** `{\bf \large Theorem}` and `T{\footnotesize HEOREM}` both print plain words. */
function unstyledTitle(value: string): string {
  const bare = value.replace(TITLE_STYLE, "");
  return bare === value ? value : bare.replace(/[{}]/gu, "").trim();
}

/** amsthm and thmtools styles by their fonts: an italic body is plain, an italic head a remark. */
function styleFromFonts(body: string | undefined, head: string | undefined): StatementStyle {
  if (body !== undefined && /\\(?:itshape|slshape|em|it|sl)\b/u.test(body)) return "plain";
  if (head !== undefined && /\\(?:itshape|it)\b/u.test(head) && !/\\(?:bfseries|bf)\b/u.test(head))
    return "remark";
  return "definition";
}

/** `key=value` pairs of a thmtools option list; values keep their braces stripped once. */
function keyValues(source: string): Map<string, string> {
  const result = new Map<string, string>();
  let depth = 0;
  let item = "";
  const items: string[] = [];
  for (const character of source) {
    if (character === "{") depth++;
    else if (character === "}") depth--;
    if (character === "," && depth === 0) {
      items.push(item);
      item = "";
    } else item += character;
  }
  items.push(item);
  for (const entry of items) {
    const at = entry.indexOf("=");
    const key = (at < 0 ? entry : entry.slice(0, at)).trim();
    if (!key) continue;
    const value = at < 0 ? "" : entry.slice(at + 1).trim();
    result.set(key, /^\{[^{}]*\}$/u.test(value) ? value.slice(1, -1).trim() : value);
  }
  return result;
}

/**
 * Bounded source adapters, never execution of arbitrary environment definitions. Only
 * declarations made at the top level, outside any condition, with literal names are read;
 * any other declaration of a name blocks the built-in adapter for it.
 */
export function latexEnvironmentDeclarations(source: string) {
  const inventory = latexPackageInventory(source);
  const preamble = latexWithoutComments(source.slice(0, inventory.end));
  const environments = new Map<string, LatexEnvironmentDeclaration>();
  const unsupported = new Set<string>();
  // Literal text of parameterless macros, for theorem names given as `\lemmaname`.
  const literals = new Map<string, string>();
  // The macro a theorem's title is given as. LaTeX keeps the macro and reads it where the
  // statement is used, so its title is the macro's value after the preamble.
  const titleMacros = new Map<string, string | null>();
  const titleMacro = (value: string | undefined) =>
    value === undefined
      ? null
      : (/^\\([A-Za-z]+)\s*$/u.exec(unstyledTitle(value.trim()))?.[1] ?? null);
  // Declared theorem styles; null when the declaration was not readable.
  const styles = new Map<string, StatementStyle | null>();
  const tokens = /\\([A-Za-z]+|[^\r\n])|[{}]/gu;
  let depth = 0;
  let conditional = 0;
  let style: string = "plain";
  let token: RegExpExecArray | null;
  const resolveTitle = (value: string): string | null => {
    const trimmed = unstyledTitle(value.trim());
    const macro = /^\\([A-Za-z]+)\s*$/u.exec(trimmed);
    const title = macro ? literals.get(macro[1]!) : trimmed;
    return title !== undefined && literalText(title) && title.trim() ? title.trim() : null;
  };
  const resolveStyle = (name: string): { style: StatementStyle; numbered: boolean } | null => {
    if (name === "plain" || name === "definition" || name === "remark")
      return { style: name, numbered: true };
    const declared = styles.get(name);
    if (declared) return { style: declared, numbered: true };
    if (declared === undefined && NTHEOREM_STYLES.has(name))
      return { style: "plain", numbered: !name.startsWith("nonumber") };
    return null;
  };
  /** The counter and section scope of a numbered statement, or no number when unprovable. */
  const numbering = (
    name: string,
    shared: string | null,
    within: string | null,
  ): Pick<LatexEnvironmentDeclaration, "counter" | "within"> => {
    if (shared !== null) {
      const sharedDefinition = environments.get(shared);
      return sharedDefinition?.kind === "theorem" && sharedDefinition.counter
        ? { counter: sharedDefinition.counter, within: sharedDefinition.within }
        : { counter: null, within: null };
    }
    if (within === null) return { counter: name, within: null };
    return within === "section" || within === "chapter"
      ? { counter: name, within }
      : { counter: null, within: null };
  };
  const declareTheorem = (
    name: string,
    title: string | null,
    styleName: string,
    numbered: boolean,
    shared: string | null,
    within: string | null,
  ) => {
    const resolved = conditional ? null : resolveStyle(styleName);
    if (!resolved || title === null || (shared !== null && within !== null)) return;
    environments.set(name, {
      name,
      title,
      kind: "theorem",
      style: resolved.style,
      ...(numbered && resolved.numbered
        ? numbering(name, shared, within)
        : { counter: null, within: null, unnumbered: true }),
      boldPrefix: resolved.style !== "remark",
    });
    unsupported.delete(name);
  };
  const block = (name: string) => {
    // Any unreadable declaration must also block the built-in adapter for that name.
    unsupported.add(name);
    environments.delete(name);
  };
  while ((token = tokens.exec(preamble))) {
    const command = token[1];
    if (token[0] === "{" || command === "begingroup") {
      depth++;
      continue;
    }
    if (token[0] === "}" || command === "endgroup") {
      depth--;
      continue;
    }
    if (depth !== 0) continue;
    if (command === "newif") {
      // The flag it declares is not opened here.
      const name = /^\s*\\([A-Za-z]+)/u.exec(preamble.slice(tokens.lastIndex));
      if (name) tokens.lastIndex += name[0].length;
      continue;
    }
    if (command === "loop") {
      const loopEnd = latexLoopEnd(preamble, tokens.lastIndex);
      if (loopEnd === null) conditional++;
      else tokens.lastIndex = loopEnd;
      continue;
    }
    if (command && latexOpensConditional(command, source, tokens.lastIndex, () => source)) {
      conditional++;
      continue;
    }
    if (command === "fi") {
      conditional = Math.max(0, conditional - 1);
      continue;
    }
    if (command === "theoremstyle") {
      const value = argument(preamble, tokens.lastIndex);
      if (value) {
        style = conditional ? "unsupported" : value.value.trim();
        tokens.lastIndex = value.end;
      }
      continue;
    }
    if (command && MACRO_DEFINITIONS.has(command)) {
      const rest = preamble.slice(tokens.lastIndex);
      const definition =
        command === "let"
          ? /^\s*\\([A-Za-z]+)/u.exec(rest)
          : command === "def"
            ? /^\s*\\([A-Za-z]+)\s*(?=\{)/u.exec(rest)
            : /^\s*\*?\s*(?:\{\s*\\([A-Za-z]+)\s*\}|\\([A-Za-z]+))\s*(?=\{)/u.exec(rest);
      const name = definition?.[1] ?? definition?.[2];
      if (!definition || !name) continue;
      const body =
        command === "let" ? null : argument(preamble, tokens.lastIndex + definition[0].length);
      if (command === "providecommand" && literals.has(name)) continue;
      if (body && !conditional && literalText(body.value)) literals.set(name, body.value);
      else literals.delete(name);
      // Definition bodies are not declarations made here.
      if (body) tokens.lastIndex = body.end;
      continue;
    }
    if (command && THEOREM_DECLARATIONS.has(command)) {
      let at = tokens.lastIndex;
      if (command === "newtheoremstyle") {
        const name = argument(preamble, at);
        if (!name) continue;
        at = name.end;
        const values: string[] = [];
        for (let index = 0; index < 8; index++) {
          const value = argument(preamble, at);
          if (!value) break;
          values.push(value.value);
          at = value.end;
        }
        tokens.lastIndex = at;
        styles.set(
          name.value.trim(),
          values.length === 8 && !conditional ? styleFromFonts(values[2], values[4]) : null,
        );
        continue;
      }
      if (command === "declaretheoremstyle") {
        const options = argument(preamble, at, "[", "]");
        if (options) at = options.end;
        const name = argument(preamble, at);
        if (!name) continue;
        tokens.lastIndex = name.end;
        const keys = keyValues(options?.value ?? "");
        styles.set(
          name.value.trim(),
          conditional ? null : styleFromFonts(keys.get("bodyfont"), keys.get("headfont")),
        );
        continue;
      }
      if (command === "declaretheorem") {
        const options = argument(preamble, at, "[", "]");
        if (options) at = options.end;
        const name = argument(preamble, at);
        if (!name) continue;
        at = name.end;
        const after = argument(preamble, at, "[", "]");
        if (after) at = after.end;
        tokens.lastIndex = at;
        const names = name.value.split(",").map((item) => item.trim());
        for (const item of names) if (/^[A-Za-z]+\*?$/u.test(item)) block(item);
        if (names.length !== 1 || !/^[A-Za-z]+\*?$/u.test(names[0]!)) continue;
        const keys = keyValues([options?.value, after?.value].filter(Boolean).join(","));
        const environment = names[0]!;
        const titleSource = keys.get("name") ?? keys.get("title") ?? keys.get("heading");
        const title =
          titleSource === undefined
            ? environment[0]!.toUpperCase() + environment.slice(1).replace(/\*$/u, "")
            : (resolveTitle(titleSource) ?? (titleMacro(titleSource) ? "" : null));
        const shared = keys.get("sibling") ?? keys.get("numberlike") ?? keys.get("sharenumber");
        const within = keys.get("numberwithin") ?? keys.get("parent") ?? keys.get("within");
        const numbered =
          !keys.has("unnumbered") &&
          !["no", "false"].includes(keys.get("numbered") ?? "") &&
          !environment.endsWith("*");
        declareTheorem(
          environment,
          title,
          keys.get("style") ?? style,
          numbered,
          shared?.trim() || null,
          within?.trim() || null,
        );
        titleMacros.set(environment, titleMacro(titleSource));
        continue;
      }
      // \newtheorem, mdframed's \newmdtheoremenv[options] and llncs's \spnewtheorem.
      if (command === "newmdtheoremenv") {
        const options = argument(preamble, at, "[", "]");
        if (options) at = options.end;
      }
      const star = /^\s*\*/u.exec(preamble.slice(at));
      if (star) at += star[0].length;
      const name = argument(preamble, at);
      if (!name || !/^[A-Za-z]+\*?$/u.test(name.value)) continue;
      at = name.end;
      block(name.value);
      const shared = argument(preamble, at, "[", "]");
      if (shared) at = shared.end;
      const title = argument(preamble, at);
      if (!title) continue;
      at = title.end;
      const within = argument(preamble, at, "[", "]");
      if (within) at = within.end;
      let fontStyle: string | null = null;
      if (command === "spnewtheorem") {
        const head = argument(preamble, at);
        const body = head && argument(preamble, head.end);
        if (!head || !body) continue;
        at = body.end;
        fontStyle = styleFromFonts(body.value, head.value);
      }
      tokens.lastIndex = at;
      if (star && (shared || within)) continue;
      declareTheorem(
        name.value,
        // LyX defines `\\theoremname` after the theorem that uses it. The last pass reads it.
        resolveTitle(title.value) ?? (titleMacro(title.value) ? "" : null),
        fontStyle ?? style,
        !star,
        shared?.value.trim() ?? null,
        within?.value.trim() ?? null,
      );
      titleMacros.set(name.value, titleMacro(title.value));
      continue;
    }
    if (!command || !["newenvironment", "renewenvironment"].includes(command)) continue;
    let at = tokens.lastIndex;
    const star = /^\s*\*/u.exec(preamble.slice(at));
    if (star) at += star[0].length;
    const name = argument(preamble, at);
    if (!name || !/^[A-Za-z]+\*?$/u.test(name.value)) continue;
    at = name.end;
    block(name.value);
    const count = argument(preamble, at, "[", "]");
    if (count) at = count.end;
    const defaultValue = argument(preamble, at, "[", "]");
    if (defaultValue) at = defaultValue.end;
    const begin = argument(preamble, at);
    if (!begin) continue;
    const end = argument(preamble, begin.end);
    if (!end) continue;
    tokens.lastIndex = end.end;
    if (
      conditional ||
      star ||
      defaultValue ||
      (count && count.value !== "0") ||
      end.value.trim() !== "\\end{quote}"
    )
      continue;
    const prefix = /^\s*\\begin\{quote\}\s*(.*)$/su.exec(begin.value)?.[1]?.trim();
    if (prefix === undefined) continue;
    const bold = /^\\textbf\{([^{}\\]*)\}$/u.exec(prefix);
    const title = bold?.[1] ?? prefix;
    if (!literalText(title)) continue;
    environments.set(name.value, {
      name: name.value,
      title,
      kind: "quote",
      style: "definition",
      counter: null,
      within: null,
      boldPrefix: !!bold,
    });
    unsupported.delete(name.value);
  }
  const defaultProofEnd =
    (inventory.loaded.has("amsthm") ||
      /\\documentclass\s*(?:\[[^\]]*\])?\s*\{ams(?:art|book|proc)\}/u.test(preamble)) &&
    !environments.has("proof") &&
    !unsupported.has("proof") &&
    !latexCommands(preamble).some((match) =>
      ["qed", "qedsymbol", "pushQED", "popQED"].includes(match[1]!),
    );
  for (const [name, macro] of titleMacros) {
    const environment = environments.get(name);
    if (macro === null || environment?.kind !== "theorem") continue;
    const title = resolveTitle(`\\${macro}`);
    // A name changed to something Visual cannot read gives no title to guess.
    if (title === null) block(name);
    else environments.set(name, { ...environment, title });
  }
  return { environments, unsupported, defaultProofEnd };
}
