import { SaxesParser, type SaxesTagNS } from "saxes";

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

type Properties = { bidi?: boolean; alignment?: string; base?: string };
type Edit = { start: number; end: number; replacement: string };

function attribute(tag: SaxesTagNS, name: string) {
  return Object.values(tag.attributes).find((a) => a.uri === word && a.local === name)?.value;
}

function properties(tag: SaxesTagNS, target: Properties) {
  const value = attribute(tag, "val");
  if (tag.local === "bidi") target.bidi = !["false", "off", "0"].includes(value ?? "");
  if (tag.local === "jc" && value) target.alignment = value;
  if (tag.local === "pStyle" && value) target.base = value;
}

function paragraphStyles(xml: string) {
  const styles = new Map<string, Properties>();
  const defaults: Properties = {};
  let defaultId = "";
  let current: Properties | undefined;
  const path: string[] = [];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", (tag) => {
    const name = tag.uri === word ? tag.local : "";
    path.push(name);
    if (path.length === 3 && name === "pPrDefault" && path[1] === "docDefaults") current = defaults;
    if (path.length === 2 && name === "style" && attribute(tag, "type") === "paragraph") {
      const id = attribute(tag, "styleId");
      if (!id) return;
      current = {};
      styles.set(id, current);
      if (["true", "1", "on"].includes(attribute(tag, "default") ?? "")) defaultId = id;
    }
    if (!current || !name) return;
    if (name === "basedOn" && path.length === 3) current.base = attribute(tag, "val") ?? "";
    if (path.at(-2) === "pPr" && path.length === (current === defaults ? 5 : 4))
      properties(tag, current);
  });
  parser.on("closetag", () => {
    if (path.length === (current === defaults ? 3 : 2)) current = undefined;
    path.pop();
  });
  parser.write(xml).close();

  return (direct: Properties, inCell: boolean) => {
    let { bidi, alignment } = direct;
    let id = direct.base ?? defaultId;
    // Refuse cyclic or excessively deep chains, even on an already bounded archive.
    for (let depth = 0; id && (bidi === undefined || alignment === undefined); depth++) {
      const style = styles.get(id);
      if (!style || depth >= 32) return;
      bidi ??= style.bidi;
      alignment ??= style.alignment;
      id = style.base ?? "";
    }
    // Table styles can override document defaults, but not the paragraph
    // style or direct paragraph properties. Leave unresolved cells alone.
    if (inCell && (bidi === undefined || alignment === undefined)) return;
    return { bidi: bidi ?? defaults.bidi, alignment: alignment ?? defaults.alignment };
  };
}

// BetterOffice 0.6.1 takes left/right literally and drops start/end. Word's paragraph
// alignment is relative to the paragraph direction. Resolve it in the preview copy,
// after style inheritance, so an explicit bidi=0 still wins over an RTL style.
export function wordPreviewAlignment(xml: string, styles: string) {
  const bidiElement = /<(?:[\w.-]+:)?bidi(?=[\s/>])/;
  if (!bidiElement.test(xml) && !bidiElement.test(styles)) return xml;
  const resolve = paragraphStyles(styles || "<styles/>");
  const edits: Edit[] = [];
  const parser = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  const containers = new Set(["sdt", "sdtContent", "tbl", "tr", "tc"]);
  let paragraph:
    | {
        depth: number;
        direct: Properties;
        insert: number;
        hasProperties: boolean;
        prefix: string;
        jc?: { start: number; end: number };
      }
    | undefined;

  // Saxes reports the position just after the closing quote. Only replace
  // the value itself, preserving prefixes and other attributes even on
  // documents already at the archive's input limit.
  const values = new Map<string, number>();
  parser.on("opentagstart", () => values.clear());
  parser.on("attribute", (attr) => {
    if (attr.local === "val") values.set(attr.name, parser.position - 1);
  });
  parser.on("opentag", (tag) => {
    const name = tag.uri === word ? tag.local : "";
    path.push(name);
    if (
      name === "p" &&
      !tag.isSelfClosing &&
      path[1] === "body" &&
      path.slice(2, -1).every((parent) => containers.has(parent))
    ) {
      paragraph = {
        depth: path.length,
        direct: {},
        insert: parser.position,
        hasProperties: false,
        prefix: tag.prefix,
      };
    }
    if (!paragraph) return;
    const depth = path.length - paragraph.depth;
    if (name === "pPr" && depth === 1) {
      if (tag.isSelfClosing) {
        paragraph = undefined;
        return;
      }
      paragraph.hasProperties = true;
      paragraph.prefix = tag.prefix;
      paragraph.insert = parser.position;
    }
    if (!name || depth !== 2 || path.at(-2) !== "pPr") return;
    properties(tag, paragraph.direct);
    if (name === "jc") {
      const attr = Object.values(tag.attributes).find((a) => a.uri === word && a.local === "val");
      const end = attr && values.get(attr.name);
      if (paragraph.jc || end === undefined) {
        paragraph = undefined;
        return;
      }
      paragraph.jc = { start: xml.lastIndexOf(xml[end]!, end - 1) + 1, end };
    }
  });
  parser.on("closetag", () => {
    const depth = path.length;
    path.pop();
    if (!paragraph || depth !== paragraph.depth) return;
    const { direct, insert, hasProperties, jc, prefix } = paragraph;
    paragraph = undefined;
    const style = resolve(direct, path.includes("tc"));
    if (!style?.alignment) return;
    const { alignment, bidi } = style;
    if (!["start", "end", "left", "right"].includes(alignment)) return;
    if (!bidi && !(bidi === false && alignment === "end")) return;
    const value = !bidi || alignment === "left" || alignment === "start" ? "right" : "left";
    if (jc) {
      edits.push({ ...jc, replacement: value });
      return;
    }
    // Reuse the in-scope Word prefix for an inherited alignment. Bound
    // additional markup independently of the size of source attributes.
    if (!prefix || prefix.length > 16) return;
    const prop = `<${prefix}:jc ${prefix}:val="${value}"/>`;
    const replacement = hasProperties ? prop : `<${prefix}:pPr>${prop}</${prefix}:pPr>`;
    edits.push({ start: insert, end: insert, replacement });
  });
  parser.write(xml).close();
  let out = "";
  let offset = 0;
  for (const { start, end, replacement } of edits) {
    out += xml.slice(offset, start) + replacement;
    offset = end;
  }
  return out + xml.slice(offset);
}
