import type { MathfieldElement, MacroDictionary } from "mathlive";
import type { DocumentMathMacro } from "./latexDocumentMacros";
import { latexSourceArgument } from "./latexSourceSyntax";
import { quantitySource } from "./mathQuantities";
import {
  argumentShells,
  optionalPrefix,
  validMathOption,
  withOptionalForms,
} from "./mathOptionalMacros";

type SerializationOptions = { expandMacro?: boolean; skipPlaceholders?: boolean };
interface MacroAtom {
  readonly type?: string;
  readonly command?: string;
  readonly macroArgs?: string;
  readonly body?: readonly MacroAtom[];
  readonly leftDelim?: string;
  readonly rightDelim?: string;
  readonly variant?: string;
  captureSelection: boolean;
  bodyToLatex(options: SerializationOptions): string;
  supsubToLatex(options: SerializationOptions): string;
  _serialize(options: SerializationOptions): string;
}
interface MacroModel {
  readonly atoms: readonly MacroAtom[];
  getValue(...args: unknown[]): string;
}

// Delimiter wrappers have one unambiguous editable argument. Other definitions
// may consume literal tokens, duplicate arguments, or discard them; unlocking
// those expansions would not provide a reversible edit of the original call.
function delimiterMacro(macro: unknown) {
  if (
    !macro ||
    typeof macro !== "object" ||
    !("args" in macro) ||
    macro.args !== 1 ||
    !("def" in macro) ||
    typeof macro.def !== "string"
  )
    return null;
  const match =
    /^\s*\\left\s*(\\[A-Za-z]+|\\[^A-Za-z\s]|[()[\]|.])\s*#1\s*\\right\s*(\\[A-Za-z]+|\\[^A-Za-z\s]|[()[\]|.])\s*$/u.exec(
      macro.def,
    );
  return match ? { left: match[1], right: match[2] } : null;
}

function unwrapArgument(body: string, shells: readonly string[]) {
  for (const shell of shells) {
    if (!body.startsWith(shell)) return null;
    const inner = latexSourceArgument(body, shell.length);
    if (inner?.end !== body.length) return null;
    body = inner.value;
  }
  return body;
}

function readFraction(body: string, command: string, top: string[], bottom: string[]) {
  if (!body.startsWith(command)) return null;
  const tail = body.slice(command.length);
  // MathLive compacts a pair of single digits to \frac12.
  if (!top.length && !bottom.length && /^\d\d$/u.test(tail)) return [tail[0]!, tail[1]!] as const;
  const a = latexSourceArgument(tail, 0);
  const b = a && latexSourceArgument(tail, a.end);
  if (!a || b?.end !== tail.length) return null;
  const first = unwrapArgument(a.value, top);
  const last = unwrapArgument(b.value, bottom);
  return first === null || last === null ? null : ([first, last] as const);
}

