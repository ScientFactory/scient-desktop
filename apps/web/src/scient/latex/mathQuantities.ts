import type { DocumentMathMacro } from "./latexDocumentMacros";
import { latexSourceArgument, latexSourceCommands } from "./latexSourceSyntax";

const symbols = {
  kelvin: "K",
  joule: "J",
  meter: "m",
  metre: "m",
  second: "s",
  newton: "N",
  watt: "W",
  gram: "g",
  kilogram: "kg",
  mole: "mol",
  ampere: "A",
  volt: "V",
  hertz: "Hz",
  pascal: "Pa",
  coulomb: "C",
  tesla: "T",
  candela: "cd",
};
const modifiers = { per: "/", squared: "^{2}", cubed: "^{3}" };

export function installQuantityMacros(
  macros: Record<string, DocumentMathMacro>,
  declared: Set<string>,
) {
  for (const [name, symbol] of Object.entries({ ...symbols, ...modifiers })) {
    if (declared.has(name)) continue;
    const def = Object.hasOwn(symbols, name) ? "\\mathrm{" + symbol + "}" : symbol;
    macros[name] = { def, args: 0, expand: false, captureSelection: true, unit: true };
  }
  for (const name of ["SI", "qty"]) {
    if (declared.has(name)) continue;
    macros[name] = {
      def: "#1\\,#2",
      args: 2,
      expand: false,
      captureSelection: true,
      quantity: true,
    };
  }
}

const number = /^(?:[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?|e[+-]?\d+)$/u;

function readQuantity(source: string, at: number, macros: Readonly<Record<string, unknown>>) {
  const value = latexSourceArgument(source, at);
  const unit = value && latexSourceArgument(source, value.end);
  if (
    !value ||
    !unit ||
    !number.test(value.value) ||
    !/^\\[A-Za-z]+(?:\\(?:squared|cubed))?(?:\\per\\[A-Za-z]+(?:\\(?:squared|cubed))?)?$/u.test(
      unit.value,
    )
  )
    return null;
  for (const [i, token] of latexSourceCommands(unit.value).entries()) {
    const entry = macros[token.name] as DocumentMathMacro | undefined;
    if (!entry?.unit || (!i && !Object.hasOwn(symbols, token.name))) return null;
  }
  if (/\\per\\(?:per|squared|cubed)\b/u.test(unit.value)) return null;
  return value;
}

export function unsupportedQuantity(
  tex: string,
  macros: Readonly<Record<string, DocumentMathMacro>>,
) {
  return (
    /\\(?:SI|qty)\b/u.test(tex) &&
    latexSourceCommands(tex).some(
      ({ name, to }) => macros[name]?.quantity && !readQuantity(tex, to, macros),
    )
  );
}

// MathLive parses an exponent marker as a variable. Use the printed notation
// for editing and recover the marker from that same structure on write.
export function quantityInput(tex: string, macros?: Readonly<Record<string, unknown>>) {
  if (!macros || !/\\(?:SI|qty)\b/u.test(tex)) return tex;
  for (const { name, to } of latexSourceCommands(tex).toReversed()) {
    if (!(macros[name] as DocumentMathMacro | undefined)?.quantity) continue;
    const arg = readQuantity(tex, to, macros);
    if (!arg || !arg.value.includes("e")) continue;
    const [factor, power] = arg.value.split("e");
    const shown = (factor ? factor + "\\times" : "") + "10^{" + power + "}";
    tex = tex.slice(0, arg.from) + shown + tex.slice(arg.to);
  }
  return tex;
}

export function quantitySource(command: string, body: string) {
  const pair = body.split("\\,");
  if (pair.length !== 2) return null;
  const value = pair[0]!.replace(
    /^(?:(.+)\\times\s*)?10\^(?:\{([+-]?\d+)\}|(\d))$/u,
    (_, factor, power, digit) => (factor ?? "") + "e" + (power ?? digit),
  );
  return number.test(value) && pair[1] ? command + "{" + value + "}{" + pair[1] + "}" : null;
}
