import { checkZipDirectory } from "@t3tools/client-runtime/zip/directory";
import type { OfficeReason } from "@scientfactory/analytics/office";
import JSZip from "jszip";
import { OFFICE_PREVIEW_MAX_BYTES } from "~/components/files/officePreviewProtocol";

/** A deck or an edit that this editor leaves alone. The reason is a closed word, for usage reports. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- plain code, caught by the editor.
export class SlideRefused extends Error {
  readonly reason: OfficeReason;
  constructor(reason: OfficeReason, message: string) {
    super(message);
    this.reason = reason;
  }
}
export const slideReason = (cause: unknown, otherwise: OfficeReason): OfficeReason =>
  cause instanceof SlideRefused ? cause.reason : otherwise;

export type Parts = ReadonlyMap<string, Uint8Array>;
export const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
export const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
export const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const main = "ppt/presentation.xml";
const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true });

export function parse(xml: string) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.doctype || doc.getElementsByTagName("parsererror").length)
    throw new Error("Invalid slide XML");
  return doc;
}
export function read(parts: Parts, name: string) {
  const bytes = parts.get(name);
  if (!bytes) throw new Error("Missing slide part");
  const xml = decode.decode(bytes);
  if (/^<\?xml[^>]*encoding=["'](?!utf-8)/i.test(xml))
    throw new Error("Unsupported slide encoding");
  return parse(xml);
}
export function put(parts: Map<string, Uint8Array>, name: string, doc: XMLDocument) {
  const xml = new XMLSerializer().serializeToString(doc);
  parse(xml);
  parts.set(name, encode.encode(xml));
}
export function child(el: Element, ns: string, tag: string) {
  return Array.from(el.children).find((n) => n.namespaceURI === ns && n.localName === tag);
}
export function required<T>(value: T | undefined | null): T {
  if (value == null) throw new Error("Unsupported slide structure");
  return value;
}
export const tree = (doc: XMLDocument) =>
  required(child(required(child(doc.documentElement, P, "cSld")), P, "spTree"));

// Only called after the viewer has bounded the expanded ZIP. Keep every part as its original
// bytes. An edit replaces individual entries and history shares all unchanged entries.
export async function openParts(bytes: ArrayBuffer) {
  const { encrypted, entries } = checkZipDirectory(bytes);
  if (encrypted) throw new SlideRefused("protected", "Encrypted deck");
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const items = Object.values(zip.files);
  if (entries && items.length !== entries.length) throw new Error("Ambiguous ZIP entries");
  const parts = new Map<string, Uint8Array>();
  for (const file of items) {
    if (file.dir) continue;
    if (
      (file.unsafeOriginalName && file.unsafeOriginalName !== file.name) ||
      /^_xmlsignatures\/|vbaProject\.bin$/i.test(file.name)
    )
      throw new SlideRefused("protected", "Protected deck");
    parts.set(file.name, await file.async("uint8array"));
  }
  const doc = read(parts, main);
  if (doc.documentElement.namespaceURI !== P || child(doc.documentElement, P, "modifyVerifier"))
    throw new SlideRefused("protected", "Protected presentation");
  return parts;
}
export async function pack(parts: Parts, check = false) {
  const zip = new JSZip();
  let size = 0;
  for (const [name, data] of parts) {
    size += data.length;
    if (
      size > OFFICE_PREVIEW_MAX_BYTES ||
      parts.size > 2048 ||
      (/\.(?:xml|rels)$/i.test(name) && data.length > 8 * 1024 * 1024)
    )
      throw new SlideRefused("too-large", "Preview limit");
    zip.file(name, data, { createFolders: false, date: new Date(2000, 0, 1) });
  }
  const bytes = await zip.generateAsync({
    type: "arraybuffer",
    compression: check ? "DEFLATE" : "STORE",
    compressionOptions: { level: 3 },
  });
  if (check) {
    const saved = await openParts(bytes);
    if (saved.size !== parts.size) throw new SlideRefused("check-failed", "Part count changed");
    for (const [name, data] of parts) {
      const actual = saved.get(name);
      if (!actual || actual.length !== data.length || data.some((v, i) => actual[i] !== v))
        throw new SlideRefused("check-failed", "Unexpected change to " + name);
    }
  }
  return bytes;
}

function shapeId(el: Element) {
  return el.firstElementChild?.firstElementChild?.getAttribute("id");
}
export function shape(doc: XMLDocument, id: number) {
  const found = Array.from(tree(doc).children).filter(
    (el) =>
      el.namespaceURI === P && ["sp", "pic"].includes(el.localName) && shapeId(el) === String(id),
  );
  if (found.length !== 1) throw new Error("Ambiguous shape");
  return required(found[0]);
}
function paragraphs(el: Element) {
  const body = required(child(el, P, "txBody"));
  const paras = Array.from(body.children).filter(
    (n) => n.namespaceURI === A && n.localName === "p",
  );
  if (
    !paras.length ||
    paras.some((p) =>
      Array.from(p.children).some(
        (n) => n.namespaceURI !== A || !["pPr", "r", "endParaRPr"].includes(n.localName),
      ),
    )
  )
    throw new SlideRefused("fields-or-breaks", "Fields or breaks");
  return paras;
}
const texts = (para: Element) =>
  Array.from(para.children)
    .filter((n) => n.localName === "r")
    .map((r) => required(child(r, A, "t")));
export function shapeText(el: Element) {
  const ps = paragraphs(el);
  return ps
    .map((p) =>
      texts(p)
        .map((t) => t.textContent)
        .join(""),
    )
    .join("\n");
}

// Preserve run properties, paragraph defaults, bullets, hyperlinks and theme inheritance.
// The added text takes the run at the insertion point. Untouched characters keep their runs.
function replaceLine(p: Element, next: string) {
  const nodes = texts(p);
  const before = nodes.map((n) => n.textContent).join("");
  if (before === next) return;
  if (!nodes.length) {
    const r = p.ownerDocument.createElementNS(A, "a:r");
    const t = p.ownerDocument.createElementNS(A, "a:t");
    t.textContent = next;
    const end = child(p, A, "endParaRPr");
    if (end) {
      const props = p.ownerDocument.createElementNS(A, "a:rPr");
      for (const attr of end.attributes)
        props.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
      for (const node of end.childNodes) props.append(node.cloneNode(true));
      r.append(props);
    }
    r.append(t);
    p.insertBefore(r, end ?? null);
    return;
  }
  let start = 0,
    end = 0;
  while (start < before.length && before[start] === next[start]) start++;
  while (
    end < Math.min(before.length, next.length) - start &&
    before[before.length - end - 1] === next[next.length - end - 1]
  )
    end++;
  let offset = 0,
    placed = false;
  for (const n of nodes) {
    const text = n.textContent ?? "";
    const left = text.slice(0, Math.max(0, start - offset));
    const right = text.slice(Math.max(0, before.length - end - offset));
    offset += text.length;
    const insert = !placed && (offset > start || (start === before.length && offset === start));
    n.textContent = left + (insert ? next.slice(start, next.length - end) : "") + right;
    if (insert) placed = true;
  }
}
export function editText(parts: Parts, part: string, id: number, text: string, rtl?: boolean) {
  const doc = read(parts, part);
  const el = shape(doc, id);
  const ps = paragraphs(el);
  const lines = text.split("\n");
  if (lines.length !== ps.length) {
    // A new paragraph may safely inherit one plain run. Never flatten mixed formatting.
    if (ps.some((p) => texts(p).length > 1 || p.getElementsByTagNameNS(A, "hlinkClick").length))
      throw new SlideRefused("mixed-formatting", "Mixed paragraphs");
    // Inserting a line must not shift an untouched paragraph into another style.
    const styles = ps.map((p) => {
      const copy = p.cloneNode(true) as Element;
      texts(copy).forEach((t) => {
        t.textContent = "";
      });
      return copy;
    });
    if (styles.some((style) => !style.isEqualNode(required(styles[0]))))
      throw new SlideRefused("mixed-formatting", "Different paragraph styles");
    while (ps.length > lines.length) ps.pop()?.remove();
    while (ps.length < lines.length) {
      const last = required(ps.at(-1));
      const copy = last.cloneNode(true) as Element;
      last.after(copy);
      ps.push(copy);
    }
  }
  ps.forEach((p, i) => {
    replaceLine(p, required(lines[i]));
    if (rtl !== undefined) {
      const props = child(p, A, "pPr") ?? doc.createElementNS(A, "a:pPr");
      if (!props.parentNode) p.prepend(props);
      props.setAttribute("rtl", rtl ? "1" : "0");
      const align = props.getAttribute("algn");
      if (align === "r" || align === "l") props.setAttribute("algn", rtl ? "r" : "l");
    }
  });
  const next = new Map(parts);
  put(next, part, doc);
  if (shapeText(shape(read(next, part), id)) !== text) throw new Error("Text did not survive");
  return next;
}