// Allow editing through a single native command only when its arguments
// correspond one-to-one to the authored call. Validate the actual MathLive
// spelling too: some commands merge styles or normalize their arguments.
function editableWrapper(atom: MacroAtom, macro: unknown) {
  if (
    !macro ||
    typeof macro !== "object" ||
    !("args" in macro) ||
    !("def" in macro) ||
    typeof macro.def !== "string" ||
    !("expand" in macro) ||
    macro.expand !== false ||
    !("captureSelection" in macro) ||
    macro.captureSelection !== true
  )
    return false;
  const unary =
    /^\\(?:sqrt|overline|underline|mathrm|mathsf|mathbb|mathcal|mathfrak|mathbf|mathit|mathtt)(?=\{)/u;
  const shells: string[] = [];
  let template = macro.def.trim();
  while (shells.length < 8) {
    const shell = unary.exec(template)?.[0];
    if (!shell) break;
    const group = latexSourceArgument(template, shell.length);
    if (group?.end !== template.length) return false;
    shells.push(shell);
    template = group.value;
  }
  const pair = /^(\\[dt]?(?:frac|binom))\{(.*)\}\{(.*)\}$/u.exec(template);
  const top = pair ? argumentShells(pair[2]!, "#1") : [];
  const bottom = pair ? argumentShells(pair[3]!, "#2") : [];
  if (!top || !bottom) return false;
  if (pair ? macro.args !== 2 : !shells.length || macro.args !== 1 || template !== "#1")
    return false;
  const read = (value: string) => {
    const body = unwrapArgument(value, shells);
    if (body === null) return null;
    if (!pair) return "{" + body + "}";
    const values = readFraction(body, pair[1]!, top, bottom);
    return values && "{" + values[0] + "}{" + values[1] + "}";
  };
  // Restored, already-unlocked atoms can carry the original pre-edit macroArgs.
  if (atom.captureSelection && read(atom.bodyToLatex({})) !== atom.macroArgs) return false;
  atom.captureSelection = false;
  atom._serialize = (options) => {
    const body = atom.bodyToLatex(options);
    const args = read(body);
    return args === null ? body : atom.command + args;
  };
  return true;
}

function optionalCall(atom: MacroAtom, macros: MacroDictionary) {
  const key = atom.command?.slice(1);
  if (!key) return false;
  const explicit = key.startsWith(optionalPrefix);
  const name = explicit ? key.slice(optionalPrefix.length) : key;
  const macro = macros[name];
  if (!macro || typeof macro !== "object" || !("optional" in macro)) return false;
  const option = explicit ? latexSourceArgument(atom.macroArgs ?? "", 0) : null;
  if (explicit && (!option || !validMathOption(macro.optional, option.value))) return false;
  const call = "\\" + name + (option ? "[" + option.value + "]" : "");
  const arg = atom.macroArgs?.slice(option?.end ?? 0) ?? "";
  if (macro.optional === "evaluation") {
    if (!option) return false; // The default is already a native delimiter wrapper.
    const suffix = option.value + "\\rvert";
    const argument = latexSourceArgument(arg, 0);
    if (!argument || (atom.bodyToLatex({}) !== argument.value + suffix && atom.captureSelection)) {
      atom.captureSelection = true;
      atom._serialize = () => call + arg;
      return true;
    }
    atom.captureSelection = false;
    atom._serialize = (options) => {
      const body = atom.bodyToLatex(options);
      return body.endsWith(suffix) ? call + "{" + body.slice(0, -suffix.length) + "}" : body;
    };
    return true;
  }
  if (macro.optional !== "fraction" || !("def" in macro) || typeof macro.def !== "string")
    return false;
  const parts = /^(\\[dt]?(?:frac|binom))\{([A-Za-z0-9]+)\}\{(.*)\}$/u.exec(macro.def);
  const bottom = parts && argumentShells(parts[3]!, "#1");
  if (!parts || !bottom) return false;
  const numerator = option?.value ?? parts[2]!;
  const read = (body: string) => readFraction(body, parts[1]!, [], bottom);
  const initial = read(atom.bodyToLatex({}));
  if (
    atom.captureSelection &&
    (!initial || initial[0] !== numerator || "{" + initial[1] + "}" !== arg)
  ) {
    atom._serialize = () => call + arg;
    return true;
  }
  atom.captureSelection = false;
  atom._serialize = (options) => {
    const body = atom.bodyToLatex(options);
    const values = read(body);
    if (!values || !validMathOption("fraction", values[0])) return body;
    const bracket = explicit || values[0] !== numerator ? "[" + values[0] + "]" : "";
    return "\\" + name + bracket + "{" + values[1] + "}";
  };
  return true;
}

// A grouped ordered pair has one occurrence of each parameter, in order.
// Keep other calls opaque, including optional, repeated and reordered arguments.
function editablePair(atom: MacroAtom, macro: unknown) {
  if (
    !macro ||
    typeof macro !== "object" ||
    !("args" in macro) ||
    macro.args !== 2 ||
    !("def" in macro) ||
    typeof macro.def !== "string" ||
    !/^\(\{#1, *#2\}\)$/u.test(macro.def)
  )
    return false;
  const args = /^\{([A-Za-z0-9]+)\}\{([A-Za-z0-9]+)\}$/u.exec(atom.macroArgs ?? "");
  if (!args) return false;
  const pair = /^\(\{([A-Za-z0-9]+), *([A-Za-z0-9]+)\}\)$/u;
  const initial = pair.exec(atom.bodyToLatex({}));
  // A field restored from its snapshot holds unlocked atoms whose body was
  // already edited, with the arguments they were created with.
  if (atom.captureSelection && (!initial || initial[1] !== args[1] || initial[2] !== args[2]))
    return false;
  atom.captureSelection = false;
  atom._serialize = (options) => {
    const body = atom.bodyToLatex(options);
    const match = pair.exec(body);
    // As with fences, changing the wrapper itself materializes the edited
    // expansion. Never guess the boundary through new punctuation.
    return match ? `${atom.command}{${match[1]}}{${match[2]}}` : body;
  };
  return true;
}

/**
 * MathLive writes a macro call from the arguments it was created with. A macro
 * the caret can enter therefore saves nothing that is typed into it unless an
 * adapter below reads its live body. Delimiter wrappers have one from the
 * start; every other built-in starts as one unit, as document macros do.
 */
export function lockedMathMacros(macros: Readonly<MacroDictionary>): MacroDictionary {
  return Object.fromEntries(
    Object.entries(macros).map(([name, macro]) => [
      name,
      macro &&
      typeof macro === "object" &&
      "captureSelection" in macro &&
      macro.captureSelection === false &&
      !delimiterMacro(macro)
        ? { ...macro, captureSelection: true }
        : macro,
    ]),
  );
}

export function editableMathMacros(
  macros: Readonly<Record<string, DocumentMathMacro>>,
): MacroDictionary {
  return Object.fromEntries(
    Object.entries(withOptionalForms(macros)).map(([name, macro]) => [
      name,
      delimiterMacro(macro) ? { ...macro, captureSelection: false } : macro,
    ]),
  );
}

/**
 * MathLive 0.108 serializes the original macroArgs even after its expansion is
 * edited. For delimiter wrappers, recover the current argument from the native
 * fence atom. Use the same adapter for newly inserted and undo-restored atoms.
 * Changing the delimiters materializes that occurrence instead of losing edits.
 */
export function installMathMacroEditing(math: MathfieldElement) {
  const model = (math as unknown as { _mathfield?: { model?: MacroModel } })._mathfield?.model;
  if (!model) return { refresh: () => {}, dispose: () => {} };
  const original = model.getValue;
  const patched = new WeakSet<MacroAtom>();
  const refresh = () => {
    const macros = math.macros;
    for (const atom of model.atoms) {
      if (atom.type !== "macro" || patched.has(atom)) continue;
      const macro = macros[atom.command?.slice(1) ?? ""];
      if (
        macro &&
        typeof macro === "object" &&
        "quantity" in macro &&
        macro.quantity &&
        atom.command &&
        quantitySource(atom.command, atom.bodyToLatex({}))
      ) {
        atom.captureSelection = false;
        atom._serialize = (options) => {
          const body = atom.bodyToLatex(options);
          return quantitySource(atom.command!, body) ?? body;
        };
        patched.add(atom);
        continue;
      }
      if (optionalCall(atom, macros) || editableWrapper(atom, macro) || editablePair(atom, macro)) {
        patched.add(atom);
        continue;
      }
      if (atom.captureSelection) continue;
      const definition = delimiterMacro(macro);
      if (!definition) {
        // A restored atom no adapter accepts would show edits it cannot write.
        atom.captureSelection = true;
        continue;
      }
      atom._serialize = (options) => {
        const body = atom.body?.filter((child) => child.type !== "first") ?? [];
        const fence = body[0];
        if (
          body.length !== 1 ||
          fence?.type !== "leftright" ||
          fence.variant !== "left...right" ||
          fence.leftDelim !== definition.left ||
          fence.rightDelim !== definition.right
        )
          return atom.bodyToLatex(options);
        return `${atom.command}{${fence.bodyToLatex(options)}}${fence.supsubToLatex(options)}`;
      };
      patched.add(atom);
    }
  };
  model.getValue = function (...args) {
    refresh();
    return original.apply(this, args);
  };
  math.addEventListener("input", refresh);
  return {
    refresh,
    dispose: () => {
      math.removeEventListener("input", refresh);
      model.getValue = original;
    },
  };
}
