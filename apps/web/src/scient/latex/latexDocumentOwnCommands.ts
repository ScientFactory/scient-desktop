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

/** A class declaration, unless the document defines that name itself. */
export function latexClassCommand<T extends { readonly name: string }>(
  command: T | null,
  own: ReadonlySet<string>,
): T | null {
  return command && !own.has(command.name) ? command : null;
}
