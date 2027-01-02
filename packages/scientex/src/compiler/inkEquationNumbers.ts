import { latexCounterChange } from "../latexListCounters";
import { latexSourceArgument } from "../latexSourceSyntax";
import { labelsIn, numberedRows, type NumberedDisplay } from "./inkCounterSource";
import type { DocumentCounters } from "./inkCounters";

interface EquationContext {
  readonly counters: DocumentCounters;
  readonly shown?: ReadonlySet<string> | undefined;
  /** An unreferenced mathtools equation leaves the surrounding reference in effect. */
  readonly label: (key: string, value?: string, target?: string) => void;
}

function applyRowChange(counters: DocumentCounters, row: string) {
  if (!row.includes("counter")) return false;
  const change = latexCounterChange(row, "equation");
  if (!change) return false;
  const before = change === "unknown" ? undefined : (change.set ?? counters.value("equation"));
  if (before === undefined || change === "unknown") counters.forget("equation");
  else counters.set("equation", before + change.add);
  return true;
}

/** The display and its references share the same count. A blank still occupies its row. */
export function numberDisplay(
  display: NumberedDisplay,
  { counters, shown, label }: EquationContext,
): string[] {
  const rows = numberedRows(display);
  const printed: string[] = [];
  let pending: string[] = [];
  for (const row of rows) {
    pending.push(...labelsIn(row));
    const tag = /\\tag(?![A-Za-z@])(\*?)/u.exec(row);
    const automatic =
      !tag && !display.env.endsWith("*") && !/\\(?:notag|nonumber)(?![A-Za-z@])/u.test(row);
    const show = automatic && (!shown || pending.some((key) => shown.has(key)));
    // An equation steps on entry. An align row steps after reading its contents.
    const early = show && (display.env === "equation" || display.env === "dmath");
    let value = early ? (counters.step("equation") ?? "") : "";
    const changed = applyRowChange(counters, row);
    let target = "";
    if (tag) {
      const argument = latexSourceArgument(row, tag.index + tag[0].length);
      value = argument ? (counters.tagText(argument.value) ?? "") : "";
      target = tag[1] || !value ? value : "(" + value + ")";
    } else if (show) {
      if (!early) value = counters.step("equation") ?? "";
      const number = early && changed ? counters.tagText("\\theequation") : value;
      if (number) target = "(" + number + ")";
    }
    printed.push(target);
    // A label without a number goes to the next numbered row, even across a \notag.
    if (!tag && !automatic) continue;
    for (const key of pending) label(key, show || tag ? value : undefined, target);
    pending = [];
  }
  for (const key of pending) label(key, "");
  return printed;
}
