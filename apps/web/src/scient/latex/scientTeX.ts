import type { LatexVisualDocument } from "./latexVisualDocument";

// sample1 has a closed registry and exactly two qualified revisions. A new
// grammar or different dependency closure needs its own profile.
const signatures = new Map([
  [607, "d78bd0a3f16fcb66f7fe01b846c6ebe1811505bfe5d1ea3a4d5a7d4c6ccab639"],
  [608, "78190f21d0ede6ead5f81705b6be9025fad9dfd127e8f52bdea6fea23a817954"],
]);
const schema = [
  ["doc", "-", "root", "document", "container"],
  ["before", "doc", "body", "defer", "reparse"],
  ["p1", "doc", "body", "paragraph", "container"],
  ["text1", "p1", "run", "text", "direct"],
  ["eq1", "doc", "body", "display-math", "container"],
  ["lhs", "eq1", "body", "math-run", "field"],
  ["frac1", "eq1", "body", "fraction", "container"],
  ["num", "frac1", "numerator", "math-run", "field"],
  ["den", "frac1", "denominator", "math-run", "field"],
  ["dot", "eq1", "body", "math-run", "field"],
  ["after", "doc", "body", "defer", "reparse"],
] as const;
type Entry = (typeof schema)[number];
type Slot = { readonly spec: Entry; readonly from: number; readonly to: number };
export interface ScientTeXSample {
  readonly hash: string;
  readonly length: number;
  readonly nodes: readonly Slot[];
}
export const scientTeXLimit = 2048;
export async function scientTeXDigest(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Offsets are half-open UTF-16 indices in the unnormalized string. The
// signatures pin every delimiter, dependency and line ending, including EOF.
export async function projectScientTeXSample(
  doc: LatexVisualDocument,
  path: string,
  setup: string,
  s = doc.source,
) {
  // Project assembly stops at the closing document command. Its final
  // CRLF belongs to the physical deferred tail, never to the display.
  if (
    path !== "Visual sample.tex" ||
    setup !== doc.source ||
    doc.generated ||
    !signatures.has(s.length) ||
    (doc.source !== s && doc.source + "\r\n" !== s)
  )
    return null;
  const hash = await scientTeXDigest(s);
  if (hash !== signatures.get(s.length)) return null;
  const p = doc.blocks.find((b) => b.from === 392);
  const eq = doc.blocks.find((b) => b.from === 445);
  if (
    !p?.editable ||
    !eq?.editable ||
    p.to !== 444 ||
    eq.to !== s.length - 131 ||
    p.source !== s.slice(p.from, p.to) ||
    eq.source !== s.slice(eq.from, eq.to) ||
    p.node.type !== "paragraph" ||
    p.node.content?.length !== 1 ||
    p.node.content[0]?.type !== "text" ||
    p.node.content[0]?.text !== p.source ||
    eq.node.type !== "latexDisplayMath" ||
    eq.node.attrs?.wrapper !== "bracket" ||
    eq.node.attrs.tex !== s.slice(eq.from + 5, eq.to - 3)
  )
    return null;
  const end = eq.to - 4;
  const spans = [
    [0, s.length],
    [0, p.from],
    [p.from, p.to],
    [p.from, p.to],
    [eq.from, eq.to],
    [eq.from + 5, eq.from + 11],
    [eq.from + 11, end],
    [eq.from + 17, eq.from + 23],
    [eq.from + 25, end - 1],
    [end, end + 1],
    [eq.to, s.length],
  ] as const;
  const nodes = schema.map((spec, i) => {
    const [from, to] = spans[i]!;
    return { spec, from, to };
  });
  return { hash, length: s.length, nodes } satisfies ScientTeXSample;
}

export function encodeScientTeX(model: ScientTeXSample) {
  return [
    "SCIENTTEX 1",
    "profile sample1",
    "root f0",
    'file f0 "Visual sample.tex" utf8 ' + model.length + " " + model.hash,
    "occ o0 f0 - -",
    ...model.nodes.map(({ spec: [id, parent, role, kind, access], from, to }) =>
      ["node", id, parent, role, kind, "o0", from, to, access].join(" "),
    ),
    "end",
    "",
  ].join("\n");
}

// Exact grammar comparison bounds node count, depth and all integer values
// before decoding. Never resolve a path or grant access from a record.
export function decodeScientTeX(bytes: Uint8Array, expected: ScientTeXSample) {
  if (bytes.length > scientTeXLimit) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  if (text !== encodeScientTeX(expected)) return null;
  const lines = text.split("\n");
  const nodes = schema.map((spec, i) => {
    const fields = lines[i + 5]!.split(" ");
    return { spec, from: Number(fields[6]), to: Number(fields[7]) };
  });
  return { hash: expected.hash, length: expected.length, nodes } satisfies ScientTeXSample;
}

/** Replace exactly two editor nodes. Field delimiters and gaps come from
 * the current physical source. Owners, setup and all deferred blocks stay
 * with the fresh projection. A mismatch never replaces live editor state. */
export function bindScientTeXSample(doc: LatexVisualDocument, model: ScientTeXSample) {
  const slot = (id: Entry[0]) => model.nodes.find((n) => n.spec[0] === id)!;
  const slice = (id: Entry[0]) => doc.source.slice(slot(id).from, slot(id).to);
  const paragraph = slot("p1"),
    display = slot("eq1");
  const num = slot("num"),
    den = slot("den"),
    frac = slot("frac1");
  const tex =
    slice("lhs") +
    doc.source.slice(frac.from, num.from) +
    slice("num") +
    doc.source.slice(num.to, den.from) +
    slice("den") +
    doc.source.slice(den.to, frac.to) +
    slice("dot");
  const content = doc.content.content?.slice();
  if (!content) return null;
  const blocks = doc.blocks.slice();
  for (const range of [paragraph, display]) {
    const i = blocks.findIndex((b) => b.from === range.from && b.to === range.to);
    const block = blocks[i];
    if (!block?.editable || block.sourceNode) return null;
    const j = content.indexOf(block.node);
    if (j < 0) return null;
    const node =
      range === paragraph
        ? { ...block.node, content: [{ type: "text", text: slice("text1") }] }
        : { ...block.node, attrs: { ...block.node.attrs, tex } };
    if (JSON.stringify(node) !== JSON.stringify(block.node)) return null;
    content[j] = node;
    blocks[i] = { ...block, node };
  }
  return { ...doc, blocks, content: { ...doc.content, content } };
}
