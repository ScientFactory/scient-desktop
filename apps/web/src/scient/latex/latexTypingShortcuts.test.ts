import { describe, expect, it } from "vite-plus/test";
import { latexTypingShortcut } from "./latexTypingShortcuts";

describe("LaTeX typing shortcuts", () => {
  it("maps list and quote prefixes, and leaves other text alone", () => {
    expect(latexTypingShortcut("- ", "article")).toEqual({ kind: "list", list: "bulletList" });
    expect(latexTypingShortcut("* ", "article")).toEqual({ kind: "list", list: "bulletList" });
    expect(latexTypingShortcut("1. ", "article")).toEqual({ kind: "list", list: "orderedList" });
    expect(latexTypingShortcut("> ", "article")).toEqual({ kind: "quote" });
    expect(latexTypingShortcut("+ ", "article")).toEqual({ kind: "list", list: "bulletList" });
    // A list that would not start at 1 has no menu equivalent; the digits are compared as typed.
    expect(latexTypingShortcut("2. ", "article")).toBeNull();
    expect(latexTypingShortcut("01. ", "article")).toBeNull();
    // Only the prefix characters and one ordinary space: other spacing is the writer's text.
    expect(latexTypingShortcut(" - ", "article")).toBeNull();
    expect(latexTypingShortcut("\u00a0- ", "article")).toBeNull();
    expect(latexTypingShortcut("-\u00a0", "article")).toBeNull();
    expect(latexTypingShortcut(" > ", "article")).toBeNull();
    expect(latexTypingShortcut("#\t", "article")).toBeNull();
    expect(latexTypingShortcut("#", "article")).toBeNull();
    expect(latexTypingShortcut("a # ", "article")).toBeNull();
    expect(latexTypingShortcut("#￼ ", "article")).toBeNull();
  });
});
