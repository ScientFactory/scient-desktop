import { attributeOf, childNamed } from "./props.ts";
import { isText, type WordElement, type WordPackage } from "./tree.ts";

interface Styles {
  readonly levels: ReadonlyMap<string, number>;
  readonly usualId?: string | undefined;
  readonly names: ReadonlyMap<string, string>;
  /** What a paragraph has that names no style. */
  readonly usual: string;
}
const read = new WeakMap<object, Styles>();
const NONE: Styles = { names: new Map(), levels: new Map(), usual: "Normal" };

/** The names of the paragraph styles by ID. Another program may give them other IDs. */
export function stylesOf(pkg: WordPackage): Styles {
  const root = pkg.parts.get("/word/styles.xml")?.root as unknown as WordElement | undefined;
  if (root === undefined) return NONE;
  let known = read.get(root);
  if (known === undefined) {
    const names = new Map<string, string>();
    let usual = NONE.usual;
    let usualId: string | undefined;
    const parents = new Map<string, string>();
    const levels = new Map<string, number>();
    for (const style of root.children) {
      if (isText(style) || attributeOf(style, "type") !== "paragraph") continue;
      const id = attributeOf(style, "styleId");
      if (id === undefined) continue;
      const name = style.children.find((c) => !isText(c) && c.localName === "name");
      names.set(id, attributeOf(name as WordElement | undefined, "val") ?? id);
      if (/^(?:1|true|on)$/u.test(attributeOf(style, "default") ?? "")) {
        usual = names.get(id)!;
        usualId = id;
      }
      const parent = attributeOf(childNamed(style, "basedOn"), "val");
      if (parent) parents.set(id, parent);
      const level = levelOf(childNamed(style, "pPr"));
      if (level !== undefined) levels.set(id, level);
    }
    for (const id of parents.keys()) {
      let parent = parents.get(id);
      // Imported styles can have a cyclic basedOn chain.
      for (let depth = 0; parent && depth < parents.size && !levels.has(id); depth++) {
        const level = levels.get(parent);
        if (level !== undefined) levels.set(id, level);
        parent = parents.get(parent);
      }
    }
    read.set(root, (known = { names, usual, usualId, levels }));
  }
  return known;
}

const levelOf = (properties: WordElement | undefined) => {
  const raw = properties && attributeOf(childNamed(properties, "outlineLvl"), "val");
  return raw !== undefined && /^[0-9]$/u.test(raw) ? Number(raw) + 1 : undefined;
};

// A direct level of 9 opts out of the outline, including on Heading styles.
export function headingLevelOf(
  styles: Styles,
  properties: WordElement | undefined,
  id: string | undefined,
  name: string,
) {
  const level =
    levelOf(properties) ??
    styles.levels.get(id ?? styles.usualId ?? "") ??
    Number(/^heading\s*([1-9])$/iu.exec(name)?.[1]);
  return level >= 1 && level <= 9 ? level : undefined;
}
