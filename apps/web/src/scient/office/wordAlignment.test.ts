import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";
import { prepareOffice } from "~/components/files/officeArchive";
import { wordPreviewAlignment } from "./wordAlignment";

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const doc = (body: string) => `<w:document ${ns}><w:body>${body}</w:body></w:document>`;
const p = (props: string) => `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>בדיקה 65 MRI</w:t></w:r></w:p>`;
const jc = (val: string) => `<w:jc w:val="${val}"/>`;
const alignments = (xml: string) =>
  Array.from(xml.matchAll(/<w:jc [^>]*w:val="(\w+)"/g), (m) => m[1]);
const styles = `<w:styles ${ns}>
<w:style w:type="paragraph" w:styleId="base"><w:pPr><w:bidi/>${jc("left")}</w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="child"><w:basedOn w:val="base"/></w:style></w:styles>`;

describe("Word preview paragraph alignment", () => {
  it("resolves both Word spellings, regardless of property order, without touching runs", () => {
    const xml = doc(
      ["left", "right", "start", "end", "center", "both"]
        .map((v) => p(jc(v) + "<w:bidi/>"))
        .join(""),
    );
    const result = wordPreviewAlignment(xml, styles);
    expect(alignments(result)).toEqual(["right", "left", "right", "left", "center", "both"]);
    expect(result.replaceAll(/<w:jc [^>]*\/>/g, "")).toBe(xml.replaceAll(/<w:jc [^>]*\/>/g, ""));
  });
  it("leaves implicit alignment, tables, unrelated styles and explicit opt-outs alone", () => {
    const xml = doc(
      p("<w:bidi/>") +
        p(jc("left")) +
        p('<w:pStyle w:val="child"/><w:bidi w:val="0"/>' + jc("left")) +
        `<w:tbl><w:tblPr>${jc("left")}</w:tblPr></w:tbl>`,
    );
    expect(wordPreviewAlignment(xml, styles)).toBe(xml);
  });
  it("honors basedOn and direct overrides including a left-to-right end", () => {
    const child = '<w:pStyle w:val="child"/>';
    expect(
      alignments(
        wordPreviewAlignment(
          doc(p(child) + p(child + jc("right")) + p('<w:bidi w:val="off"/>' + jc("end"))),
          styles,
        ),
      ),
    ).toEqual(["right", "left", "right"]);
  });
  it("changes only the repacked preview of a real archive", async () => {
    const xml = doc(p("<w:bidi/>" + jc("left")) + "<w:sectPr/>");
    const zip = new JSZip();
    zip.file("word/document.xml", xml);
    zip.file(
      "[Content_Types].xml",
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    const original = bytes.slice(0);
    const result = await prepareOffice(bytes, "docx");
    const opened = await JSZip.loadAsync(result.bytes);
    expect(alignments((await opened.file("word/document.xml")?.async("string")) ?? "")).toEqual([
      "right",
    ]);
    expect(bytes).toEqual(original);
  });
});
