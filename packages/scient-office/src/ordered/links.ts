import { attributeOf } from "../word/props.ts";
import {
  fromEngine,
  isText,
  type WordAttribute,
  type WordElement,
  type WordPackage,
} from "../word/tree.ts";

import { hasFile } from "./numbers.ts";

const LINKS = "http://schemas.openxmlformats.org/package/2006/relationships";
const LINKS_TYPE = "application/vnd.openxmlformats-package.relationships+xml";
let made = 0;

/**
 * The engine keeps links three times: as a list, those that leave the document in another, and
 * as the part that is written to the file. Its journal speaks only of the first.
 */
export function withLinks(before: WordPackage, pkg: WordPackage): WordPackage {
  if (pkg.relationships === before.relationships) return pkg;
  const known = new Map(pkg.externalTargets.map((t) => [`${t.ownerPart}\n${t.id}`, t]));
  const externalTargets = [...pkg.relationships.values()].flat().flatMap((link) => {
    if (link.targetMode !== "External") return [];
    const had = known.get(`${link.ownerPart}\n${link.id}`);
    if (had?.rawTarget === link.rawTarget) return [had];
    const { ownerPart, id, type, rawTarget } = link;
    const sinkSafe = /^(?:https?|mailto):/iu.test(rawTarget);
    return [{ ownerPart, id, type, rawTarget, sinkSafe }];
  });
  const parts = new Map(pkg.parts);
  for (const [owner, links] of pkg.relationships) {
    if (before.relationships.get(owner) === links) continue;
    const slash = owner.lastIndexOf("/");
    const name = `${owner.slice(0, slash)}/_rels/${owner.slice(slash + 1)}.rels`;
    if (!hasFile(pkg, owner)) {
      parts.delete(name);
      continue;
    }
    const part = parts.get(name);
    const plain = (localName: string, attributes: WordAttribute[] = []): WordElement => ({
      id: `${name}#${(made += 1)}`,
      kind: "generic",
      namespaceUri: LINKS,
      localName,
      namespaceBindings: attributes.length > 0 ? [] : [{ prefix: "", namespaceUri: LINKS }],
      attributes,
      children: [],
    });
    const root = part === undefined ? plain("Relationships") : fromEngine(part.root);
    const children = links.map((link) => {
      const values = [
        ["Id", link.id],
        ["Type", link.type],
        ["Target", link.rawTarget],
        ...(link.targetMode === "External" ? [["TargetMode", "External"]] : []),
      ] as Array<[string, string]>;
      const had = root.children.find(
        (node) => !isText(node) && values.every(([key, value]) => attributeOf(node, key) === value),
      );
      return (
        had ??
        plain(
          "Relationship",
          values.map(([localName, value]) => ({
            kind: "genericExtension",
            namespaceUri: "",
            localName,
            value,
          })),
        )
      );
    });
    parts.set(name, {
      ...(part ?? { id: name, name, contentType: LINKS_TYPE }),
      root: { ...root, children } as never,
    });
  }
  return { ...pkg, parts, externalTargets };
}
