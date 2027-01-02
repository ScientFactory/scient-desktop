/** The first baseline of a line of text. */
export function textBaseline(line: HTMLElement) {
  const strut = document.createElement("span");
  strut.style.display = "inline-block";
  line.prepend(strut);
  const { bottom } = strut.getBoundingClientRect();
  strut.remove();
  return bottom;
}

// A MathML glyph box ends at its ink, which varies across fonts and
// platforms. A zero-size space shares the letter's baseline in a row.
// The wrapper prevents a table cell from stacking the two children.
export function mathBaseline(atom: Element) {
  const create = (tag: string) =>
    document.createElementNS("http://www.w3.org/1998/Math/MathML", tag);
  const row = create("mrow");
  const space = create("mspace");
  atom.replaceWith(row);
  row.append(atom, space);
  const { bottom } = space.getBoundingClientRect();
  row.replaceWith(atom);
  return bottom;
}
