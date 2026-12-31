import { readWord } from "@scientfactory/scient-office";
import { strToU8, zipSync } from "fflate";
import * as Base64 from "effect/encoding/Base64";
import { expect, it } from "vite-plus/test";
import { renderWordPages } from "./wordPages";

function documentWithTable(revision = "") {
  const ns = "http://schemas.openxmlformats.org";
  const rel = ns + "/officeDocument/2006/relationships";
  const paragraph = (s: string) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`;
  const line = paragraph("A line of text");
  const cell = `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph("שורה 12.5%")}</w:tc>`;
  const table = `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell}${cell}</w:tr></w:tbl>`;
  return zipSync({
    "[Content_Types].xml": strToU8(
      `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(
      `<w:document xmlns:w="${ns}/wordprocessingml/2006/main"><w:body>${revision}${line.repeat(95)}<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:rPr><w:color w:val="F00000"/></w:rPr><w:t>Final page</w:t></w:r></w:p>${table}<w:p/></w:body></w:document>`,
    ),
  });
}
const doc = documentWithTable();
const input = { bytes: Base64.encode(doc), mode: "proposed" as const, layoutOnly: false };

it("locates the live table cell, paints only its page with text and keeps layout-only requests image free", async () => {
  const around = readWord(doc).find((p) => p.cell?.column === 2)!.id;
  const meta = await renderWordPages({ ...input, around, layoutOnly: true });
  expect(meta.pageCount).toBeGreaterThan(1);
  expect(meta.pages.map((p) => p.page)).toEqual([meta.pageCount]);
  expect(meta.images).toEqual([]);
  const result = await renderWordPages({ ...input, around });
  expect(result.pages.map((p) => p.page)).toEqual([meta.pageCount]);
  expect(result.images).toHaveLength(1);
  const data = await pixels(result);
  let red = 0,
    black = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i]! > 180 && data[i + 1]! < 100) red++;
    if (data[i]! < 100 && data[i + 1]! < 100 && data[i + 3] === 255) black++;
  }
  expect(red).toBeGreaterThan(25);
  expect(black).toBeGreaterThan(25);
});

it("rejects stale anchors, nonexistent pages and aborted work without silently substituting page one", async () => {
  await expect(renderWordPages({ ...input, around: "absent" })).rejects.toThrow(/paragraph/);
  await expect(renderWordPages({ ...input, pages: [999] })).rejects.toThrow(/Choose a page/);
  await expect(renderWordPages(input, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
});

async function pixels(result: Awaited<ReturnType<typeof renderWordPages>>) {
  const image = new Image();
  image.src = "data:image/png;base64," + result.images[0]!.data;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  expect(result.pages[0]).toMatchObject({ width: image.width, height: image.height });
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  return data;
}

it("paints tracked text and bars only in the marked view", async () => {
  const revision =
    '<w:p><w:del w:id="1" w:author="Ada"><w:r><w:delText>Previous sentence</w:delText></w:r></w:del><w:ins w:id="2" w:author="Ben"><w:r><w:t>New sentence</w:t></w:r></w:ins></w:p>';
  const bytes = Base64.encode(documentWithTable(revision));
  for (const mode of ["all-markup", "original", "proposed"] as const) {
    const view = await renderWordPages({ ...input, bytes, mode });
    const data = await pixels(view);
    let red = 0,
      blue = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! - data[i + 2]! > 60) red++;
      if (data[i + 2]! - data[i]! > 60) blue++;
    }
    if (mode === "all-markup") {
      expect(red).toBeGreaterThan(10);
      expect(blue).toBeGreaterThan(10);
    } else expect(red + blue).toBe(0);
  }
});
