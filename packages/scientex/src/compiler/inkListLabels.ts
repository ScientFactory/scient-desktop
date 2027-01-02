import { latexDocumentNames } from "../latexDocumentRedefinitions";
import { LATEX_LIST_LEVELS } from "../latexListNumbering";
import { latexSourceArgument, latexSourceCommands } from "../latexSourceSyntax";
import { activeSource } from "./activeSource";
import { listNumberingOptions } from "./lists";
import { type LatexVisualSetup } from "./model";

type ListEnvironment = "itemize" | "enumerate";

/** What LaTeX prints at each level of a list, in the syntax of enumitem's `label=`. */
const STANDARD = {
  enumerate: ["\\arabic*.", "(\\alph*)", "\\roman*.", "\\Alph*."],
  itemize: ["∙", "–", "∗", "·"],
} as const;
const STANDARD_COUNTERS = ["arabic", "alph", "roman", "Alph"] as const;

const LIST_SETTER = /^set(?:list|enumerate|itemize)$/u;
/** Commands that give a list other labels in a way Visual does not read. */
const UNREAD_SETTER = /^(?:renewlist|setdefaultenum|setdefaultitem)$/u;

/**
 * The label enumitem's global settings give a list: undefined when they leave it alone, and null
 * when it cannot be told. enumitem applies what it stored for every list, then for a list's level
 * among all lists, its environment, and its level in that environment.
 */
function globalLabel(
  preamble: string,
  environment: ListEnvironment,
  level: number,
): string | null | undefined {
  const names = (name: string) => LIST_SETTER.test(name) || UNREAD_SETTER.test(name);
  if (!latexSourceCommands(preamble).some(({ name }) => names(name))) return undefined;
  const text = activeSource(preamble, names, new Set())?.text;
  if (text === undefined) return null;
  const stored = new Map<string, string | null>();
  for (const { name, depth, to } of latexSourceCommands(text)) {
    if (UNREAD_SETTER.test(name)) return null;
    if (!LIST_SETTER.test(name)) continue;
    let at = to;
    const star = () => {
      const match = /^\s*\*/u.exec(text.slice(at));
      at += match?.[0].length ?? 0;
      return !!match;
    };
    let appends = star();
    const target = latexSourceArgument(text, at, "[", "]");
    at = target?.end ?? at;
    appends = star() || appends;
    const value = latexSourceArgument(text, at);
    if (!value) return null;
    const targets = (target?.value ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (targets.some((part) => !/^[A-Za-z*]+$|^\d$/u.test(part))) return null;
    const levels = targets.filter((part) => /^\d$/u.test(part)).map(Number);
    if (levels.length && !levels.includes(0) && !levels.includes(level + 1)) continue;
    const kinds = targets.filter((part) => !/^\d$/u.test(part));
    if (name !== "setlist") kinds.push(name.slice(3));
    if (kinds.length && !kinds.includes(environment)) continue;
    const options = listNumberingOptions(value.value.replace(/,\s*$/u, ""));
    const label =
      !options || options.start !== 1 || options.resume ? null : (options.label ?? undefined);
    const perLevel = levels.length > 0 && !levels.includes(0);
    // Inside another command it may not run. A level among all lists is not counted here.
    if (label !== undefined && (depth || (perLevel && !kinds.length))) return null;
    const slot = `${kinds.length ? "kind" : "all"}${perLevel ? " level" : ""}`;
    // A second setting replaces the first, and its starred form adds to it.
    if (label !== undefined) stored.set(slot, label);
    else if (!appends && !depth) stored.delete(slot);
  }
  return ["kind level", "kind", "all"]
    .map((slot) => stored.get(slot))
    .find((label) => label !== undefined);
}

/** The body of a command the preamble redefines: undefined when it does not, null when unknown. */
function redefined(preamble: string, name: string): string | null | undefined {
  const meaning = latexDocumentNames(preamble, "").meaning(name, null);
  if (meaning.kind === "builtin") return undefined;
  return (
    (meaning.kind === "defined" && !meaning.definition?.args && meaning.definition?.body) || null
  );
}

function readLabel(preamble: string, environment: ListEnvironment, level: number): string | null {
  const suffix = LATEX_LIST_LEVELS[level];
  if (!suffix) return null;
  const global = globalLabel(preamble, environment, level);
  if (global !== undefined) return global;
  const standard = STANDARD[environment][level]!;
  const own = redefined(preamble, `label${environment === "itemize" ? "item" : "enum"}${suffix}`);
  if (own === null || environment === "itemize") return own === undefined ? standard : own;
  const format = redefined(preamble, `theenum${suffix}`);
  if (own === undefined && format === undefined) return standard;
  const counter = `\\${STANDARD_COUNTERS[level]}*`;
  const printed = format === undefined ? counter : format;
  const the = new RegExp(`\\\\theenum${suffix}(?![A-Za-z@])\\s*`, "gu");
  const label = own ?? standard.replace(counter, () => `\\theenum${suffix}`);
  if (printed === null && the.test(label)) return null;
  return label
    .replace(the, () => printed ?? "")
    .replace(
      new RegExp(`\\\\(arabic|alph|Alph|roman|Roman)\\s*\\{\\s*enum${suffix}\\s*\\}`, "gu"),
      "\\$1*",
    );
}

const labels = new WeakMap<LatexVisualSetup, Map<string, string | null>>();

/**
 * The label a list prints when it names none itself, from the document's preamble. `level` is its
 * depth among lists of the same environment, from 0. Null when it cannot be told.
 */
export function documentListLabel(
  setup: LatexVisualSetup | undefined,
  environment: ListEnvironment,
  level: number,
): string | null {
  if (!setup) return STANDARD[environment][level] ?? null;
  let known = labels.get(setup);
  if (!known) labels.set(setup, (known = new Map()));
  const key = `${environment} ${level}`;
  let label = known.get(key);
  if (label === undefined)
    known.set(key, (label = readLabel(setup.math.packages.preamble, environment, level)));
  return label;
}
