import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { runXml, smallFile } from "../testPeers.ts";
import { differences } from "../word/compare.ts";
import { WORD } from "../word/tree.ts";
import { DECISIONS, TestPage } from "./testPage.ts";
import { elements, lettersIn, reopened, TestServer, TestWindow } from "./testRoom.ts";

const rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const change = (id: number) =>
  `<w:del w:id="${id}" w:author="Ada"><w:r><w:delText>old</w:delText></w:r></w:del><w:ins w:id="${id + 1}" w:author="Ada">${runXml("new")}</w:ins>`;

function file(body = true) {
  const files = unzipSync(
    smallFile([
      `<w:p>${runXml("Body ")}${body ? change(1) : ""}<w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>`,
      `<w:sectPr xmlns:r="${rels}"><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr>`,
    ]),
  );
  const append = (file: string, tag: string, xml: string) => {
    const close = `</${tag}>`;
    files[file] = strToU8(strFromU8(files[file]!).replace(close, xml + close));
  };
  const add = (part: string, root: string, inner: string) => {
    files[`word/${part}.xml`] = strToU8(`<w:${root} xmlns:w="${WORD}">${inner}</w:${root}>`);
    append(
      "[Content_Types].xml",
      "Types",
      `<Override PartName="/word/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${part}+xml"/>`,
    );
    append(
      "word/_rels/document.xml.rels",
      "Relationships",
      `<Relationship Id="${part}" Type="${rels}/${part}" Target="${part}.xml"/>`,
    );
  };
  // The header reuses the body's revision numbers.
  add("header", "hdr", `<w:p>${runXml("Head ")}${change(1)}</w:p>`);
  add("footer", "ftr", `<w:p>${runXml("Foot ")}${change(5)}</w:p>`);
  add(
    "footnotes",
    "footnotes",
    `<w:footnote w:id="1"><w:p>${runXml("Note ")}${change(7)}</w:p></w:footnote>`,
  );
  add(
    "endnotes",
    "endnotes",
    `<w:endnote w:id="1"><w:p>${runXml("End ")}${change(9)}</w:p></w:endnote>`,
  );
  return zipSync(files);
}

const words = (pkg: TestServer["pkg"]) =>
  ["body", "hdr", "ftr", "footnote", "endnote"].map((name) => lettersIn(elements(pkg, name)[0]!));

afterEach(() => {
  vi.useRealTimers();
});

it.each(["accept", "reject"] as const)("takes %s all across the document in one step", (way) => {
  const server = new TestServer(file());
  const a = new TestWindow(server, "ada");
  const b = new TestWindow(server, "ben");
  const start = server.pkg;
  const check = () => {
    a.sync();
    b.pull();
    expect([...a.told, ...b.told, ...a.why, ...b.why]).toEqual([]);
    const saved = reopened(server.pkg);
    for (const pkg of [a.pkg, b.pkg, saved]) expect(differences(server.pkg, pkg)).toEqual([]);
    return saved;
  };
  expect(a.op({ op: way === "accept" ? "acceptAllRevisions" : "rejectAllRevisions" })).toBe(true);
  const saved = check();
  expect(server.taken).toHaveLength(1);
  expect([...elements(saved, "ins"), ...elements(saved, "del")]).toHaveLength(0);
  expect(words(saved)).toEqual(
    ["Body", "Head", "Foot", "Note", "End"].map(
      (name) => `${name} ${way === "accept" ? "new" : "old"}`,
    ),
  );
  expect(a.step("undo")).toBe(true);
  expect(differences(start, check())).toEqual([]);
  expect(a.step("redo")).toBe(true);
  expect(differences(saved, check())).toEqual([]);
});

it("can decide all when the only suggestions are outside the body", () => {
  vi.useFakeTimers();
  const server = new TestServer(file(false));
  const page = new TestPage(server, "ben");
  expect(page.editor.getReviewItems!()).toHaveLength(8);
  page.editor.exec({ type: "acceptAllRevisions" });
  page.go();
  expect(page.told).toEqual([]);
  expect(words(reopened(server.pkg))).toEqual([
    "Body ",
    "Head new",
    "Foot new",
    "Note new",
    "End new",
  ]);
});

it.each(["by its number", "with keys"] as const)(
  "keeps the header pending when rejecting the body %s",
  (how) => {
    vi.useFakeTimers();
    const server = new TestServer(file());
    const page = new TestPage(server, "ben");
    const keys = page.editor.getReviewItems!()
      .slice(0, 2)
      .map(({ key }) => key);
    DECISIONS[how]!(page, "reject", keys);
    page.go();
    expect(page.told).toEqual([]);
    expect(words(reopened(server.pkg))).toEqual([
      "Body old",
      "Head oldnew",
      "Foot oldnew",
      "Note oldnew",
      "End oldnew",
    ]);
  },
);
