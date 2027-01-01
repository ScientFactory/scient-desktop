// oxlint-disable effecttsgo/node-builtin-import -- test support: reads one fixture.
import * as NodeFS from "node:fs";

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export const FIXTURE = new URL(
  "../../../apps/server/src/scient/documents/docxJob/fixtures/bilingual-manuscript.docx",
  import.meta.url,
);
export const REVISION = { author: "Reviewer", date: "2026-12-24T12:00:00Z" };
const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
export const runXml = (text: string) =>
  `<w:r><w:t xml:space="preserve">${escaped(text)}</w:t></w:r>`;
/** Text for a plain paragraph, or its XML. */
export const paragraphXml = (text: string) =>
  text.startsWith("<") ? text : `<w:p>${runXml(text)}</w:p>`;
const markXml = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
/** A citation as Zotero writes it. */
export const citationXml = (shown: string) =>
  `${markXml("begin")}<w:r><w:instrText xml:space="preserve"> ADDIN ZOTERO_ITEM CSL_CITATION {} </w:instrText></w:r>${markXml("separate")}${runXml(shown)}${markXml("end")}`;

/** A Word file with this body. */
export function wordFile(body: ReadonlyArray<string>, change = (xml: string) => xml): Uint8Array {
  const parts = unzipSync(new Uint8Array(NodeFS.readFileSync(FIXTURE)));
  const xml = strFromU8(parts["word/document.xml"]!);
  parts["word/document.xml"] = strToU8(
    change(
      xml.replace(
        /<w:body>[^]*?<\/w:body>/u,
        `<w:body>${body.map(paragraphXml).join("")}</w:body>`,
      ),
    ),
  );
  return zipSync(parts);
}
/** The least that makes a Word file. */
export function smallFile(body: ReadonlyArray<string>): Uint8Array {
  const ns = "http://schemas.openxmlformats.org";
  const relationships = (id: string, target: string) =>
    `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/${id}" Target="${target}"/></Relationships>`;
  const type = "application/vnd.openxmlformats-officedocument.wordprocessingml";
  const files = {
    "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/></Types>`,
    "_rels/.rels": relationships("officeDocument", "word/document.xml"),
    "word/_rels/document.xml.rels": relationships("styles", "styles.xml"),
    "word/styles.xml": `<w:styles xmlns:w="${ns}/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
    "word/document.xml": `<w:document xmlns:w="${ns}/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>${body.map(paragraphXml).join("")}</w:body></w:document>`,
  };
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])),
  );
}
export const partOf = (file: Uint8Array, name = "word/document.xml") =>
  strFromU8(unzipSync(file)[name]!);
