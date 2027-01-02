import { COUNTER_COMMANDS, counterCommandAt, type CounterChange } from "./inkCounterCommands";
import { latexSourceArgument } from "../latexSourceSyntax";
import { labelArgument, literalLabelKey } from "../latexLabelKeys";
import type { NumberedDisplay } from "./inkCounterSource";
import type { DocumentCounters } from "./inkCounters";

interface EquationContext {
  readonly counters: DocumentCounters;
  readonly numberFor: (key: string) => string | undefined;
  /** Omitting the value keeps the enclosing reference in effect. */
  readonly label: (key: string, value?: string, target?: string) => void;
}

interface EquationRow {
  suppressed: boolean;
  tag?: { starred: boolean; source: string };
  labels: string[];
  changes: CounterChange[];
}
const row = (): EquationRow => ({ suppressed: false, labels: [], changes: [] });
const ALIGNED =
  /^(?:align|alignat|xalignat|flalign|eqnarray|gather|IEEEeqnarray|numcases|subnumcases)\*?$/u;

/** Row separators are meaningful only at the outer alignment level.
 * Read commands as whole tokens, including their arguments, so a tag cannot
 * create an extra row or be mistaken for a second counter change. */
function* numberedRows({ env, body }: NumberedDisplay) {
  const aligned = ALIGNED.test(env);
  const token = /\\([A-Za-z@]+|[^])|[{}]/gu;
  let depth = 0;
  let current = row();
  for (let match; (match = token.exec(body));) {
    const command = match[1];
    if (!command) {
      depth += match[0] === "{" ? 1 : -1;
    } else if (command === "begin" || command === "end") {
      depth += command === "begin" ? 1 : -1;
    } else if (aligned && !depth && (command === "\\" || command === "cr")) {
      // Primitive \cr ends a row without running the AMS numbering code.
      if (command === "cr") current.suppressed = true;
      yield current;
      current = row();
    } else if (command === "nonumber" || command === "notag" || command === "IEEEnonumber") {
      current.suppressed = true;
    } else if (command === "label" || command === "tag") {
      let at = token.lastIndex;
      while (/\s/u.test(body[at] ?? "")) at++;
      const starred = command === "tag" && body[at] === "*";
      const argument =
        command === "tag"
          ? latexSourceArgument(body, at + Number(starred))
          : labelArgument(body, at);
      if (command === "tag") current.tag = { starred, source: argument?.value ?? "" };
      else {
        const key = argument && literalLabelKey(argument.value);
        if (key) current.labels.push(key);
      }
      if (argument) token.lastIndex = argument.end;
    } else if (COUNTER_COMMANDS.has(command)) {
      const op = counterCommandAt(body, command, token.lastIndex, false);
      if (!op) continue;
      token.lastIndex = op.end;
      current.changes.push(op.change);
    }
  }
  yield current;
}

/** The display and its references share the same count. A blank still occupies its row. */
export function numberDisplay(
  display: NumberedDisplay,
  { counters, numberFor, label }: EquationContext,
): string[] {
  const printed: string[] = [];
  let pending: string[] = [];
  for (const row of numberedRows(display)) {
    pending.push(...row.labels);
    const { tag } = row;
    const automatic = !tag && !display.env.endsWith("*") && !row.suppressed;
    const { filter } = display;
    const requested = !filter || pending.some((key) => filter.referenced.has(key));
    const show = automatic && requested;
    // An equation steps on entry. An align row steps after reading its contents.
    const early = show && (display.env === "equation" || display.env === "dmath");
    let value = early ? (counters.step("equation") ?? "") : "";
    for (const change of row.changes) counters.apply(change);
    let target = "";
    if (tag) {
      const printedTag = counters.tagText(tag.source, numberFor);
      value = printedTag ?? "";
      // Keep an unfamiliar explicit tag visible, without resolving references
      // to an invented value or advancing the equation counter.
      target =
        printedTag === undefined
          ? "\\tag" +
            (tag.starred ? "*" : "") +
            "{" +
            (tag.source.length <= 80 ? tag.source : "…") +
            "}"
          : tag.starred
            ? value
            : "(" + value + ")";
    } else if (show) {
      if (!early) value = counters.step("equation") ?? "";
      const number = early && row.changes.length ? counters.tagText("\\theequation") : value;
      if (number) target = "(" + number + ")";
    }
    printed.push(tag && !requested && !filter?.manual ? "" : target);
    // A starred equation or one suppressed under showonlyrefs never took
    // a number. Its label still records the surrounding \@currentlabel.
    const inherits = display.env === "equation*" || (filter && display.env === "equation");
    // In plain equation and eqnarray the counter already stepped. \nonumber
    // retracts that increment, but the label and child resets survive.
    // An align row instead carries the label to the next numbered row.
    if (!tag && !automatic && !inherits) {
      if (filter || !row.suppressed || !/^(?:equation|eqnarray)$/u.test(display.env)) continue;
      const count = counters.value("equation");
      const reference = counters.step("equation") ?? "";
      if (count !== undefined) counters.set("equation", count);
      for (const key of pending) label(key, reference);
      pending = [];
      continue;
    }
    for (const key of pending) label(key, show || tag ? value : undefined, target);
    pending = [];
  }
  for (const key of pending) label(key, "");
  return printed;
}
