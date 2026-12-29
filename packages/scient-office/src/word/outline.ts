import { attributeOf, childNamed } from "./props.ts";
import { paragraphsIn, piecesOf, type WordParagraph } from "./read.ts";
import {
  fromEngine,
  isParagraph,
  isStory,
  isText,
  type WordElement,
  type WordNode,
  type WordPackage,
  type WordShell,
} from "./tree.ts";

/** A paragraph and everything about it that two versions of a document can differ in. */
export interface OutlineParagraph extends WordParagraph {
  readonly kind: "paragraph";
  /** How each letter of `text` looks, with the link or control around it. */
  readonly looks: ReadonlyArray<string>;
  /** Who suggested each letter of `text`, or null. */
  readonly by: ReadonlyArray<string | null>;
  /** Words suggested for deletion, by the place in `text` they stand at. */
  readonly struck: ReadonlyArray<{
    readonly at: number;
    readonly text: string;
    readonly by: string;
  }>;
  /** The text without what is suggested. */
  readonly before: string;
  /** Pictures, notes, codes of citations and anything else that is no letter. */
  readonly objects: ReadonlyArray<string>;
  /** Settings of the paragraph, without its style. */
  readonly settings: string;
}
export interface OutlineRow {
  readonly kind: "row";
  readonly cells: ReadonlyArray<OutlineBox>;
  readonly text: string;
  readonly settings: string;
}
export interface OutlineTable {
  readonly kind: "table";
  readonly rows: ReadonlyArray<OutlineRow>;
  readonly text: string;
  readonly settings: string;
}
/** A cell, a note, a content control, or a part as a whole. */
export interface OutlineBox {
  readonly kind: "box";
  readonly name: string;
  readonly blocks: ReadonlyArray<OutlineBlock>;
  readonly text: string;
  readonly settings: string;
  /** What stands among its blocks and is none, such as a bookmark. */
  readonly others: ReadonlyArray<string>;
}
export type OutlineBlock = OutlineParagraph | OutlineTable | OutlineBox;
export interface OutlineComment {
  readonly author: string;
  readonly text: string;
  /** The words it is about. */
  readonly quote: string;
  /** Whether it is resolved, and what it answers. */
  readonly state: string;
}
export interface Outline {
  readonly stories: ReadonlyMap<string, OutlineBox>;
  readonly comments: ReadonlyArray<OutlineComment>;
  /** Everything else in the file, by its name. */
  readonly parts: ReadonlyMap<string, string>;
  readonly pictures: ReadonlySet<string>;
  /** What each style looks like, by its kind and name. */
  readonly styles: ReadonlyMap<string, string>;
}

const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/** Marks of the program that wrote the file. They say nothing about the document. */
const NOISE = new Set([
  "proofErr",
  "lastRenderedPageBreak",
  "commentRangeStart",
  "commentRangeEnd",
  "commentReference",
  "annotationRef",
  "bookmarkEnd",
  "rsids",
  "proofState",
  "zoom",
]);
const isNoise = (node: WordElement) =>
  NOISE.has(node.localName) ||
  (node.localName === "bookmarkStart" && attributeOf(node, "name") === "_GoBack");
