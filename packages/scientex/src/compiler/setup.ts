import { type LatexVisualSetup, type LatexLetterSetup } from "./model";
import {
  latexWithoutComments,
  latexPreambleEnd,
  latexDocumentBoundary,
  maskLatexSource,
} from "../latexSourceSyntax";
import { latexLetterDeclarations } from "../latexLetterValues";
import { latexContentCallCounts, latexContentHeadingMacros } from "../latexContentLayouts";
import { latexDocumentLanguage } from "../latexLanguage";
import { latexDocumentColors } from "../latexColorBoxes";
import {
  latexDocumentMathSetup,
  type LatexBodyDefinition,
  latexBodyDefinitionRun,
} from "../latexDocumentMacros";
import { latexEnvironmentDeclarations } from "../latexEnvironmentDeclarations";
import { latexTableColumnTypes } from "../latexTableAuthoring";
import { latexAlgorithm2eOptions } from "../latexAlgorithm";
import { latexEnvironmentContainerDefinitions } from "../latexEnvironmentContainers";
import { latexBeamerSetup } from "../latexBeamer";
import { latexExamSetup } from "../latexExamLists";
import { withLatexDocumentDefinitions } from "../latexBlockSwitches";
import { latexDefinitionSites } from "../latexCommandSignatures";
import { latexDocumentNames } from "../latexDocumentRedefinitions";
import { latexDocumentOwnNames } from "../latexDocumentOwnCommands";
import { type LatexOwnText, latexOwnTextOf } from "../latexOwnText";

// Keyed by an owned preamble copy; `characters` is its JSON-escaped length.
const visualSetups = new Map<
  string,
  { readonly preamble: string; readonly characters: number; readonly setup: LatexVisualSetup }
>();

let visualSetupCharacters = 0;

function latexLetterSetup(preamble: string): LatexLetterSetup | null {
  if (!/\\documentclass\s*(?:\[[^\]]*\])?\s*\{letter\}/u.test(latexWithoutComments(preamble)))
    return null;
  return latexLetterDeclarations(preamble, {
    known: true,
    address: null,
    signature: null,
    name: null,
    date: null,
  });
}

export function visualSetup(source: string): LatexVisualSetup {
  const preamble = source.slice(0, latexPreambleEnd(source));
  const cacheable = preamble.length <= 65536;
  const cached = cacheable ? visualSetups.get(preamble) : undefined;
  if (cached) {
    visualSetups.delete(cached.preamble);
    visualSetups.set(cached.preamble, cached);
    return cached.setup;
  }
  // Own the small preamble string instead of retaining a substring of the body.
  // A fragment without a document boundary uses its complete declaration input.
  const key = cacheable ? JSON.stringify(preamble) : undefined;
  const input = key === undefined ? preamble : (JSON.parse(key) as string);
  const setup = {
    contentCalls: latexContentCallCounts(input),
    contentHeadings: latexContentHeadingMacros(input),
    language: latexDocumentLanguage(input),
    colors: latexDocumentColors(input),
    math: latexDocumentMathSetup(input),
    declarations: latexEnvironmentDeclarations(input),
    tableColumnTypes: latexTableColumnTypes(input),
    algorithm2e: latexAlgorithm2eOptions(input),
    environmentDefinitions: latexEnvironmentContainerDefinitions(input),
    beamer: latexBeamerSetup(input),
    letter: latexLetterSetup(input),
    exam: latexExamSetup(input),
  };
  if (key !== undefined && key.length <= 131072) {
    visualSetups.set(input, { preamble: input, characters: key.length, setup });
    visualSetupCharacters += key.length;
    while (visualSetups.size > 8 || visualSetupCharacters > 131072) {
      const oldest = visualSetups.values().next().value;
      if (oldest === undefined) break;
      visualSetups.delete(oldest.preamble);
      visualSetupCharacters -= oldest.characters;
    }
  }
  return setup;
}

export type DocumentBoundary = ReturnType<typeof latexDocumentBoundary>;

const ownDefinitionsCache: ReturnType<typeof documentOwnDefinitions>[] = [];

/** The text between `\begin{document}` and `\end{document}`, or the whole of a fragment. */
export function documentBody(source: string, boundary = latexDocumentBoundary(source)): string {
  return boundary ? source.slice(boundary.bodyFrom, boundary.bodyTo) : source;
}

/** The document's own definitions and the meaning of each name by place, for one reading. */
export function withDocumentDefinitions<T>(
  source: string,
  setup: LatexVisualSetup,
  read: (boundary: DocumentBoundary) => T,
): T {
  const preamble = setup.math.packages.preamble;
  const outer = setup.opaque?.commands;
  const cached = ownDefinitionsCache.find(
    (entry) => entry.source === source && entry.preamble === preamble && entry.outer === outer,
  );
  const reading = cached ?? documentOwnDefinitions(source, setup);
  if (!cached) {
    ownDefinitionsCache.unshift(reading);
    if (ownDefinitionsCache.length > 8) ownDefinitionsCache.pop();
  }
  return withLatexDocumentDefinitions(
    reading.definitions,
    () => read(reading.boundary),
    reading.names,
  );
}

/**
 * Every command the document defines itself, in its preamble, this body or an outer body,
 * with its definition when each definition of the name is a literal one that reads the same.
 */
