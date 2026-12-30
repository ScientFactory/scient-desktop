export interface FormulaPart {
  readonly text: string;
  /** Something is worked out in it, outside any function. */
  readonly operator: boolean;
  /** The functions directly in it, not those in their arguments. */
  readonly calls: readonly FormulaCall[];
}

export interface FormulaCall {
  /** In capitals, without the prefix a file gives newer functions. */
  readonly name: string;
  readonly args: readonly FormulaPart[];
  readonly text: string;
}

interface Open {
  /** Nothing for brackets that only group. */
  readonly name: string | undefined;
  readonly start: number;
  readonly args: FormulaPart[];
  from: number;
  operator: boolean;
  calls: FormulaCall[];
}

const token =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|\{(?:"(?:[^"]|"")*"|[^"}])*\}|\[(?:[^[\]]|\[[^\]]*\])*\]|(?<![\p{L}\p{N}_.$])\d+(?:\.\d*)?(?:E[-+]?\d+)?|([\p{L}_\\][\p{L}\p{N}_.\\]*)\s*\(|[(),]|[-+*/^&=<>%]/giu;

/** Without the space in SUM (A1), which Excel takes away as well: a file that has it is damaged to Excel. */
export const tightCalls = (formula: string): string =>
  formula.replace(
    /"(?:[^"]|"")*"|'(?:[^']|'')*'|\[(?:'.|[^[\]'])*\]|(?<![\p{L}\p{N}_.$])\$?[A-Z]{1,3}\$?\d+\s+\(|([\p{L}\p{N}_.])\s+(?=\()/giu,
    (all, last?: string) => last ?? all,
  );

/** The names LET and LAMBDA give to values inside the formula, in small letters. Those of the workbook step back. */
export function boundNames(formula: string): ReadonlySet<string> {
  if (!/\b(?:LET|LAMBDA)\s*\(/i.test(formula)) return noNames;
  return new Set(
    callsIn(formula).flatMap(({ name, args }) =>
      name === "LET" || name === "LAMBDA"
        ? args.slice(0, -1).flatMap(({ text }, index) => {
            const given = name === "LAMBDA" || index % 2 === 0;
            return given ? [text.toLowerCase().replace(/^_xlpm\./, "")] : [];
          })
        : [],
    ),
  );
}
const noNames: ReadonlySet<string> = new Set();

/** Every function in a formula, each after those inside it. */
export function callsIn(formula: string): FormulaCall[] {
  const all: FormulaCall[] = [];
  const inside: Open[] = [];
  for (const match of formula.matchAll(token)) {
    const [text, name] = match;
    const end = match.index + text.length;
    const current = inside.at(-1);
    if (text === "(" || name !== undefined) {
      const known = name?.toUpperCase().replace(/^_XLFN\.(?:_XLWS\.)?/, "");
      inside.push({
        name: known,
        start: match.index,
        args: [],
        from: end,
        operator: false,
        calls: [],
      });
    } else if (text === "," || text === ")") {
      if (!current) continue;
      // The comma in (A1,B2) joins cells.
      if (text === "," && current.name === undefined) continue;
      const part = formula.slice(current.from, match.index).trim();
      const only = text === ")" && current.args.length === 0;
      if (!only || part !== "")
        current.args.push({ text: part, operator: current.operator, calls: current.calls });
      current.from = end;
      if (text === ")") {
        inside.pop();
        const outer = inside.at(-1);
        if (current.name === undefined) {
          outer?.calls.push(...current.calls);
          if (outer && current.operator) outer.operator = true;
          continue;
        }
        const call = {
          name: current.name,
          args: current.args,
          text: formula.slice(current.start, end),
        };
        all.push(call);
        outer?.calls.push(call);
      }
      current.operator = false;
      current.calls = [];
    } else if (/^[-+*/^&=<>%]$/.test(text) && current) current.operator = true;
  }
  return all;
}

/** Every power in a formula, as a call of POWER: 2^3^2 has 2^3 and (2^3)^2. */
export function powersIn(formula: string): FormulaCall[] {
  // Same places, without what texts and sheet names hold.
  const plain = formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, (all) => "_".repeat(all.length));
  const all: FormulaCall[] = [];
  let before: { readonly start: number; readonly end: number } | undefined;
  for (const { index } of plain.matchAll(/\^/g)) {
    let start = plain.slice(0, index).trimEnd().length;
    if (before && start === before.end) start = before.start;
    else {
      while (plain[start - 1] === "%") start--;
      if (plain[start - 1] === ")")
        for (let open = 0; start > 0;) {
          start--;
          if (plain[start] === ")") open++;
          else if (plain[start] === "(" && --open === 0) break;
        }
      while (start > 0 && partOfName.test(plain[start - 1] ?? "")) start--;
      // A minus belongs to the number unless something stands before it.
      if (/(?:^|[-+*/^&=<>(,;{])\s*[-+]$/.test(plain.slice(Math.max(0, start - 20), start)))
        start--;
    }
    let end = index + 1;
    while (/[\s+-]/.test(plain[end] ?? "")) end++;
    while (partOfName.test(plain[end] ?? "")) end++;
    if (plain[end] === "(")
      for (let open = 0; end < plain.length;) {
        if (plain[end] === "(") open++;
        else if (plain[end] === ")") open--;
        end++;
        if (open === 0) break;
      }
    while (plain[end] === "%") end++;
    before = { start, end };
    const part = (from: number, to: number): FormulaPart => ({
      text: formula.slice(from, to).trim(),
      operator: true,
      calls: [],
    });
    all.push({
      name: "POWER",
      args: [part(start, index), part(index + 1, end)],
      text: formula.slice(start, end),
    });
  }
  return all;
}
const partOfName = /[\p{L}\p{N}_.$!:]/u;
