import {
  directParagraphProperties,
  findNode,
  paragraphTextOf,
  parentNodeOf,
  stylesPartOf,
  type StoryScope,
  type TreeDocOp,
} from "@docx-editor.dev/core/store";

import { attributeOf, childNamed } from "../word/props.ts";
import { fromEngine, isText, type WordElement, type WordPackage } from "../word/tree.ts";

const letter = /\p{L}/u;
export const rtlLetter =
  /(?=\p{L})[\p{Script_Extensions=Hebrew}\p{Script_Extensions=Arabic}\p{Script_Extensions=Syriac}\p{Script_Extensions=Thaana}\p{Script_Extensions=Nko}\p{Script_Extensions=Adlam}]/u;
interface Style {
  readonly base?: string | undefined;
  readonly direction?: "ltr" | "rtl" | undefined;
  readonly aligned: boolean;
}

function readStyle(style: WordElement | undefined): Style {
  const pr = style && childNamed(style, "pPr");
  const bidi = pr && childNamed(pr, "bidi");
  return {
    base: style && attributeOf(childNamed(style, "basedOn"), "val"),
    direction: bidi && (/^(?:0|false|off)$/u.test(attributeOf(bidi, "val") ?? "") ? "ltr" : "rtl"),
    aligned: !!pr && !!childNamed(pr, "jc"),
  };
}

const stylesByRoot = new WeakMap<
  WordElement,
  {
    styles: Map<string, Style>;
    usual: string | undefined;
    defaults: Style;
  }
>();

// The style sheet stays immutable across keystrokes. Resolve only the active
// chain, including docDefaults and a non-standard name for the default style.
function resolveStyle(pkg: WordPackage, id: string | undefined) {
  const part = stylesPartOf(pkg);
  const root = part && fromEngine(part.root);
  if (!root) return { aligned: id !== undefined, direction: undefined };
  let sheet = stylesByRoot.get(root);
  if (!sheet) {
    const defaults = childNamed(root, "docDefaults");
    sheet = {
      styles: new Map(),
      usual: undefined,
      defaults: readStyle(defaults && childNamed(defaults, "pPrDefault")),
    };
    for (const node of root.children) {
      if (isText(node) || attributeOf(node, "type") !== "paragraph") continue;
      const key = attributeOf(node, "styleId");
      if (key === undefined) continue;
      if (/^(1|true|on)$/u.test(attributeOf(node, "default") ?? "")) sheet.usual = key;
      sheet.styles.set(key, readStyle(node));
    }
    stylesByRoot.set(root, sheet);
  }
  let key = id ?? sheet.usual;
  let direction: Style["direction"];
  let aligned = sheet.defaults.aligned;
  // An unknown style or a cycle leaves the paragraph alone.
  for (let left = sheet.styles.size; key !== undefined; left--) {
    const style = sheet.styles.get(key);
    if (!style || left === 0) return { aligned: true, direction };
    direction ??= style.direction;
    aligned ||= style.aligned;
    key = style.base;
  }
  return { direction: direction ?? sheet.defaults.direction, aligned };
}

export function styleDirection(pkg: WordPackage, id?: string) {
  return resolveStyle(pkg, id).direction;
}

function directionMark(node: unknown) {
  const pr = childNamed(fromEngine(node), "pPr");
  return pr && childNamed(pr, "bidi");
}

// Word clones w:bidi when splitting. Only the ones we authored in this session
// are safe to drop on the next English paragraph. No private flags in the DOCX.
export class ParagraphDirection {
  readonly #auto = new WeakSet<WordElement>();
  readonly #neutral = new WeakSet<TreeDocOp>();
  readonly #prefixes = new WeakSet<object>();
  readonly #manual = new Set<string>();
  readonly #added = new WeakSet<TreeDocOp>();

  choose(id: string) {
    this.#manual.add(id);
  }

