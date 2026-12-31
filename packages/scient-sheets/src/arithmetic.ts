const token =
  /\s*(?:((?:\d+(?:\.\d*)?|\.\d+)(?:E[-+]?\d+)?)(?![\p{L}\p{N}_.])|((?:'(?:[^']|'')+'!|[\p{L}_][\p{L}\p{N}_.]*!)?\$?[A-Z]{1,3}\$?\d+)(?![\p{L}\p{N}_.(:!#])|([-+*/^%()]))\s*/iuy;

/** What a sum of numbers and single cells comes to, or nothing when it holds anything else, as a function. */
export function numberOf(
  text: string,
  cell: (reference: string) => number | undefined,
): number | undefined {
  const tokens: (number | string)[] = [];
  token.lastIndex = 0;
  while (token.lastIndex < text.length) {
    const [found, number, reference, sign] = token.exec(text) ?? [];
    if (found === undefined) return undefined;
    const value = reference === undefined ? Number(number) : cell(reference);
    if (sign === undefined && value === undefined) return undefined;
    tokens.push(sign ?? value ?? NaN);
  }
  let next = 0;
  const takes = (signs: string): string | undefined => {
    const one = tokens[next];
    if (typeof one !== "string" || !signs.includes(one)) return undefined;
    next++;
    return one;
  };
  const one = (): number => {
    // In Excel a minus goes before a power: -2^2 is 4.
    const sign = takes("+-");
    if (sign) return sign === "-" ? -one() : one();
    let value = NaN;
    if (takes("(")) {
      value = sum();
      if (!takes(")")) return NaN;
    } else {
      const number = tokens[next++];
      if (typeof number === "number") value = number;
    }
    while (takes("%")) value /= 100;
    return value;
  };
  const power = (): number => {
    let value = one();
    // Nothing that is no number may become one again, as 0/0 would by ^0.
    while (takes("^")) value = Number.isFinite(value) ? value ** one() : NaN;
    return value;
  };
  const product = (): number => {
    let value = power();
    for (let sign = takes("*/"); sign; sign = takes("*/"))
      value = sign === "*" ? value * power() : value / power();
    return value;
  };
  const sum = (): number => {
    let value = product();
    for (let sign = takes("+-"); sign; sign = takes("+-"))
      value = sign === "+" ? value + product() : value - product();
    return value;
  };
  const value = sum();
  return next === tokens.length && Number.isFinite(value) ? value : undefined;
}
