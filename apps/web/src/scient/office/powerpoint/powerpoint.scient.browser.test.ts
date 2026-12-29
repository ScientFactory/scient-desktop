import { expect, it } from "vite-plus/test";
import {
  A,
  P,
  R,
  main,
  editText,
  pack,
  openParts,
  read,
  shape,
  shapeText,
  type Parts,
} from "./package";
import { addObject, moveObject, editSlides, slideOrder } from "./slides";
import { officeRevision } from "../saveOfficeFile";
import { drafts, reconcileDrafts } from "./recovery";

const first = "ppt/slides/slide1.xml",
  note = "ppt/notesSlides/notesSlide1.xml";
const ns = `xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"`;
const bytes = (text: string) => new TextEncoder().encode(text);
const rel = (type: string, to: string, n = 1) =>
  `<Relationship Id="rId${n}" Target="${to}" Type="${R}/${type}"/>`;
const links = (xml: string) =>
  bytes(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${xml}</Relationships>`,
  );
const parts = (
  body = '<a:p><a:r><a:rPr b="1"/><a:t>Before </a:t></a:r><a:r><a:rPr i="1"/><a:t>אבג</a:t></a:r></a:p><a:p/>',
): Parts =>
  new Map([
    [
      "[Content_Types].xml",
      bytes('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    ],
    [
      main,
      bytes(
        `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      ),
    ],
    ["ppt/_rels/presentation.xml.rels", links(rel("slide", "slides/slide1.xml"))],
    [
      first,
      bytes(
        `<p:sld ${ns}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Test"/></p:nvSpPr><p:spPr/><p:txBody>${body}</p:txBody></p:sp></p:spTree></p:cSld><p:timing/></p:sld>`,
      ),
    ],
    [
      "ppt/slides/_rels/slide1.xml.rels",
      links(
        rel("slideLayout", "../slideLayouts/layout.xml") +
          rel("notesSlide", "../notesSlides/notesSlide1.xml", 2) +
          rel("image", "../media/image1.png", 3),
      ),
    ],
    [note, bytes(`<p:notes ${ns}>Keep these notes</p:notes>`)],
    ["ppt/notesSlides/_rels/notesSlide1.xml.rels", links(rel("slide", "../slides/slide1.xml"))],
    ["ppt/slideLayouts/layout.xml", bytes("<layout/>")],
    ["ppt/charts/chart1.xml", bytes("<chart/>")],
    ["ppt/media/image1.png", new Uint8Array([1, 3, 7])],
  ]);