function documentOwnDefinitions(source: string, setup: LatexVisualSetup) {
  const preamble = setup.math.packages.preamble;
  const outer = setup.opaque?.commands;
  const definitions = new Map<string, LatexBodyDefinition | null>();
  const record = (name: string, definition: LatexBodyDefinition | null | undefined) => {
    const known = definitions.get(name);
    const same =
      known === undefined ||
      (!!known && !!definition && known.args === definition.args && known.body === definition.body);
    definitions.set(name, same && definition?.name === name ? definition : null);
  };
  // The preamble is read as the setup masks it; written files and verbatim text never run.
  const boundary = latexDocumentBoundary(source);
  const body = maskLatexSource(boundary ? source.slice(boundary.from) : source, { literals: true });
  for (const masked of [setup.math.packages.preamble, body])
    for (const site of latexDefinitionSites(masked))
      record(site.name, latexBodyDefinitionRun(masked, site.index, 1)?.definitions[0]);
  // Rule T: a name the text can redefine anywhere is the document's own everywhere, and one
  // with a definition out of place has no meaning Visual can read.
  const names = latexDocumentNames(preamble, documentBody(source, boundary));
  for (const [name, statement] of names.names)
    if (!statement || !definitions.has(name)) definitions.set(name, null);
  for (const [name, definition] of outer ?? []) record(name, definition);
  for (const name of documentOwnNames(source, setup))
    if (!definitions.has(name)) definitions.set(name, null);
  return { source, preamble, outer, definitions, names, boundary };
}

/** Names the document defines itself, in the preamble, this body or an outer body. */
export function documentOwnNames(body: string, setup?: LatexVisualSetup): ReadonlySet<string> {
  const preamble = latexDocumentOwnNames(setup?.math.packages.preamble ?? "");
  const outer = setup?.opaque?.commands;
  return new Set([...preamble, ...latexDocumentOwnNames(body), ...(outer?.keys() ?? [])]);
}

// The document's own text, read once for a whole projection: its setup's preamble and its body;
// where the projection's source starts in it, and the place of the block being read.
export let documentOwn: {
  readonly source: string;
  readonly text: () => string;
  readonly offset: number;
  place: number;
  declarations?: readonly number[];
  readonly cuts: Map<number, string>;
} | null = null;

// The statements that can declare a name. One Visual does not list here leaves a later block
// with the cut of an earlier one: the name then reads as not proved there, never as declared.
const OWN_DECLARATION =
  /\\(?:newif|let|[gex]?def|(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)(?:Document|Expandable)Command|(?:re)?newenvironment|(?:New|Renew|Provide|Declare)DocumentEnvironment|newbool|providebool|newtoggle|providetoggle)(?![A-Za-z@])/gu;

/**
 * The own text as the block at `from` in the projected source sees it: before it, the text up
 * to the block; cut once for each count of declarations before, so a block after no new
 * declaration reads what the one before it read.
 */
export function ownTextAt(from: number): LatexOwnText {
  const own = documentOwn!;
  const before = () => {
    const text = own.text();
    const at = Math.max(0, Math.min(text.length, own.offset + from));
    own.declarations ??= Array.from(text.matchAll(OWN_DECLARATION), (match) => match.index);
    let count = 0;
    for (let high = own.declarations.length; count < high;) {
      const middle = (count + high) >> 1;
      if (own.declarations[middle]! < at) count = middle + 1;
      else high = middle;
    }
    let cut = own.cuts.get(count);
    if (cut === undefined) own.cuts.set(count, (cut = text.slice(0, at)));
    return cut;
  };
  return { before, all: own.text };
}

/** The text that says which names the document declares itself, as the block read now sees it. */
export function ownText(setup: LatexVisualSetup, source: string): LatexOwnText {
  return documentOwn
    ? ownTextAt(documentOwn.place)
    : latexOwnTextOf(() => `${setup.math.packages.preamble}\n${source}`);
}

/**
 * The text whose code settings count wherever they stand: the document's body, and for a
 * fragment read with another file's preamble, that file's body and the whole fragment.
 */
export function literalSettingsBody(source: string, root: string | null) {
  const end = latexPreambleEnd(source);
  if (root === source) return source.slice(end);
  const own = end < source.length ? source.slice(end) : source;
  return root === null ? own : `${root.slice(latexPreambleEnd(root))}\n${own}`;
}

export function withOwnSource<T>(
  source: string,
  root: string | LatexVisualSetup,
  setup: LatexVisualSetup,
  run: () => T,
): T {
  if (documentOwn) return run();
  let text: string | undefined;
  const preamble = setup.math.packages.preamble;
  const body = literalSettingsBody(source, typeof root === "string" ? root : null);
  // The projected source's own part of that body, and where it starts in the source.
  const end = latexPreambleEnd(source);
  const sliced = root === source || end < source.length;
  const part = sliced ? source.length - end : source.length;
  documentOwn = {
    source,
    text: () => (text ??= `${preamble}\n${maskLatexSource(body, { literals: true })}`),
    offset: preamble.length + 1 + body.length - part - (sliced ? end : 0),
    place: sliced ? end : 0,
    cuts: new Map(),
  };
  try {
    return run();
  } finally {
    documentOwn = null;
  }
}
