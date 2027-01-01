import { latexBodyDefinitionRun, type LatexBodyDefinition } from "../latexDocumentMacros";
import {
  latexDocumentBoundary,
  latexSourceArgument,
  latexSourceCommands,
  maskLatexSource,
} from "../latexSourceSyntax";
import {
  compileScientex,
  type LatexVisualDocument,
  type LatexVisualSourceBlock,
} from "../latexVisualDocument";

type Prologue = {
  counters: Map<string, number>;
  prefix?: string | undefined;
  titles: Map<string, string>;
};
type Binding = { offset: number; argument: number; text: string };
type Origin = {
  call: object;
  bindings: Binding[];
  // Physical source is charged once, to the last block of a call. All of
  // its projected blocks reveal the same original invocation.
  source: string;
  invocation: string;
  gap: string;
  prologue?: Prologue | undefined;
};
export const macroOrigins = new WeakMap<LatexVisualSourceBlock, Origin>();

// Only read a sequence of literal counter resets and heading declarations.
// Do not install definitions or make them visible in the editor's math setup.
function sectionOpening(text: string) {
  const counters = new Map<string, number>();
  const titles = new Map<string, string>();
  let prefix: string | undefined;
  let at = 0;
  for (;;) {
    const tail = text.slice(at);
    const reset = /^\\setcounter\{([a-zA-Z]+)\}\{(\d{1,8})\}\s*/u.exec(tail);
    if (reset) {
      counters.set(reset[1]!, Number(reset[2]));
      at += reset[0].length;
      continue;
    }
    const format =
      /^\\renewcommand\{\\theequation\}\{([A-Za-z0-9.-]*)\\arabic\{equation\}\}\s*/u.exec(tail);
    if (format) {
      prefix = format[1];
      at += format[0].length;
      continue;
    }
    const header =
      /^\\renewcommand\{\\([A-Za-z]+title)\}\{([\w .,-]*(?:\\quad\s+[\w .,-]+)?)\}\s*/u.exec(tail);
    if (!header) break;
    titles.set(header[1]!, header[2]!);
    at += header[0].length;
  }
  if (!counters.size || !/^\\(?:sub)*section\{/u.test(text.slice(at))) return;
  const heading = text.slice(at).replace(/\\texorpdfstring\{([^{}]*)\}\{[^{}]*\}/gu, "$1");
  if (!/^\\(?:sub)*section\{[^{}\\]*\}$/u.test(heading)) return;
  return { heading, prologue: { counters, prefix, titles } };
}

function definitions(preamble: string) {
  const result = new Map<string, LatexBodyDefinition>();
  const masked = maskLatexSource(preamble, { literals: true });
  const seen = new Set<string>();
  for (const cmd of latexSourceCommands(preamble)) {
    if (cmd.depth) continue;
    if (/^(?:if[A-Za-z]*|else|fi|catcode|let|gdef|edef|xdef)$/u.test(cmd.name))
      return new Map<string, LatexBodyDefinition>();
    if (!/^(?:newcommand|renewcommand|providecommand|def)$/u.test(cmd.name)) continue;
    const declaration = /^\s*\*?\s*(?:\{\\([A-Za-z]+)\}|\\([A-Za-z]+))(?:\s*\[(\d)\])?/u.exec(
      masked.slice(cmd.to),
    );
    if (!declaration) continue;
    const name = (declaration[1] ?? declaration[2])!;
    if (seen.has(name)) {
      result.delete(name);
      continue;
    }
    seen.add(name);
    if (cmd.name !== "newcommand") continue;
    const group = latexSourceArgument(masked, cmd.to + declaration[0].length);
    if (!group || group.value.length > 16000) continue;
    const body = group.value.trim();
    if (
      !/\\(?:begin\{(?:equation\*?|align\*?|theorem|corollary)\}|end\{[A-Za-z]+\}|(?:sub)*section\{|paragraph\{|setcounter\{|\[)/u.test(
        body,
      )
    )
      continue;
    const definition = latexBodyDefinitionRun(masked, cmd.from, 1)?.definitions[0];
    if (!definition && !body.includes("\\setcounter{")) continue;
    if (/\\(?:(?:if[A-Za-z]*|else|fi|loop|repeat)\b|(?:begin|end)\{document\})/u.test(body))
      continue;
    result.set(name, { name, args: Number(declaration[3] ?? 0), body });
  }
  return result;
}

// One bounded, nonrecursive pass. The original compiler document stays
// byte-for-byte intact. Only Ink receives the projected block sequence.
export function projectBlockMacros(doc: LatexVisualDocument, preamble: string) {
  if (
    doc.generated ||
    !doc.setup ||
    !preamble.includes("\\newcommand") ||
    !/\\(?:begin\{|(?:sub)*section\{|paragraph\{|setcounter\{|\[)/u.test(preamble)
  )
    return doc.blocks;
  const defs = definitions(preamble);
  if (!defs.size) return doc.blocks;
  const { source } = doc;
  const commands = latexSourceCommands(source);
  const boundary = latexDocumentBoundary(source, commands);
  if (!boundary) return doc.blocks;
  const calls: {
    start: number;
    end: number;
    bindings: Binding[];
    from: number;
    to: number;
    prologue?: Prologue | undefined;
  }[] = [];
  let virtual = "",
    cursor = 0,
    budget = 128000;
  for (const cmd of commands) {
    if (cmd.depth || cmd.from < boundary.bodyFrom || cmd.to > boundary.bodyTo) continue;
    if (
      /^(?:newcommand|renewcommand|def|let|gdef|edef|xdef|providecommand|if[A-Za-z]*|else|fi|catcode)$/u.test(
        cmd.name,
      )
    )
      return doc.blocks;
    const def = defs.get(cmd.name);
    if (!def || source.slice(source.lastIndexOf("\n", cmd.from) + 1, cmd.from).trim()) continue;
    const args: { value: string; from: number }[] = [];
    let to = cmd.to;
    for (let i = 0; i < def.args; i++) {
      const arg = latexSourceArgument(source, to);
      if (!arg || arg.value.length > 256 || /[\\{}%#\r\n]/u.test(arg.value)) return doc.blocks;
      args.push(arg);
      to = arg.end;
    }
    if (!/^[ \t]*(?:%[^\n]*)?(?:\r?\n|$)/u.test(source.slice(to))) continue;
    const bindings: Binding[] = [];
    let delta = 0;
    const value = def.body.replace(/#([1-9])/gu, (token, digit: string, at: number) => {
      const arg = args[Number(digit) - 1];
      if (!arg) return "";
      // Each occurrence keeps its display location. Repeated parameters
      // share the argument's source offset, even when they span blocks.
      if (!/[\\#]/u.test(def.body[at - 1] ?? "")) {
        bindings.push({ offset: at + delta, argument: arg.from - cmd.from, text: arg.value });
      }
      delta += arg.value.length - token.length;
      return arg.value;
    });
    if (value.length > budget) return doc.blocks;
    const opening = sectionOpening(value);
    if (!opening && (value.includes("\\setcounter{") || value.includes("\\renewcommand")))
      return doc.blocks;
    if (latexSourceCommands(value).some((token) => defs.has(token.name))) return doc.blocks;
    const body = opening?.heading ?? value;
    budget -= body.length;
    if (budget < 0 || calls.length >= 256) return doc.blocks;
    virtual += source.slice(cursor, cmd.from);
    const start = virtual.length;
    virtual += body;
    calls.push({
      start,
      end: virtual.length,
      from: cmd.from,
      to,
      prologue: opening?.prologue,
      bindings: opening ? [] : bindings,
    });
    cursor = to;
  }
  if (!calls.length) return doc.blocks;
  virtual += source.slice(cursor);
  const projected = compileScientex(virtual, 0, doc.setup);
  if (projected.generated) return doc.blocks;
  const output: LatexVisualSourceBlock[] = [];
  let callIndex = 0,
    delta = 0;
  for (const [index, block] of projected.blocks.entries()) {
    const call = calls[callIndex];
    if (!call || block.to <= call.start) {
      output.push({ ...block, from: block.from + delta, to: block.to + delta });
      continue;
    }
    if (block.from >= call.end || block.to > call.end) return doc.blocks;
    const first = Math.min(block.from + delta, call.from);
    const last = block.to === call.end;
    const mapped = { ...block, from: first, to: last ? call.to : call.from };
    macroOrigins.set(mapped, {
      call,
      bindings: call.bindings.flatMap(({ offset, argument, text }) => {
        const local = call.start + offset - block.from;
        if (
          local < 0 ||
          local + text.length > block.source.length ||
          block.source.slice(local, local + text.length) !== text
        )
          return [];
        return [{ offset: local, argument: argument + call.from - first, text }];
      }),
      source: source.slice(mapped.from, mapped.to),
      invocation: source.slice(first, call.to),
      gap: virtual.slice(block.to, projected.blocks[index + 1]?.from ?? block.to),
      prologue: call.prologue,
    });
    output.push(mapped);
    if (last) {
      delta = call.to - call.end;
      callIndex++;
    }
  }
  return callIndex === calls.length ? output : doc.blocks;
}