it("keeps rich runs, the final newline and every untouched ZIP part across a mixed RTL edit", async () => {
  const base = parts();
  const changed = editText(base, first, 2, "After & < > אבג\n", true);
  const saved = await openParts(await pack(changed, true));
  for (const [name, data] of base) if (name !== first) expect(saved.get(name)).toEqual(data);
  const s = read(saved, first),
    el = shape(s, 2);
  expect(shapeText(el)).toBe("After & < > אבג\n");
  expect(shapeText(shape(read(base, first), 2))).toBe("Before אבג\n");
  expect(el.getElementsByTagNameNS(A, "t")[1]?.textContent).toBe("אבג");
  expect(el.getElementsByTagNameNS(A, "rPr")[1]?.getAttribute("i")).toBe("1");
  expect(el.getElementsByTagNameNS(A, "pPr")[0]?.getAttribute("rtl")).toBe("1");
  expect(s.getElementsByTagNameNS(P, "timing").length).toBe(1);
});
it("inherits empty paragraph styling without overriding centered or inherited alignment", () => {
  const source = parts(
    '<a:p><a:pPr algn="ctr"/><a:endParaRPr b="1" sz="4000"><a:latin typeface="Arial"/></a:endParaRPr></a:p><a:p/><a:p><a:pPr algn="l"/></a:p>',
  );
  const doc = read(editText(source, first, 2, "כותרת\n2\n3", true), first);
  const run = doc.getElementsByTagNameNS(A, "rPr")[0]!;
  expect(run.getAttribute("b")).toBe("1");
  expect(run.getAttribute("sz")).toBe("4000");
  expect(run.firstElementChild?.getAttribute("typeface")).toBe("Arial");
  expect(Array.from(doc.getElementsByTagNameNS(A, "pPr"), (p) => p.getAttribute("algn"))).toEqual([
    "ctr",
    null,
    "r",
  ]);
});
it("keeps the second run style when replacing a whole word at a run boundary", () => {
  const changed = editText(parts(), first, 2, "Before שלום\n");
  const runs = shape(read(changed, first), 2).getElementsByTagNameNS(A, "t");
  expect(Array.from(runs, (run) => run.textContent)).toEqual(["Before ", "שלום"]);
});
it("refuses to flatten fields or remove paragraph boundaries in styled text", () => {
  const styled = parts(
    '<a:p><a:r><a:t>Title</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>Body</a:t></a:r></a:p>',
  );
  expect(() => editText(styled, first, 2, "Title\nNew\nBody")).toThrow();
  expect(() => editText(parts("<a:p><a:fld/></a:p>"), first, 2, "new")).toThrow();
  expect(() => editText(parts(), first, 2, "flat")).toThrow();
});
it("copies notes independently, preserves slide IDs when moved and never deletes the final slide", async () => {
  const base = parts();
  const dup = editSlides(base, 0, first, "duplicate");
  const second = "ppt/slides/slide2.xml";
  expect(slideOrder(dup.parts)).toEqual([first, second]);
  expect(dup.parts.get("ppt/notesSlides/notesSlide2.xml")).toEqual(base.get(note));
  expect(
    new TextDecoder().decode(dup.parts.get("ppt/notesSlides/_rels/notesSlide2.xml.rels")),
  ).toContain("../slides/slide2.xml");
  const moved = editSlides(dup.parts, 1, second, "earlier");
  expect(slideOrder(moved.parts)).toEqual([second, first]);
  const deleted = editSlides(moved.parts, 0, second, "delete");
  const saved = await openParts(await pack(deleted.parts, true));
  expect(slideOrder(saved)).toEqual([first]);
  expect(saved.has("ppt/notesSlides/notesSlide2.xml")).toBe(false);
  expect(saved.get(note)).toEqual(base.get(note));
  expect(() => editSlides(saved, 0, first, "delete")).toThrow();
});
it("keeps existing slides and media while adding, moving and resizing new objects", async () => {
  const base = parts();
  const empty = editSlides(base, 0, first, "add");
  const part = slideOrder(empty.parts)[1]!;
  const box = { x: 20, y: 30, width: 40, height: 50 };
  const text = addObject(empty.parts, part, box);
  const typed = editText(text.parts, part, text.id, "מחקר 2026\nGroup B");
  const pic = addObject(typed, part, box, { ext: "png", aspect: 1, bytes: bytes("picture") });
  const moved = moveObject(pic.parts, part, pic.id, { ...box, x: 300, height: 900 });
  const saved = await openParts(await pack(moved, true));
  expect(saved.get("ppt/media/image1.png")).toEqual(base.get("ppt/media/image1.png"));
  expect(saved.get("ppt/media/image2.png")).toEqual(bytes("picture"));
  expect(saved.get(first)).toEqual(base.get(first));
  expect(shapeText(shape(read(saved, part), text.id))).toBe("מחקר 2026\nGroup B");
  const image = shape(read(saved, part), pic.id);
  expect(image.getElementsByTagNameNS(A, "off")[0]?.getAttribute("x")).toBe("300");
  expect(image.getElementsByTagNameNS(A, "ext")[0]?.getAttribute("cy")).toBe("900");
});
it("blocks deleting a linked slide and duplicating a chart with private dependencies", () => {
  const base = parts();
  const deck = new Map(editSlides(base, 0, first, "add").parts);
  deck.set(
    "ppt/slides/_rels/slide2.xml.rels",
    links(
      rel("slide", "slide1.xml") +
        rel("chart", "../charts/chart1.xml", 2) +
        rel("slideLayout", "../slideLayouts/layout.xml", 3),
    ),
  );
  expect(() => editSlides(deck, 0, first, "delete")).toThrow();
  expect(() => editSlides(deck, 1, "ppt/slides/slide2.xml", "duplicate")).toThrow();
});
it("allows large media without relaxing the XML or expanded archive bounds", async () => {
  const image = new Uint8Array(10 * 1024 * 1024);
  image[image.length - 1] = 9;
  const large = new Map(parts());
  large.set("ppt/media/image1.png", image);
  const saved = await openParts(await pack(large, true));
  expect(saved.get("ppt/media/image1.png")?.at(-1)).toBe(9);
  for (const path of ["ppt/slides/too-big.xml", "ppt/slides/_rels/foo.rels"])
    await expect(pack(new Map([[path, image]]))).rejects.toThrow("Preview limit");
  await expect(
    pack(new Map(Array.from({ length: 6 }, (_, i) => ["ppt/media/" + i + ".png", image]))),
  ).rejects.toThrow("Preview limit");
});

