// oxlint-disable effecttsgo/node-builtin-import -- a plain test that loads the presentation renderer binary.
// A PowerPoint show saved with macros (.ppsm) is the .pptx package with another main content type
// and a VBA project part. The preview opens it through the .pptx path, which must render its slides.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { exportPptxStructured, initWasm, openPresentation } from "@betteroffice/pptx";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import JSZip from "jszip";
import { expect, it } from "vite-plus/test";

import { prepareOffice } from "./officeArchive";

const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relationships = (...entries: ReadonlyArray<readonly [string, string, string]>) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`)
    .join("")}</Relationships>`;
const shapeTree = (body = "") =>
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${body}</p:spTree></p:cSld>`;
const textBox = (text: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="1000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="he-IL"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

async function macroShow(slideText: string) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.ms-powerpoint.slideshow.macroEnabled.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    relationships(["rId1", `${RELS}/officeDocument`, "ppt/presentation.xml"]),
  );
  zip.file(
    "ppt/presentation.xml",
    `<p:presentation ${P} ${A} ${R}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    relationships(
      ["rId1", `${RELS}/slideMaster`, "slideMasters/slideMaster1.xml"],
      ["rId2", `${RELS}/slide`, "slides/slide1.xml"],
      ["rId3", `${RELS}/theme`, "theme/theme1.xml"],
      [
        "rId4",
        "http://schemas.microsoft.com/office/2006/relationships/vbaProject",
        "vbaProject.bin",
      ],
    ),
  );
  zip.file("ppt/vbaProject.bin", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  zip.file(
    "ppt/slideMasters/slideMaster1.xml",
    `<p:sldMaster ${P} ${A} ${R}>${shapeTree()}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
  );
  zip.file(
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    relationships(
      ["rId1", `${RELS}/slideLayout`, "../slideLayouts/slideLayout1.xml"],
      ["rId2", `${RELS}/theme`, "../theme/theme1.xml"],
    ),
  );
  zip.file(
    "ppt/slideLayouts/slideLayout1.xml",
    `<p:sldLayout ${P} ${A} ${R}>${shapeTree()}</p:sldLayout>`,
  );
  zip.file(
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    relationships(["rId1", `${RELS}/slideMaster`, "../slideMasters/slideMaster1.xml"]),
  );
  zip.file(
    "ppt/slides/slide1.xml",
    `<p:sld ${P} ${A} ${R}>${shapeTree(textBox(slideText))}</p:sld>`,
  );
  zip.file(
    "ppt/slides/_rels/slide1.xml.rels",
    relationships(["rId1", `${RELS}/slideLayout`, "../slideLayouts/slideLayout1.xml"]),
  );
  const color = (name: string, rgb: string) => `<a:${name}><a:srgbClr val="${rgb}"/></a:${name}>`;
  zip.file(
    "ppt/theme/theme1.xml",
    `<a:theme ${A} name="Theme"><a:themeElements><a:clrScheme name="Colors">${color("dk1", "000000")}${color("lt1", "FFFFFF")}${color("dk2", "1F497D")}${color("lt2", "EEECE1")}${color("accent1", "4F81BD")}${color("accent2", "C0504D")}${color("accent3", "9BBB59")}${color("accent4", "8064A2")}${color("accent5", "4BACC6")}${color("accent6", "F79646")}${color("hlink", "0000FF")}${color("folHlink", "800080")}</a:clrScheme><a:fontScheme name="Fonts"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Formats"><a:fillStyleLst><a:noFill/><a:noFill/><a:noFill/></a:fillStyleLst><a:lnStyleLst><a:ln/><a:ln/><a:ln/></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:noFill/><a:noFill/><a:noFill/></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

it("opens a macro-enabled show through the presentation preview", async () => {
  const pptx = NodePath.dirname(
    NodeModule.createRequire(import.meta.url).resolve("@betteroffice/pptx"),
  );
  await initWasm(NodeFS.readFileSync(NodePath.join(pptx, "generated", "pptx_wasm_bg.wasm")));

  const kind = filePreviewKind({
    name: "פרק 4א חדש.ppsm",
    mimeType: "application/vnd.ms-powerpoint.slideshow.macroEnabled.12",
  });
  expect(kind).toBe("pptx");
  const prepared = await prepareOffice(await macroShow("שקופית אחת"), kind as "pptx");
  const bytes = new Uint8Array(prepared.bytes);

  expect(openPresentation(bytes).snapshot().slides).toHaveLength(1);
  expect(JSON.stringify(await exportPptxStructured(bytes))).toContain("שקופית אחת");
});