  prepare(
    ops: ReadonlyArray<TreeDocOp>,
    scope: StoryScope,
    pkg: WordPackage,
  ): ReadonlyArray<TreeDocOp> {
    const [insert] = ops;
    if (scope.kind !== "body" || !insert) return ops;
    const part = pkg.parts.get(pkg.mainDocumentPart);
    if (!part) return ops;
    // Backspace can correct a typed number before any letter has chosen a side.
    if (insert.op === "deleteText" && ops.length === 1 && !insert.revision) {
      const p = findNode(part, insert.paragraphId);
      if (p && this.#prefixes.has(p)) this.#neutral.add(insert);
      return ops;
    }
    if (insert.op === "splitParagraph") {
      if (this.#manual.has(insert.paragraphId)) return ops;
      const p = findNode(part, insert.paragraphId);
      const mark = p?.kind === "paragraph" && directionMark(p);
      if (mark && this.#auto.has(mark)) this.#added.add(insert);
      return ops;
    }
    if (
      insert.op !== "insertText" ||
      insert.revision ||
      insert.inside ||
      insert.textFormFieldId ||
      ops.some((op) => op !== insert && op.op !== "setRunProperties")
    )
      return ops;
    const id = insert.paragraphId;
    if (this.#manual.has(id)) return ops;
    const p = findNode(part, id);
    if (p?.kind !== "paragraph") return ops;
    const mark = directionMark(p);
    const auto = mark && this.#auto.has(mark);
    const first = letter.exec(insert.text)?.[0];
    if (first && !auto && !rtlLetter.test(first)) return ops;
    // Even a number-only paragraph from the file has an established layout.
    // Follow a neutral prefix only while this person is typing it here.
    if (!this.#prefixes.has(p) && paragraphTextOf(part, id) !== "") return ops;
    if (
      parentNodeOf(part, id)?.localName !== "body" ||
      /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(insert.text) ||
      p.children.some(
        (c) =>
          c.kind !== "paragraphProperties" &&
          (c.kind !== "run" ||
            c.children.some((e) => e.kind !== "text" && e.kind !== "runProperties")),
      )
    )
      return ops;
    if (!first) {
      this.#neutral.add(insert);
      return ops;
    }
    const right = rtlLetter.test(first);
    const para = fromEngine(p);
    const pr = childNamed(para, "pPr");
    if (
      pr &&
      pr.children.some(
        (c) => isText(c) || !["pStyle", "bidi", "rPr", "spacing", "ind"].includes(c.localName),
      )
    )
      return ops;
    const properties = directParagraphProperties(part, id);
    const hasDirection = properties.some((c) => c.localName === "bidi");
    if (hasDirection === right || (hasDirection && !auto)) return ops;
    const style = resolveStyle(
      pkg,
      properties.find((c) => c.localName === "pStyle")?.attributes?.["val"],
    );
    if (style.aligned || style.direction !== undefined) return ops;
    const format: TreeDocOp = {
      op: "setParagraphProperties",
      paragraphId: id,
      properties: right
        ? [...properties, { localName: "bidi" }]
        : properties.filter((c) => c.localName !== "bidi"),
    };
    this.#added.add(format);
    return [format, ...ops];
  }

  committed(ops: ReadonlyArray<TreeDocOp>, pkg: WordPackage) {
    const part = pkg.parts.get(pkg.mainDocumentPart);
    if (!part) return;
    for (const op of ops) {
      if (!("paragraphId" in op)) continue;
      const manualSplit = op.op === "splitParagraph" && this.#manual.has(op.paragraphId);
      if (!manualSplit && !this.#added.has(op) && !this.#neutral.has(op)) continue;
      const paragraph = findNode(part, op.paragraphId);
      if (paragraph?.kind !== "paragraph") continue;
      if (this.#neutral.has(op)) this.#prefixes.add(paragraph);
      if (!manualSplit && !this.#added.has(op)) continue;
      const mark = directionMark(paragraph);
      if (mark && !manualSplit) this.#auto.add(mark);
      if (op.op !== "splitParagraph") continue;
      const body = parentNodeOf(part, op.paragraphId);
      if (body?.localName !== "body") continue;
      const index = body.children.findIndex((c) => c.id === op.paragraphId);
      const next = body.children[index + 1];
      if (index < 0 || next?.kind !== "paragraph") continue;
      if (manualSplit) {
        this.choose(next.id);
        continue;
      }
      const tail = directionMark(next);
      if (tail) this.#auto.add(tail);
    }
  }
}