/** Parts another program writes anew without anyone having changed anything. */
const OWN_PARTS =
  /^\/(?:_rels\/|docProps\/|word\/(?:fontTable|webSettings|people|comments\w*|_rels\/)|\[Content)|\.rels$/u;
const SUGGESTED = /^(?:ins|del|moveFrom|moveTo)$/u;

function hash(bytes: Uint8Array): string {
  let [a, b] = [0x811c9dc5, 0x1000193];
  for (const byte of bytes) {
    a = Math.imul(a ^ byte, 0x1000193);
    b = Math.imul(b ^ byte, 0x5bd1e995) + 1;
  }
  return `${bytes.length}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}
const pictures = new WeakMap<Uint8Array, string>();
const nameOfPicture = (bytes: Uint8Array) => {
  let name = pictures.get(bytes);
  if (name === undefined) pictures.set(bytes, (name = hash(bytes)));
  return name;
};

/** A document as merging compares it, without what differs between two files that say the same. */
export function outlineOf(pkg: WordPackage): Outline {
  const read = new Map(paragraphsIn(pkg).map((paragraph) => [paragraph.nodeId, paragraph]));

  // Another program may give a style another ID.
  const styleNames = new Map<string, string>();
  const styleRoot = [...pkg.parts.values()]
    .map(({ root }) => fromEngine(root))
    .find((root) => root.localName === "styles");
  const styleList = (styleRoot?.children ?? []).flatMap((style) =>
    isText(style) || style.localName !== "style"
      ? []
      : [{ style, name: attributeOf(childNamed(style, "name"), "val") ?? "" }],
  );
  for (const { style, name } of styleList)
    styleNames.set(attributeOf(style, "styleId") ?? "", name);

  const target = (part: string, id: string) => {
    const link = pkg.relationships.get(part)?.find((each) => each.id === id);
    if (link === undefined) return id;
    const name = link.rawTarget.startsWith("/")
      ? link.rawTarget
      : `${part.slice(0, part.lastIndexOf("/") + 1)}${link.rawTarget}`;
    const bytes = pkg.partBytes.get(name);
    return bytes === undefined || pkg.parts.has(name) ? link.rawTarget : nameOfPicture(bytes);
  };
  const attributes = (shell: WordShell, part: string) =>
    shell.attributes
      .flatMap(({ localName, namespaceUri, value, kind }): string[] => {
        if (kind === "xmlSpace" || /^(?:rsid\w*|paraId|textId|Ignorable)$/u.test(localName))
          return [];
        if (namespaceUri === RELATIONSHIPS) return [`${localName}=${target(part, value)}`];
        if (localName === "id" || localName === "styleId") return [];
        const isStyle =
          localName === "val" && /^(?:[prt](?:bl)?Style|basedOn|next|link)$/u.test(shell.localName);
        return [`${localName}=${isStyle ? (styleNames.get(value) ?? value) : value}`];
      })
      .sort()
      .join();
  const plain = (node: WordNode, part: string): string => {
    if (isText(node)) return JSON.stringify(node.value);
    if (isNoise(node) || (node.localName === "id" && node.children.length === 0)) return "";
    const inner = node.children.map((child) => plain(child, part));
    // Settings have no order of their own.
    if (/Pr$/u.test(node.localName)) inner.sort();
    const own = attributes(node, part);
    return `<${node.localName}${own && ` ${own}`}>${inner.join("")}</>`;
  };
  /** How something looks, without what it holds. */
  const look = (node: WordNode, part: string): string => {
    if (isText(node)) return JSON.stringify(node.value);
    if (isStory(node)) return "";
    const own = attributes(node, part);
    const inner = node.children.map((child) => look(child, part)).sort();
    return `<${node.localName}${own && ` ${own}`}>${inner.join("")}</>`;
  };
  const lookOfRun = (run: WordElement, part: string) => {
    const props = childNamed(run, "rPr");
    const own = look({ ...run, children: props === undefined ? [] : [props] }, part).slice(3, -3);
    return own === "<rPr></>" ? "" : own;
  };
  const lookOfWrap = (wrap: WordElement, part: string) => {
    const beside = wrap.localName === "sdt" ? wrap.children : [];
    return look(
      { ...wrap, children: beside.filter((c) => isText(c) || c.localName !== "sdtContent") },
      part,
    );
  };
  /** Settings that differ from none at all. */
  const settingsOf = (node: WordElement, names: ReadonlyArray<string>, part: string) =>
    names
      .map((name) => {
        const holder = childNamed(node, name);
        const value = holder === undefined ? "" : plain(holder, part);
        return value === `<${name}></>` ? "" : value;
      })
      .join("");

  const paragraphOf = (node: WordElement, part: string): OutlineParagraph => {
    const own = read.get(node.id)!;
    const letters: string[] = [];
    const by: Array<string | null> = [];
    const struck: Array<{ at: number; text: string; by: string }> = [];
    const objects: string[] = [];
    let before = "";
    let last: { readonly run: unknown; readonly wraps: unknown; readonly look: string } | null =
      null;
    for (const piece of piecesOf(node)) {
      const { run, wraps, value } = piece;
      const authorOf = (wrap: WordElement | undefined) =>
        wrap && (attributeOf(wrap, "author") ?? "");
      const suggested = wraps.filter(({ localName }) => SUGGESTED.test(localName));
      const gone = suggested.find(({ localName }) => /^(?:del|moveFrom)$/u.test(localName));
      const come = authorOf(suggested.find((wrap) => wrap !== gone));
      if (!piece.text) {
        const kept = plain(piece.node, part);
        if (kept !== "" && !/^<fldChar .*=(?:separate|end)></u.test(kept))
          objects.push(gone === undefined ? kept : `struck ${kept}`);
        if (piece.end === piece.start) continue;
      }
      if (gone === undefined || come === undefined) before += come === undefined ? value : "";
      if (piece.struck) {
        struck.push({ at: letters.length, text: value, by: authorOf(gone)! });
        continue;
      }
      if (last === null || last.run !== run || last.wraps !== wraps) {
        const around: string[] = wraps
          .filter((wrap) => !suggested.includes(wrap))
          .map((wrap) => lookOfWrap(wrap, part));
        const looks: string = run === null ? "" : lookOfRun(run, part);
        last = { run, wraps, look: `${around.join("")}${looks}` };
      }
      for (let i = 0; i < value.length; i += 1) {
        letters.push(piece.text ? last.look : "");
        by.push(come ?? null);
      }
    }
    const props = childNamed(node, "pPr");
    const settings =
      props === undefined
        ? ""
        : props.children
            .filter((child) => isText(child) || child.localName !== "pStyle")
            .map((child) => plain(child, part))
            .filter((value) => value !== "<rPr></>")
            .sort()
            .join("");
    return { ...own, kind: "paragraph", looks: letters, by, struck, before, objects, settings };
  };

  const boxOf = (node: WordElement, name: string, part: string, holder = node): OutlineBox => {
    const blocks: OutlineBlock[] = [];
    const others: string[] = [];
    for (const child of node.children) {
      if (isText(child) || isNoise(child)) continue;
      if (isParagraph(child)) blocks.push(paragraphOf(child, part));
      else if (child.localName === "tbl") blocks.push(tableOf(child, part));
      else if (child.localName === "sdt") {
        const inner = childNamed(child, "sdtContent");
        if (inner !== undefined) blocks.push(boxOf(inner, "sdt", part, child));
      } else if (child.children.some((c) => isParagraph(c) || (!isText(c) && c.kind === "table")))
        blocks.push(boxOf(child, child.localName, part));
      else if (!/^(?:tcPr|sectPr)$/u.test(child.localName)) others.push(plain(child, part));
    }
    return {
      kind: "box",
      name,
      blocks,
      others,
      text: blocks.map((block) => block.text).join("\n"),
      settings: settingsOf(holder, ["tcPr", "sectPr", "sdtPr"], part),
    };
  };
  const rowsIn = (node: WordElement): WordElement[] =>
    node.children.flatMap((child) =>
      isText(child)
        ? []
        : child.localName === "tr"
          ? [child]
          : /^(?:sdt|sdtContent|ins|del|customXml)$/u.test(child.localName)
            ? rowsIn(child)
            : [],
    );
  const cellsIn = (node: WordElement): WordElement[] =>
    node.children.flatMap((child) =>
      isText(child)
        ? []
        : child.localName === "tc"
          ? [child]
          : /^(?:sdt|sdtContent|customXml)$/u.test(child.localName)
            ? cellsIn(child)
            : [],
    );
  const tableOf = (node: WordElement, part: string): OutlineTable => {
    const rows = rowsIn(node).map((row): OutlineRow => {
      const cells = cellsIn(row).map((cell) => boxOf(cell, "tc", part));
      return {
        kind: "row",
        cells,
        text: cells.map(({ text }) => text).join("\t"),
        settings: settingsOf(row, ["tblPrEx", "trPr"], part),
      };
    });
    return {
      kind: "table",
      rows,
      text: rows.map(({ text }) => text).join("\n"),
      settings: settingsOf(node, ["tblPr", "tblGrid"], part),
    };
  };

  const roots = [...pkg.parts].map(([name, { root }]) => [name, fromEngine(root)] as const);
  const textIn = (node: WordNode): string =>
    isText(node)
      ? ""
      : node.localName === "t"
        ? node.children.map((child) => (isText(child) ? child.value : "")).join("")
        : node.children.map(textIn).join("");
  // Another program may number notes anew, so they go by the order the text refers to them.
  const cited: string[] = [];
  const cite = (node: WordNode) => {
    if (isText(node)) return;
    const note = /^(foot|end)noteReference$/u.exec(node.localName);
    if (note !== null) cited.push(`${note[1]}notes ${attributeOf(node, "id")}`);
    node.children.forEach(cite);
  };
  for (const [name, root] of roots) if (name === pkg.mainDocumentPart) cite(root);

  const stories = new Map<string, OutlineBox>();
  const parts = new Map<string, string>();
  for (const [name, root] of roots) {
    if (root.localName === "document") {
      const body = childNamed(root, "body");
      if (body !== undefined && name === pkg.mainDocumentPart)
        stories.set("body", boxOf(body, "body", name));
      parts.set(name, root.children.flatMap((c) => (c === body ? [] : [plain(c, name)])).join(""));
    } else if (/^(?:hdr|ftr)$/u.test(root.localName))
      stories.set(name, boxOf(root, root.localName, name));
    else if (/^(?:foot|end)notes$/u.test(root.localName)) {
      // Lines that part the notes from the text are in there too.
      const place = (note: WordNode) => {
        const at = cited.indexOf(`${root.localName} ${attributeOf(note, "id")}`);
        return at < 0 ? cited.length : at;
      };
      const real = root.children
        .filter((note) => /^(?:normal|)$/u.test(attributeOf(note, "type") ?? ""))
        .toSorted((a, b) => place(a) - place(b));
      stories.set(name, boxOf({ ...root, children: real }, root.localName, name));
    } else if (root !== styleRoot && !OWN_PARTS.test(name)) parts.set(name, plain(root, name));
  }
  const media = [...pkg.partBytes].flatMap(([name, bytes]) =>
    /\.(?:xml|rels)$/u.test(name) || OWN_PARTS.test(name) ? [] : [nameOfPicture(bytes)],
  );
  const styles = new Map(
    styleList.map(({ style, name }) => [
      `${attributeOf(style, "type")} ${name}`,
      plain(style, "/word/styles.xml"),
    ]),
  );
  return { stories, comments: commentsOf(pkg, textIn), parts, pictures: new Set(media), styles };
}

function commentsOf(pkg: WordPackage, textIn: (node: WordNode) => string): OutlineComment[] {
  const all = new Map([...pkg.parts].map(([name, { root }]) => [name, fromEngine(root)]));
  const list = [...all.values()].find((root) => root.localName === "comments");
  if (list === undefined) return [];
  const quotes = new Map<string, string>();
  const open = new Set<string>();
  const walk = (node: WordNode) => {
    if (isText(node)) return;
    const id = attributeOf(node, "id") ?? "";
    if (node.localName === "commentRangeStart") open.add(id);
    else if (node.localName === "commentRangeEnd") open.delete(id);
    else if (node.localName === "t" && open.size > 0)
      for (const each of open) quotes.set(each, (quotes.get(each) ?? "") + textIn(node));
    else node.children.forEach(walk);
  };
  for (const [name, root] of all) if (!name.includes("comments")) walk(root);
  const comments = list.children.flatMap((node) => {
    if (isText(node)) return [];
    const last = node.children.findLast(isParagraph);
    const text = node.children.map(textIn).join("\n");
    return [
      {
        paraId: attributeOf(last, "paraId") ?? "",
        author: attributeOf(node, "author") ?? "",
        text,
        quote: quotes.get(attributeOf(node, "id") ?? "") ?? "",
      },
    ];
  });
  const threads = new Map(
    ([...all.values()].find((root) => root.localName === "commentsEx")?.children ?? []).map(
      (each) => [attributeOf(each, "paraId") ?? "", each],
    ),
  );
  return comments.map(({ paraId, ...comment }) => {
    const thread = threads.get(paraId);
    const parent = comments.find((each) => each.paraId === attributeOf(thread, "paraIdParent"));
    const done = /^(?:1|true|on)$/u.test(attributeOf(thread, "done") ?? "");
    return { ...comment, state: `${done ? "resolved" : ""}${parent ? `→${parent.text}` : ""}` };
  });
}
