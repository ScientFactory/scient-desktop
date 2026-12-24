import { strFromU8, unzipSync } from "fflate";

import { child, children, rootElement } from "./xml.ts";

/** A workbook file's parts by name, and where its sheets are. */
export interface WorkbookPackage {
  readonly parts: ReadonlyMap<string, Uint8Array>;
  readonly sheets: readonly { readonly name: string; readonly part: string }[];
  readonly workbookPart: string;
  readonly date1904: boolean;
  readonly text: (part: string) => string;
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
  const slash = workbookPart.lastIndexOf("/");
  const folder = workbookPart.slice(0, slash + 1);
  const links = relationships(text(`${folder}_rels/${workbookPart.slice(slash + 1)}.rels`), folder);
  const list = child(source, root, "sheets");
  const sheets = list
    ? [...children(source, list.contentStart, list.contentEnd)].flatMap(({ attributes }) => {
        const id = [...attributes].find(([name]) => name.endsWith(":id"))?.[1];
        const link = id === undefined ? undefined : links.get(id);
        return link ? [{ name: attributes.get("name") ?? "", part: link.target }] : [];
      })
    : [];
  const date1904 = child(source, root, "workbookPr")?.attributes.get("date1904");
  return {
    parts,
    sheets,
    workbookPart,
    date1904: date1904 === "1" || date1904 === "true",
    text,
  };
}

function relationships(
  source: string,
  folder: string,
): Map<string, { readonly target: string; readonly type: string }> {
  const root = rootElement(source);
  const links = new Map<string, { target: string; type: string }>();
  for (const { attributes } of children(source, root.contentStart, root.contentEnd)) {
    const target = attributes.get("Target") ?? "";
    if (attributes.get("TargetMode") === "External") continue;
    links.set(attributes.get("Id") ?? "", {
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