it("reconciles only the acknowledged save and offers all newer or conflicting drafts", async () => {
  const key = "recovery/restart.pptx";
  const original = parts();
  const pending = await pack(original, true);
  const saved = await officeRevision(new Uint8Array(pending));
  const old = { id: "prior", revision: "old", index: 0, parts: original, pending, updated: 5 };
  await drafts(key, { next: old });
  expect(await reconcileDrafts(key, "unrelated")).toMatchObject([{ id: "prior", revision: "old" }]);
  expect(await reconcileDrafts(key, saved)).toEqual([]);
  // Seeing the attempted bytes again is only an acknowledgement for an
  // ambiguous save. A confirmed conflict still needs an explicit decision.
  await drafts(key, { next: { ...old, conflicted: true } });
  expect(await reconcileDrafts(key, saved)).toMatchObject([{ id: old.id, conflicted: true }]);
  await drafts(key, { previous: old.id });
  const fresh = {
    ...old,
    id: "fresh",
    pendingId: "prior",
    updated: 100,
    parts: editText(original, first, 2, "more text\n"),
  };
  const older = { id: "older", index: 0, revision: saved, updated: 1, parts: original };
  const stale = { ...older, id: "stale", revision: "external", updated: 500 };
  for (const next of [fresh, older, stale]) await drafts(key, { next });
  // A delayed cleanup from the original save cannot retire newer typing.
  await drafts(key, { previous: old.id });
  expect((await drafts(key)).find((d) => d.id === fresh.id)?.pending?.byteLength).toBe(
    pending.byteLength,
  );
  const choices = await reconcileDrafts(key, saved);
  expect(choices.map((d) => d.id)).toEqual(["fresh", "older", "stale"]);
  expect(choices[0]?.pending).toBeUndefined();
  expect(shapeText(shape(read(choices[0]!.parts, first), 2))).toBe("more text\n");
  for (const { id } of choices) await drafts(key, { previous: id });
});
it("persists only new parts and forks if another panel has already replaced a draft", async () => {
  const key = "recovery/two-windows.pptx";
  const initial = { id: "first", revision: "r", index: 0, parts: parts() };
  await drafts(key, { next: initial });
  const firstEdit = { ...initial, id: "one", parts: editText(initial.parts, first, 2, "AAA\n") };
  const secondEdit = { ...initial, id: "two", parts: editText(initial.parts, first, 2, "BBB\n") };
  await drafts(key, { from: initial, next: firstEdit });
  await drafts(key, { from: initial, next: secondEdit });
  const restored = await drafts(key);
  expect(restored.map((d) => shapeText(shape(read(d.parts, first), 2))).sort()).toEqual([
    "AAA\n",
    "BBB\n",
  ]);
  for (const d of restored) {
    expect(d.parts.get("ppt/media/image1.png")).toEqual(initial.parts.get("ppt/media/image1.png"));
    await drafts(key, { previous: d.id });
  }
});
