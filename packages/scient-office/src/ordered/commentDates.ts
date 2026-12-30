import {
  commentsPartNameForStory,
  type OoxmlGenericElementNode,
  paraIdOf,
  partNameKey,
  resolveContentTypeOf,
  resolveInternalTarget,
  withNewPart,
  withPart,
  withRelationship,
} from "@docx-editor.dev/core/store";

import { freeId } from "../word/open.ts";
import type { WordPackage } from "../word/tree.ts";
import { changesTo } from "./back.ts";
import type { Effect } from "./change.ts";
import type { WordTree } from "./tree.ts";

interface CommentList {
  readonly name: string;
  readonly prefix: string;
  readonly namespaceUri: string;
  readonly type: string;
}

const IDS: CommentList = {
  name: "commentsIds",
  prefix: "w16cid",
  namespaceUri: "http://schemas.microsoft.com/office/word/2016/wordml/cid",
  type: "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
};
const DATES: CommentList = {
  name: "commentsExtensible",
  prefix: "w16cex",
  namespaceUri: "http://schemas.microsoft.com/office/word/2018/wordml/cex",
  type: "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible",
};

/** Follow the story's relationship. Never replace a part of uncertain ownership. */
function ensureList(pkg: WordPackage, spec: CommentList, id: string) {
  const { name, namespaceUri, type } = spec;
  const owner = pkg.mainDocumentPart;
  const links = pkg.relationships.get(owner)?.filter((r) => r.type === type) ?? [];
  if (links.length > 1 || links[0]?.targetMode === "External") return;
  const raw = links[0]?.rawTarget ?? `${name}.xml`;
  const target = resolveInternalTarget(owner, raw);
  if (!target.ok) return;
  const { partName } = target;
  const media = `application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml`;
  if (!links.length) {
    const key = partNameKey(partName);
    if (pkg.contentTypes.overrides.has(key)) return;
    for (const [file, { root }] of pkg.parts)
      if (
        partNameKey(file) === key ||
        (root.namespaceUri === namespaceUri && root.localName === name)
      )
        return;
    for (const file of pkg.partBytes.keys()) if (partNameKey(file) === key) return;
    const root = element(spec, id, name, {});
    const linked = withRelationship(withNewPart(pkg, partName, root, media), owner, type, raw);
    if (!linked.ok) return;
    pkg = linked.pkg;
  }
  const part = pkg.parts.get(partName);
  const root = part?.root;
  if (
    !part ||
    root?.kind !== "generic" ||
    root.localName !== name ||
    root.namespaceUri !== namespaceUri ||
    resolveContentTypeOf(pkg, partName) !== media
  )
    return;
  const row = (id: string, localName: string, values: Record<string, string>) =>
    element(spec, id, localName, values, root);
  return { pkg, part, root, row };
}

function element(
  spec: CommentList,
  id: string,
  localName: string,
  values: Record<string, string>,
  parent?: OoxmlGenericElementNode,
): OoxmlGenericElementNode {
  const { prefix, namespaceUri } = spec;
  const bound = parent?.namespaceBindings.some(
    (b) => b.prefix === prefix && b.namespaceUri === namespaceUri,
  );
  return {
    id: `${id}/${localName}`,
    kind: "generic",
    namespaceUri,
    prefix,
    localName,
    namespaceBindings: bound ? [] : [{ prefix, namespaceUri }],
    attributes: Object.entries(values).map(([name, value]) => ({
      kind: "genericExtension",
      namespaceUri,
      prefix,
      localName: name,
      value,
    })),
    children: [],
  };
}

/**
 * Word can read w:date as wall time even with a Z suffix. Give only comments
 * authored in this edit an explicit UTC date. An imported date is ambiguous.
 * Record both halves in the same edit so every replica and undo uses the same IDs.
 */
export function commentDates(
  tree: WordTree,
  effects: readonly Effect[],
  localOf: (id: string) => string,
): Effect[] {
  const made = new Set<string>();
  for (const effect of effects) {
    if (effect.kind !== "putNode" || effect.turn || effect.descriptor.kind !== "comment") continue;
    const id = effect.descriptor.logicalId;
    if (!localOf(id).includes("#paste:")) made.add(id);
  }
  if (!made.size) return [];
  const { pkg } = tree;
  const name = commentsPartNameForStory(pkg, pkg.mainDocumentPart);
  const root = name && pkg.parts.get(name)?.root;
  if (!root || root.kind !== "comments") return [];
  const fresh = root.children.flatMap((node) => {
    if (node.kind !== "comment" || !made.has(node.id)) return [];
    const last = node.children.findLast((child) => child.kind === "paragraph");
    const paraId = last && paraIdOf(last);
    const dateUtc = node.attributes.find(
      (a) => a.namespaceUri === node.namespaceUri && a.localName === "date",
    )?.value;
    return paraId && dateUtc?.endsWith("Z") ? [{ id: node.id, paraId, dateUtc }] : [];
  });
  if (!fresh.length) return [];
  const ids = ensureList(pkg, IDS, fresh[0]!.id);
  const dates = ids && ensureList(ids.pkg, DATES, fresh[0]!.id);
  if (!ids || !dates) return [];
  const used = new Set<string>();
  const mapped = new Set<string>();
  for (const node of [...ids.root.children, ...dates.root.children]) {
    if (node.kind === "textValue") continue;
    for (const a of node.attributes) {
      if (a.localName === "durableId") used.add(a.value.toUpperCase());
      if (a.localName === "paraId") mapped.add(a.value.toUpperCase());
    }
  }
  const mappings = [...ids.root.children];
  const added: OoxmlGenericElementNode[] = [];
  for (const { id, paraId, dateUtc } of fresh) {
    if (mapped.has(paraId.toUpperCase())) continue;
    const durableId = freeId(id, (value) => used.has(value));
    used.add(durableId);
    mappings.push(ids.row(id, "commentId", { paraId, durableId }));
    added.push(dates.row(id, "commentExtensible", { durableId, dateUtc }));
  }
  if (added.length === 0) return [];
  // The optional extension list must stay last.
  const times = [...dates.root.children];
  const end = times.findIndex((node) => node.kind !== "textValue" && node.localName === "extLst");
  times.splice(end < 0 ? times.length : end, 0, ...added);
  const next = withPart(dates.pkg, { ...ids.part, root: { ...ids.root, children: mappings } });
  return changesTo(
    withPart(next, { ...dates.part, root: { ...dates.root, children: times } }),
    tree,
  );
}
