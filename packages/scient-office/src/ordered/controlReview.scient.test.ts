import { expect, it, vi } from "vite-plus/test";

import { runXml, smallFile } from "../testPeers.ts";
import { differences } from "../word/compare.ts";
import { TestPage } from "./testPage.ts";
import { elements, lettersIn, pair, reopened, valueOf, TestServer } from "./testRoom.ts";

const control = (id: number, content: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="result-${id}"/><w:id w:val="${id}"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const del = (id: number, text: string) =>
  `<w:del w:id="${id}" w:author="Ada"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
const start = (id: number) => `<w:customXmlDelRangeStart w:id="${id}" w:author="Ada"/>`;
const end = (id: number) => `<w:customXmlDelRangeEnd w:id="${id}"/>`;
// A deletion crossing a tagged result as saved by Word for Mac.
const line = `<w:p>${runXml("A ")}${del(12, "mean ")}${start(13)}${control(
  8,
  end(13) +
    del(18, "0.").replace("<w:del ", '<w:del w:date="2026-12-23T23:10:00Z" ') +
    del(14, "087") +
    start(15),
)}${end(15)}${del(16, " here")}${runXml(" and ")}${control(9, runXml("0.127") + del(17, "0"))}</w:p>`;

it.each(["acceptAllRevisions", "rejectAllRevisions"] as const)(
  "decides the control deletion and its text in one step with %s",
  (op) => {
    const { a, go, server, apart } = pair([line]);
    const original = server.pkg;
    expect(a.op({ op })).toBe(true);
    go();
    const accepted = op === "acceptAllRevisions";
    const saved = reopened(server.pkg);
    expect([apart(), a.told, a.why]).toEqual([[], [], []]);
    for (const name of ["customXmlDelRangeStart", "customXmlDelRangeEnd", "showingPlcHdr", "del"])
      expect(elements(saved, name)).toHaveLength(0);
    expect(elements(saved, "tag").map((t) => valueOf(t, "val"))).toEqual(
      accepted ? ["result-9"] : ["result-8", "result-9"],
    );
    expect(lettersIn(elements(saved, "p")[0]!)).toBe(
      accepted ? "A  and 0.127" : "A mean 0.087 here and 0.1270",
    );
    expect(a.step("undo")).toBe(true);
    go();
    expect(differences(original, reopened(server.pkg))).toEqual([]);
    expect(a.step("redo")).toBe(true);
    go();
    expect(differences(saved, reopened(server.pkg))).toEqual([]);
  },
);

it("keeps ambiguous or partially deleted controls pending without deciding adjacent text", () => {
  for (const unsupported of [
    line.replace(start(15), start(15).replace("Ada", "Ben")),
    line.replace(del(14, "087"), del(14, "087").replace("Ada", "Ben")),
    line.replace(end(13), end(19)),
    line.replace(end(15), '<w:r><w:commentReference w:id="1"/><w:t>live</w:t></w:r>' + end(15)),
    line.replace("087</w:delText>", "087</w:delText><w:tab/>"),
    line.replace(
      del(14, "087"),
      '<w:bookmarkStart w:id="20" w:name="result"/>' +
        del(14, "087") +
        '<w:bookmarkEnd w:id="20"/>',
    ),
    line.replace(del(14, "087"), `<w:hyperlink>${del(14, "087")}</w:hyperlink>`),
    line.replace(start(15), runXml("still here") + start(15)),
  ]) {
    const { a, go, server, apart } = pair([unsupported]);
    const original = server.pkg;
    a.op({ op: "acceptAllRevisions" });
    go();
    expect(a.told[0]?.why).toMatch(/control “result-8”/u);
    expect([apart(), server.taken]).toEqual([[], []]);
    expect(differences(original, reopened(server.pkg))).toEqual([]);
  }
});

const paragraphMark = (kind: "ins" | "del") =>
  `<w:pPr><w:rPr><w:${kind} w:id="30" w:author="Ada"/></w:rPr></w:pPr>`;
const removed = start(13) + control(8, end(13) + del(14, "0.087") + start(15)) + end(15);
const deletedParagraph = `<w:p>${paragraphMark("del")}${removed}</w:p>`;
const row = (p: string, props = "") => `<w:tr>${props}<w:tc><w:tcPr/>${p}</w:tc></w:tr>`;
const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${row(`<w:p>${runXml("keep")}</w:p>`)}${row(deletedParagraph, '<w:trPr><w:del w:id="31" w:author="Ada"/></w:trPr>')}</w:tbl>`;

it.each([
  ["deleted paragraph", ["first", deletedParagraph, "last"], ["first", "last"]],
  [
    "deleted paragraph end",
    [`<w:p>${paragraphMark("del")}${runXml("first ")}${removed}</w:p>`, "last"],
    ["first last"],
  ],
  ["deleted row", [table, "last"], ["keep", "last"]],
  [
    "inserted paragraph break",
    [
      `<w:p>${paragraphMark("ins")}${runXml("first ")}</w:p>`,
      `<w:p>${removed}${runXml(" last")}</w:p>`,
    ],
    ["first 0.087 last"],
  ],
] as const)(
  "resolves the control after a structural change (%s) and undoes both",
  (name, lines, want) => {
    vi.useFakeTimers();
    try {
      const server = new TestServer(smallFile(lines));
      const page = new TestPage(server, "Reviewer");
      const original = server.pkg;
      const reject = name === "inserted paragraph break";
      page.editor.exec({ type: reject ? "rejectAllRevisions" : "acceptAllRevisions" });
      page.go();
      expect(page.told).toEqual([]);
      const saved = reopened(server.pkg);
      expect(elements(saved, "p").map(lettersIn)).toEqual(want);
      for (const k of ["customXmlDelRangeStart", "customXmlDelRangeEnd", "del", "ins"])
        expect(elements(saved, k)).toHaveLength(0);
      expect(elements(saved, "tag").map((t) => valueOf(t, "val"))).toEqual(
        reject ? ["result-8"] : [],
      );
      page.session.undo();
      page.go();
      expect(differences(original, reopened(server.pkg))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["acceptAllRevisions", "rejectAllRevisions"] as const)(
  "keeps a reply anchored beside a deleted control through %s and undo",
  (op) => {
    const { a, go, server, apart } = pair([
      `<w:p>${removed.replace("0.087", "8")}${runXml(" results")}</w:p>`,
    ]);
    expect(a.comment(0, "Are we sure?")).toBe(true);
    go();
    const original = server.pkg;
    expect(a.op({ op })).toBe(true);
    go();
    expect([a.told, a.why, apart()]).toEqual([[], [], []]);
    const saved = reopened(server.pkg);
    const accepted = op === "acceptAllRevisions";
    expect(lettersIn(elements(saved, "p")[0]!)).toBe(accepted ? " results" : "8 results");
    expect(elements(saved, "tag")).toHaveLength(accepted ? 0 : 1);
    expect(elements(saved, "comment").map(lettersIn)).toEqual(["Are we sure?"]);
    for (const name of ["commentRangeStart", "commentRangeEnd", "commentReference"])
      expect(elements(saved, name)).toHaveLength(1);
    for (const name of ["customXmlDelRangeStart", "customXmlDelRangeEnd", "del"])
      expect(elements(saved, name)).toHaveLength(0);
    expect(a.step("undo")).toBe(true);
    go();
    expect(differences(original, reopened(server.pkg))).toEqual([]);
  },
);
