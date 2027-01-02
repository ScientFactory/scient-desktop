import { expect, it } from "@effect/vitest";
import { fileVerdict, pdfNamesPaper, pdfVerdict } from "./pdfCheck.ts";

const paper = {
  doi: "10.1000/abc",
  title: "Volumetric medical image segmentation with transformers",
  pages: 12,
};
const body = "x".repeat(300);

it("accepts the paper by its DOI or most of its title", () => {
  expect(
    pdfVerdict(paper, { pages: 12, text: `${body} 10.1000/ABC`, firstPage: "Volumetric" }),
  ).toBe("the-paper");
  expect(
    pdfVerdict(paper, {
      pages: 12,
      text: `${body} volumetric image segmentation transformers`,
      firstPage: "Volumetric",
    }),
  ).toBe("the-paper");
});

it("refuses a first-page preview of a longer paper", () => {
  expect(pdfVerdict(paper, { pages: 1, text: `${body} 10.1000/abc`, firstPage: "" })).toBe(
    "preview",
  );
});

it("refuses a readable PDF that is about something else", () => {
  expect(
    pdfVerdict(paper, { pages: 12, text: `${body} journal subscription terms`, firstPage: "" }),
  ).toBe("another-paper");
});

it("refuses a supplement, which shares the paper's title", () => {
  expect(
    pdfVerdict(paper, {
      pages: 12,
      text: `${body} volumetric image segmentation transformers`,
      firstPage: "Supplementary Materials for Volumetric medical image segmentation",
    }),
  ).toBe("supplement");
});

it("keeps a scan, which has no text to judge it by", () => {
  expect(pdfVerdict(paper, { pages: 12, text: "", firstPage: "" })).toBe("the-paper");
});

it("names a file of unknown origin as the paper only on its own evidence", () => {
  expect(pdfNamesPaper(paper, { pages: 12, text: `${body} 10.1000/abc`, firstPage: "" })).toBe(
    true,
  );
  // A scan, a preview, or a paper with no title or DOI to look for is not evidence.
  expect(pdfNamesPaper(paper, { pages: 12, text: "", firstPage: "" })).toBe(false);
  expect(pdfNamesPaper(paper, { pages: 1, text: `${body} 10.1000/abc`, firstPage: "" })).toBe(
    false,
  );
  expect(pdfNamesPaper({}, { pages: 12, text: body, firstPage: "" })).toBe(false);
});

it("asks a file that came with others to name the paper itself", () => {
  const named = { pages: 12, text: `${body} 10.1000/abc`, firstPage: "" };
  const scan = { pages: 12, text: "", firstPage: "" };
  const supplement = { ...named, firstPage: "Supplementary Information" };
  const other = { pages: 12, text: `${body} journal subscription terms`, firstPage: "" };
  for (const [facts, alone, amongOthers] of [
    [named, "the-paper", "the-paper"],
    [scan, "the-paper", "another-paper"],
    // A file that can't be parsed.
    [undefined, "the-paper", "another-paper"],
    [supplement, "supplement", "supplement"],
    [{ ...named, pages: 1 }, "preview", "preview"],
    [other, "another-paper", "another-paper"],
  ] as const) {
    expect(fileVerdict(paper, facts, false)).toBe(alone);
    expect(fileVerdict(paper, facts, true)).toBe(amongOthers);
  }
});
