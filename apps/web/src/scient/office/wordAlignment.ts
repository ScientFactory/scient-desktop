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

  return (direct: Properties) => {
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
    return { bidi: bidi ?? defaults.bidi, alignment: alignment ?? defaults.alignment };
  };
}

// BetterOffice 0.6.1 takes left/right literally and drops start/end. Word's paragraph
// alignment is relative to the paragraph direction. Resolve it in the preview copy,
// after style inheritance, so an explicit bidi=0 still wins over an RTL style.
export function wordPreviewAlignment(xml: string, styles: string) {
  if (!/\bbidi\b/.test(xml) && !/\bbidi\b/.test(styles)) return xml;
  const resolve = paragraphStyles(styles || "<styles/>");
  const edits: Edit[] = [];
  const parser = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  let paragraph:
    | {
        direct: Properties;
        insert: number;
        hasProperties: boolean;
        jc?: { start: number; end: number };
      }
    | undefined;
  parser.on("opentag", (tag) => {
    const name = tag.uri === word ? tag.local : "";
    path.push(name);
    if (name === "p" && path.length === 3 && path[1] === "body" && !tag.isSelfClosing) {
      paragraph = { direct: {}, insert: parser.position, hasProperties: false };
    }
    if (!paragraph) return;
    if (name === "pPr" && path.length === 4) {
      if (tag.isSelfClosing) {
        paragraph = undefined;
        return;
      }
      paragraph.hasProperties = true;
      paragraph.insert = parser.position;
    }
    if (!name || path.length !== 5 || path[3] !== "pPr") return;
    properties(tag, paragraph.direct);
    if (name === "jc") {
      if (paragraph.jc) {
        paragraph = undefined;
        return;
      }
      paragraph.jc = { start: xml.lastIndexOf("<", parser.position - 1), end: parser.position };
    }
  });
  parser.on("closetag", (tag) => {
    const depth = path.length;
    path.pop();
    if (!paragraph) return;
    if (depth === 5 && tag.uri === word && tag.local === "jc" && paragraph.jc)
      paragraph.jc.end = parser.position;
    if (depth !== 3) return;
    const { direct, insert, hasProperties, jc } = paragraph;
    paragraph = undefined;
    const style = resolve(direct);
    const alignment = style?.alignment;
    if (!alignment || !["start", "end", "left", "right"].includes(alignment)) return;
    if (!style.bidi && (style.bidi !== false || alignment !== "end")) return;
    const right = !style.bidi || alignment === "left" || alignment === "start";
    const value = right ? "right" : "left";
    const prop = `<w:jc xmlns:w="${word}" w:val="${value}"/>`;
    const replacement = hasProperties ? prop : `<w:pPr xmlns:w="${word}">${prop}</w:pPr>`;
    edits.push({ start: jc?.start ?? insert, end: jc?.end ?? insert, replacement });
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
