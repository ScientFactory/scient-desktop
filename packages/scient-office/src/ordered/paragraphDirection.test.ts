import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { expect, it } from "vite-plus/test";

import { runXml, smallFile } from "../testPeers.ts";
import { openWord } from "../word/open.ts";
import { ParagraphDirection, styleDirection } from "./paragraphDirection.ts";
import { elements } from "./testRoom.ts";

function typing(body: string, text = "שלום", style = "") {
  const zip = unzipSync(smallFile([`<w:p>${body}</w:p>`]));
  const file = "word/styles.xml";
  zip[file] = strToU8(strFromU8(zip[file]!).replace("</w:styles>", style + "</w:styles>"));
  const pkg = openWord(zipSync(zip));
  const paragraphId = elements(pkg, "p")[0]!.id;
  const ops = [{ op: "insertText", paragraphId, text, offset: 0 }] as const;
  const direction = new ParagraphDirection();
  return { pkg, ops, edits: direction.prepare(ops, { kind: "body" }, pkg) };
}

it.each(["שלום", "۴٫۵ مرحبا", "12.5% (שָׁלוֹם) English", "✓ +42! שלום world"])(
  "makes %s right-to-left when starting a paragraph",
  (text) => {
    const { ops, edits } = typing("", text);
    expect(edits).toEqual([
      {
        op: "setParagraphProperties",
        paragraphId: ops[0].paragraphId,
        properties: [{ localName: "bidi" }],
      },
      ...ops,
    ]);
  },
);

it.each(["", "123.45", "١۲٣ +?", "English שלום", "\u200eשלום", "🤷"])("leaves %s alone", (text) => {
  const { ops, edits } = typing("", text);
  expect(edits).toBe(ops);
});

it.each([
  runXml("42"),
  runXml("Body"),
  "<w:r><w:br/></w:r>",
  "<w:pPr><w:bidi w:val='0'/></w:pPr>",
  "<w:pPr><w:jc w:val='center'/></w:pPr>",
  "<w:pPr><w:pStyle w:val='unknown'/></w:pPr>",
  "<w:pPr><w:numPr/></w:pPr>",
  "<w:bookmarkStart w:id='1' w:name='sample'/>",
])("leaves existing content and layout untouched in %s", (body) => {
  const { ops, edits } = typing(body);
  expect(edits).toBe(ops);
});

it.each(["<w:bidi w:val='0'/>", "<w:jc w:val='left'/>", "<w:bidi/>"])(
  "inherits %s through paragraph styles",
  (style) => {
    const { ops, edits, pkg } = typing(
      "<w:pPr><w:pStyle w:val='Child'/></w:pPr>",
      "שלום",
      `<w:style w:type="paragraph" w:styleId="Base"><w:pPr>${style}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`,
    );
    expect(edits).toBe(ops);
    expect(styleDirection(pkg, "Child")).toBe(
      style.includes("bidi") ? (style.includes("0") ? "ltr" : "rtl") : undefined,
    );
  },
);
