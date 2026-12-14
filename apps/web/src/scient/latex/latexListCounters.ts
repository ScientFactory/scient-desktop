import { LATEX_LIST_ATTRIBUTES } from "./latexListAttributes";
import type { JSONContent } from "@tiptap/core";
import { maskLatexSource } from "./latexSourceSyntax";

/**
 * Counter commands in a numbered list: `\setcounter{enumi}{25}` before the first item, or
 * `\addtocounter{enumi}{2}` in an item's body. Visual reads them only to number the items after
 * them; the commands themselves stay exact source.
 */

const ENUMERATE_COUNTERS = ["enumi", "enumii", "enumiii", "enumiv"];

/** Counters that number list items: enumerate's levels and the exam class's lists. */
export const LATEX_LIST_COUNTERS: ReadonlySet<string> = new Set([
  ...ENUMERATE_COUNTERS,
  "question",
  "partno",
  "subpart",
  "subsubpart",
  "choice",
]);

// How many enumerate lists enclose the one being read; their counters are enumi to enumiv.
let enumerateDepth = 0;

/** Runs `read` on an enumerate list's items, whose own enumerates count one level deeper. */
export function withinLatexEnumerate<T>(read: () => T): T {
  enumerateDepth++;
  try {
    return read();
  } finally {
    enumerateDepth--;
  }
}

/** The counter the enumerate list being opened numbers its items with, or null past four levels. */
export function latexEnumerateCounter(): string | null {
  return ENUMERATE_COUNTERS[enumerateDepth] ?? null;
}

const COUNTER_COMMAND =
  /\\(setcounter|addtocounter|stepcounter|refstepcounter)(?![A-Za-z@])\s*\{\s*([A-Za-z@]+)\s*\}/gu;

const VALUE = /^\s*\{\s*([+-]?\d+)\s*\}/u;

// A conditional or a definition around a change decides whether, or when, it runs.
const UNPROVED =
  /\\(?:if(?!f(?![A-Za-z@]))[A-Za-z@]*|else|fi|unless|[egx]?def|let|(?:re)?newcommand|providecommand|(?:re)?newenvironment|(?:New|Renew|Provide|Declare)DocumentCommand|DeclareRobustCommand)(?![A-Za-z@])/u;

/** What a run of source does to one counter: a value it sets, then what it adds after that. */
export interface LatexCounterChange {
  readonly set: number | null;
  readonly add: number;
}

/**
 * What `source` does to `counter`, read in order. Null when it does nothing to it; "unknown" when
 * a value is not a plain number or a conditional or definition stands with the change. Comments
 * and literal text (`\verb`, verbatim) change nothing. A deeper list's counter is not this
 * list's: TeX resets it when that list opens.
 */
export function latexCounterChange(
  source: string,
  counter: string,
): LatexCounterChange | "unknown" | null {
  const text = maskLatexSource(source, { literals: true });
  let set: number | null = null;
  let add = 0;
  let changed = false;
  for (const command of text.matchAll(COUNTER_COMMAND)) {
    if (command[2] !== counter) continue;
    changed = true;
    const kind = command[1]!;
    if (kind === "stepcounter" || kind === "refstepcounter") {
      add += 1;
      continue;
    }
    const value = VALUE.exec(text.slice(command.index + command[0].length));
    if (!value) return "unknown";
    const number = Number(value[1]!);
    if (!Number.isSafeInteger(number)) return "unknown";
    if (kind === "setcounter") {
      set = number;
      add = 0;
    } else add += number;
  }
  if (changed && UNPROVED.test(text)) return "unknown";
  return changed ? { set, add } : null;
}

/** `before` then `after`, as one change. */
export function latexCounterChangeThen(
  before: LatexCounterChange | null,
  after: LatexCounterChange | null,
): LatexCounterChange | null {
  if (!before) return after;
  if (!after) return before;
  return after.set !== null ? after : { set: before.set, add: before.add + after.add };
}

/**
 * The CSS that numbers an item after `change` as TeX does: the item steps the counter once more,
 * so a set counter shows one past its value. `cssCounter` is the counter its marker prints.
 */
export function latexCounterStepStyle(change: LatexCounterChange, cssCounter: string): string {
  return change.set !== null
    ? `counter-set: ${cssCounter} ${change.set + change.add + 1}`
    : `counter-increment: ${cssCounter} ${1 + change.add}`;
}

/** The item's counter step, rendered as its inline style. */
export function latexCounterStepAttributes(value: unknown): Record<string, string> {
  return typeof value === "string" && value ? { style: value } : {};
}

/** What is read again from the source after an edit: the derived attributes, and an exam list's
 * kind and an item's opening, whose printed parts are read from it. */
const LIST_PRESENTATION: Readonly<Record<string, readonly string[]>> = {
  orderedList: [...LATEX_LIST_ATTRIBUTES.orderedList.derived, "latexExamList"],
  bulletList: [...LATEX_LIST_ATTRIBUTES.bulletList.derived],
  listItem: [...LATEX_LIST_ATTRIBUTES.listItem.derived, "latexExamItem"],
};

/**
 * The attributes of a list or item that the parsed source decides and that differ from `node`'s:
 * its exam kind and labels, number visibility, counter step and exam opening. Null when they agree.
 */
export function latexListPresentation(
  node: JSONContent,
  parsed: JSONContent,
): Record<string, unknown> | null {
  if (node.type !== parsed.type) return null;
  let changed: Record<string, unknown> | null = null;
  for (const key of LIST_PRESENTATION[node.type ?? ""] ?? []) {
    const next = parsed.attrs?.[key] ?? null;
    if (JSON.stringify(node.attrs?.[key] ?? null) !== JSON.stringify(next))
      (changed ??= {})[key] = next;
  }
  return changed;
}

/** Whether `source` runs a counter command (`\setcounter`, `\addtocounter`, `\stepcounter`). */
export function latexHasCounterCommand(source: string): boolean {
  return /\\(?:setcounter|addtocounter|stepcounter|refstepcounter)(?![A-Za-z@])/u.test(
    maskLatexSource(source),
  );
}
