import { latexPreambleDefinedNames } from "./latexCommandSignatures";
import { maskLatexSource } from "./latexSourceSyntax";

const cache = new Map<string, ReadonlySet<string>>();

/**
 * Every command name `source` defines or redefines itself, in its preamble or body. Such a
 * name is the document's own command, not the class's: Visual never reads it as a title-block
 * line, a letter line or another class declaration.
 */
export function latexDocumentOwnNames(source: string): ReadonlySet<string> {
  const known = cache.get(source);
  if (known) return known;
  const names = latexPreambleDefinedNames(maskLatexSource(source));
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  cache.set(source, names);
  return names;
}

// The documented tests of ifthen, etoolbox and xifthen that read their branches as arguments,
// as the manuals list them: no `\fi` closes them.
const ARGUMENT_TESTS = new Set([
  "ifthenelse",
  "ifdef",
  "ifundef",
  "ifcsdef",
  "ifcsundef",
  "ifdefmacro",
  "ifcsmacro",
  "ifdefempty",
  "ifcsempty",
  "ifdefvoid",
  "ifcsvoid",
  "ifdefstring",
  "ifcsstring",
  "ifdefequal",
  "ifcsequal",
  "ifblank",
  "ifstrequal",
  "ifstrempty",
  "ifbool",
  "iftoggle",
  "ifboolexpr",
  "ifboolexpe",
  "ifnumcomp",
  "ifnumequal",
  "ifnumgreater",
  "ifnumless",
  "ifnumodd",
  "ifdimcomp",
  "ifdimequal",
  "ifdimgreater",
  "ifdimless",
]);

/** Whether `\name` is a documented argument test, read as a command before a brace group. */
export function latexArgumentTest(name: string): boolean {
  return ARGUMENT_TESTS.has(name);
}

/**
 * Whether `\name`, followed by `following`, opens a conditional closed by `\fi`: every `\if…`
 * but `\iff` and an argument test before a brace group, unless the project's own text (`own`)
 * declares it with `\newif`, defines it or lets it.
 */
export function latexOpensConditional(name: string, following: string, own: () => string): boolean {
  if (!/^if[A-Za-z@]*$/u.test(name) || name === "iff") return false;
  if (!ARGUMENT_TESTS.has(name) || !/^[\t ]*(?:\r?\n[\t ]*)?\{/u.test(following)) return true;
  const text = own();
  return (
    latexDocumentOwnNames(text).has(name) ||
    new RegExp(`\\\\newif\\s*\\\\${name}(?![A-Za-z@])`, "u").test(text)
  );
}

/** A class declaration, unless the document defines that name itself. */
export function latexClassCommand<T extends { readonly name: string }>(
  command: T | null,
  own: ReadonlySet<string>,
): T | null {
  return command && !own.has(command.name) ? command : null;
}
