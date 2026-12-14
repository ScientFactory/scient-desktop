export {
  latexArgumentTest,
  latexDocumentOwnNames,
  latexOpensConditional,
} from "@scientfactory/scient-document/latex";

/** A class declaration, unless the document defines that name itself. */
export function latexClassCommand<T extends { readonly name: string }>(
  command: T | null,
  own: ReadonlySet<string>,
): T | null {
  return command && !own.has(command.name) ? command : null;
}
