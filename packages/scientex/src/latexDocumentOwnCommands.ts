export {
  latexArgumentTest,
  latexDocumentOwnNames,
  latexOpensConditional,
} from "@scientfactory/scient-document/latex";
import { maskLatexSource } from "./latexSourceSyntax";

/** A class declaration, unless the document defines that name itself. */
export function latexClassCommand<T extends { readonly name: string }>(
  command: T | null,
  own: ReadonlySet<string>,
): T | null {
  return command && !own.has(command.name) ? command : null;
}

// What a replacement text can do to the list it is called in: step, set or add to a counter,
// start an item, define or redefine a name, change a label or format, or open or close a
// condition. Math, fonts and text do none of these.
const STATE_CHANGE =
  /\\(?:setcounter|addtocounter|stepcounter|refstepcounter|item|(?:bonus)?(?:titled)?question|(?:bonus)?(?:sub)*part|choice|CorrectChoice|correctchoice|global|[egx]?def|let|futurelet|(?:renew|provide|new)command|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand|(?:renew|new)environment|csname|expandafter|afterassignment|aftergroup|(?:no)?(?:bonus)?qformat|checkboxchar|(?:question|part|subpart|subsubpart|choice|checkbox)(?:label|s?hook)|label(?:item|enum)[iv]+|the(?:question|partno|subpart|subsubpart|choice|enumi|enumii|enumiii|enumiv)|if[A-Za-z@]*|else|or|fi|input|include)(?![A-Za-z@])/u;

/**
 * Whether calling the document's own `name` can step or set a list counter, change a label or
 * open a condition, through its own definitions. `definitionOf` gives a name's one reading: null
 * when unread, undefined when not the document's own. Unread, past `depth` or a cycle: it can.
 */
export function latexOwnCommandMayChangeState(
  name: string,
  definitionOf: (name: string) => { readonly body: string } | null | undefined,
  depth = 8,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  const definition = definitionOf(name);
  if (definition === undefined) return false;
  if (definition === null || depth === 0 || seen.has(name)) return true;
  const body = maskLatexSource(definition.body, { literals: true });
  if (STATE_CHANGE.test(body)) return true;
  const within = new Set([...seen, name]);
  for (const call of body.matchAll(/\\([A-Za-z@]+)/gu))
    if (latexOwnCommandMayChangeState(call[1]!, definitionOf, depth - 1, within)) return true;
  // An environment of the document's own that the body opens runs its own code.
  return [...body.matchAll(/\\begin\s*\{\s*([^{}\s]+)\s*\}/gu)].some(
    (environment) => definitionOf(environment[1]!) !== undefined,
  );
}
