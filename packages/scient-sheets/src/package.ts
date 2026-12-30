import { strFromU8, unzipSync } from "fflate";

import { child, children, rootElement } from "./xml.ts";

export interface Link {
  readonly id: string;
  readonly target: string;
  readonly type: string;
}

/** A workbook file's parts by name, and where its sheets are. */
export interface WorkbookPackage {
  readonly parts: ReadonlyMap<string, Uint8Array>;
  /** `id` stays with a sheet when its tab moves or gets another name, unless a program numbers them again. */
  readonly sheets: readonly { readonly name: string; readonly part: string; readonly id: string }[];
  readonly workbookPart: string;
  readonly date1904: boolean;
  readonly text: (part: string) => string;
  /** The parts this one links to, by the end of the link's type: "/table". */
  readonly linked: (part: string, type: string) => readonly string[];
  /** Every link of this part to another one. */
  readonly links: (part: string) => readonly Link[];
}

export function openPackage(bytes: Uint8Array): WorkbookPackage {
  const parts = new Map(Object.entries(unzipSync(bytes)).filter(([name]) => !name.endsWith("/")));
  const text = (part: string) => {
    const data = parts.get(part);
    if (!data) throw new Error(`The workbook has no ${part}`);
    return strFromU8(data).replace(/^\ufeff/, "");
  };
  const workbookPart =
    [...relationships(text("_rels/.rels"), "").values()].find((one) =>
      one.type.endsWith("/officeDocument"),
    )?.target ?? "xl/workbook.xml";
  const source = text(workbookPart);
  const root = rootElement(source);
  const linksOf = (part: string) => {
    const slash = part.lastIndexOf("/");
    const folder = part.slice(0, slash + 1);
    const name = `${folder}_rels/${part.slice(slash + 1)}.rels`;
    return parts.has(name) ? relationships(text(name), folder) : new Map<string, Link>();
  };
  const links = linksOf(workbookPart);
  const list = child(source, root, "sheets");
  const sheets = list
    ? [...children(source, list.contentStart, list.contentEnd)].flatMap(({ attributes }) => {
        const id = [...attributes].find(([name]) => name.endsWith(":id"))?.[1];
        const link = id === undefined ? undefined : links.get(id);
        const sheet = { name: attributes.get("name") ?? "", id: attributes.get("sheetId") ?? "" };
        return link ? [{ ...sheet, part: link.target }] : [];
      })
    : [];
  const date1904 = child(source, root, "workbookPr")?.attributes.get("date1904");
  return {
    parts,
    sheets,
    workbookPart,
    date1904: date1904 === "1" || date1904 === "true",
    text,
    links: (part) => [...linksOf(part).values()],
    linked: (part, type) =>
      [...linksOf(part).values()].flatMap((link) =>
        link.type.endsWith(type) && parts.has(link.target) ? [link.target] : [],
      ),
  };
}

function relationships(source: string, folder: string): Map<string, Link> {
  const root = rootElement(source);
  const links = new Map<string, Link>();
  for (const { attributes } of children(source, root.contentStart, root.contentEnd)) {
    const target = attributes.get("Target") ?? "";
    if (attributes.get("TargetMode") === "External") continue;
    const id = attributes.get("Id") ?? "";
    links.set(id, {
      id,
      target: target.startsWith("/") ? target.slice(1) : resolve(`${folder}${target}`),
      type: attributes.get("Type") ?? "",
    });
  }
  return links;
}

function resolve(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/"))
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  return parts.join("/");
}
