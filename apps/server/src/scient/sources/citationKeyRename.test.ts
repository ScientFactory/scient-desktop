import { describe, expect, it } from "@effect/vitest";

import { renameCitationKeyInDocument } from "./citationKeyRename.ts";

describe("citation key rename in documents", () => {
  it("renames Markdown citations in prose and leaves e-mail, longer keys and code alone", () => {
    const text = [
      "As [@old; -@old, p. 3] and @old said, unlike @older or [@old.x].",
      "Mail old@old.org. Inline `[@old]` stays.",
      "```",
      "[@old]",
      "```",
      "End [see @old].",
      "",
    ].join("\n");
    expect(renameCitationKeyInDocument("markdown", text, "old", "new")).toBe(
      [
        "As [@new; -@new, p. 3] and @new said, unlike @older or [@old.x].",
        "Mail old@old.org. Inline `[@old]` stays.",
        "```",
        "[@old]",
        "```",
        "End [see @new].",
        "",
      ].join("\n"),
    );
  });

  // regression: renames once rewrote code, URLs and verbatim examples.
  it.each([
    { kind: "markdown", text: "Use `a\n@old\nb` here.\n" },
    { kind: "latex", text: "\\begin{verbatim}\n\\cite{old}\n\\end{verbatim}\n" },
  ] as const)("keeps $kind code and links as written: $text", ({ kind, text }) => {
    expect(renameCitationKeyInDocument(kind, text, "old", "new")).toBe(text);
  });

  it("renames keys inside LaTeX cite commands only", () => {
    expect(
      renameCitationKeyInDocument(
        "latex",
        "See \\citep[p.~2]{a, old,b} and \\textcite{old}; \\label{old} and \\cite{older}.\r\n",
        "old",
        "new",
      ),
    ).toBe("See \\citep[p.~2]{a, new,b} and \\textcite{new}; \\label{old} and \\cite{older}.\r\n");
  });

  // regression: a comment between a command and its arguments hid the citation from a rename.
  it.each([
    {
      text: "See \\cite % old formatting\n  {old}.\n",
      renamed: "See \\cite % old formatting\n  {new}.\n",
    },
    {
      text: "See \\cite{a, % old}, c\n old,b}.\r\n",
      renamed: "See \\cite{a, % old}, c\n new,b}.\r\n",
    },
  ])(
    "renames LaTeX keys across comments and leaves the comments as written: %j",
    ({ text, renamed }) => {
      expect(renameCitationKeyInDocument("latex", text, "old", "new")).toBe(renamed);
    },
  );
});

describe("citation key rename next to LaTeX definitions", () => {
  // regression: a rename rewrote keys inside body definitions and took a redefined `\cite`'s
  // body for its key list.
  it.each([
    "\\newcommand{\\zz}{\\cite{old}}\n\nA \\zz.\n",
    "\\renewcommand*\\zz[1][{x}]{\\citep[#1]{old}}\n",
    "\\renewcommand\\cite[1]{old}\nSee \\cite{old}.\n",
    "\\def\\zz#1.{\\cite{old}#1}\n",
    "\\newenvironment{refs}{\\cite{old}}{}\n",
    "\\NewDocumentCommand{\\zz}{m}{\\textcite{a,old}}\n",
  ])("leaves a file with a key in a definition as written: %j", (text) => {
    expect(renameCitationKeyInDocument("latex", text, "old", "new")).toBeNull();
  });

  it("renames keys outside definitions, wrapped ones included", () => {
    expect(
      renameCitationKeyInDocument(
        "latex",
        "\\newcommand{\\zz}{\\cite{other}}\n\nA \\mbox{\\cite{old}} and \\zz{} \\cite{old}.\n",
        "old",
        "new",
      ),
    ).toBe("\\newcommand{\\zz}{\\cite{other}}\n\nA \\mbox{\\cite{new}} and \\zz{} \\cite{new}.\n");
  });

  // A project-wide rename is a source operation: a wrapped citation is renamed with the rest,
  // since leaving it would break it. Comments, code and definitions still keep their keys.
  it("renames a wrapped key with the others and leaves comments, code and definitions", () => {
    expect(
      renameCitationKeyInDocument(
        "latex",
        "% \\cite{old}\nA \\mbox{\\cite{old}} \\verb|\\cite{old}|\n\\begin{verbatim}\n\\cite{old}\n\\end{verbatim}\n",
        "old",
        "new",
      ),
    ).toBe(
      "% \\cite{old}\nA \\mbox{\\cite{new}} \\verb|\\cite{old}|\n\\begin{verbatim}\n\\cite{old}\n\\end{verbatim}\n",
    );
  });
});
