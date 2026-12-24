import type { MarkdownParseEnvironment } from "./projection";

type ReferenceDefinitions = NonNullable<MarkdownParseEnvironment["references"]>;
type ReferenceDefinition = ReferenceDefinitions[string];

/**
 * A markdown-it env for one parse that reads the document's definitions without copying or
 * changing them: lookups read inherited labels, and a definition met while parsing is added to
 * the context only when that lookup finds none (first definition wins, as in the document).
 */
export function scientMarkdownParseContext(environment: MarkdownParseEnvironment): {
  references: Record<string, ReferenceDefinition>;
} {
  const references = environment.references;
  return { references: references ? Object.create(references) : {} };
}

const NO_DEFINITIONS: ReferenceDefinitions = {};

/**
 * Whether a parse reads the same definition for every label from both: the same prototype,
 * whose inherited labels both read alike, and own definitions with equal href and title.
 */
function sameDefinitions(a: ReferenceDefinitions, b: ReferenceDefinitions): boolean {
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const labels = Object.getOwnPropertyNames(a);
  if (labels.length !== Object.getOwnPropertyNames(b).length) return false;
  for (const label of labels) {
    if (!Object.hasOwn(b, label)) return false;
    const definition = a[label] as ReferenceDefinition | undefined;
    const other = b[label] as ReferenceDefinition | undefined;
    if (definition?.href !== other?.href || definition?.title !== other?.title) return false;
  }
  return true;
}

/** Environments compared to new ones, newest last. Held weakly: an id never keeps one alive. */
const RECENT_ENVIRONMENTS = 4;
const recentEnvironments: Array<{ readonly environment: WeakRef<object>; readonly id: number }> =
  [];
const environmentIds = new WeakMap<object, number>();
let nextEnvironmentId = 0;

/**
 * A small id that two environments share only when every reference label resolves the same in
 * both, so a parse cached under the id may be reused for either. A new environment equal to a
 * recent one takes its id; any other gets an id no other environment has had.
 */
export function scientMarkdownEnvironmentId(environment: MarkdownParseEnvironment): number {
  const known = environmentIds.get(environment);
  if (known !== undefined) return known;
  const definitions = environment.references ?? NO_DEFINITIONS;
  let id: number | undefined;
  for (let index = recentEnvironments.length - 1; index >= 0 && id === undefined; index -= 1) {
    const recent = recentEnvironments[index]!;
    const other = recent.environment.deref() as MarkdownParseEnvironment | undefined;
    if (other && sameDefinitions(definitions, other.references ?? NO_DEFINITIONS)) id = recent.id;
  }
  id ??= nextEnvironmentId++;
  environmentIds.set(environment, id);
  recentEnvironments.push({ environment: new WeakRef(environment), id });
  if (recentEnvironments.length > RECENT_ENVIRONMENTS) recentEnvironments.shift();
  return id;
}
