import { describe, expect, it } from "vite-plus/test";
import { latexDocumentHeadingStyles, latexTypingShortcut } from "./latexTypingShortcuts";

describe("LaTeX typing shortcuts", () => {
  it("maps # to ### to the first three heading levels the Text menu offers", () => {
    const levels = (documentClass: string) =>
      ["# ", "## ", "### "].map((prefix) => {
        const shortcut = latexTypingShortcut(prefix, documentClass);
        return shortcut?.kind === "heading"
          ? latexDocumentHeadingStyles(documentClass).find(
              (style) => style.level === shortcut.level,
            )?.command
          : null;
      });
    expect(levels("article")).toEqual(["section", "subsection", "subsubsection"]);
    expect(levels("report")).toEqual(["chapter", "section", "subsection"]);
    expect(levels("book")).toEqual(["chapter", "section", "subsection"]);
    expect(latexTypingShortcut("#### ", "article")).toBeNull();
  });

  it("maps list and quote prefixes, and leaves other text alone", () => {
    expect(latexTypingShortcut("- ", "article")).toEqual({ kind: "list", list: "bulletList" });
    expect(latexTypingShortcut("* ", "article")).toEqual({ kind: "list", list: "bulletList" });
    expect(latexTypingShortcut("1. ", "article")).toEqual({ kind: "list", list: "orderedList" });
    expect(latexTypingShortcut("> ", "article")).toEqual({ kind: "quote" });
    // A list that would not start at 1 has no menu equivalent.
    expect(latexTypingShortcut("2. ", "article")).toBeNull();
    expect(latexTypingShortcut("#", "article")).toBeNull();
    expect(latexTypingShortcut("a # ", "article")).toBeNull();
    expect(latexTypingShortcut("#￼ ", "article")).toBeNull();
  });
});
