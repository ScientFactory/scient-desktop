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
  it.each([1, 42])("changes only the repacked preview (%i paragraphs)", async (count) => {
    // 41 complete paragraphs almost fill the 4 MiB input. Adding a namespace
    // to every jc would exceed that limit and used to discard all corrections.
    const line = p("<w:bidi/>" + jc("left")).replace(
      "בדיקה 65 MRI",
      count === 1 ? "בדיקה" : "a".repeat(102_185),
    );
    const xml = doc(line.repeat(count) + "<w:sectPr/>");
    const zip = new JSZip();
    zip.file("word/document.xml", xml);
    zip.file(
      "[Content_Types].xml",
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    const original = bytes.slice(0);
    const result = await prepareOffice(bytes, "docx");
    expect(result.truncated).toBe(count === 42);
    const opened = await JSZip.loadAsync(result.bytes);
    const aligned = alignments((await opened.file("word/document.xml")?.async("string")) ?? "");
    expect(aligned.length).toBe(count === 1 ? 1 : 41);
    expect(new Set(aligned)).toEqual(new Set(["right"]));
    expect(bytes).toEqual(original);
  });
});

it("resolves content controls and cell paragraphs without changing table or revision properties", () => {
  const direct = p("<w:bidi/>" + jc("left"));
  const nested = doc(`<w:sdt><w:sdtContent>${direct}</w:sdtContent></w:sdt>
 <w:tbl><w:tblPr>${jc("left")}</w:tblPr><w:tr><w:tc>${direct}${p('<w:pStyle w:val="child"/>')}</w:tc></w:tr></w:tbl>
 ${p("<w:pPrChange><w:pPr><w:bidi/>" + jc("left") + "</w:pPr></w:pPrChange>")}`);
  expect(alignments(wordPreviewAlignment(nested, styles))).toEqual([
    "right",
    "left",
    "right",
    "right",
    "left",
  ]);
});
it("changes only the alignment value, preserving prefixes, quotes and unrelated attributes", () => {
  const xml = doc(
    p('<w:bidi/><w:jc w:val="left"></w:jc>') +
      p(
        `<w:bidi/><x:jc xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main" flag="left" x:val="left"/>`,
      ),
  );
  expect(wordPreviewAlignment(xml, "")).toBe(xml.replaceAll('val="left"', 'val="right"'));
});
