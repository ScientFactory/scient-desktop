import { describe, expect, it } from "vite-plus/test";
import {
  withText as replaceText,
  article as document,
  saveRewrite,
} from "./latexVisualDocument.testkit";
import type { JSONContent } from "@tiptap/core";
import { projectLatexVisualDocument } from "./latexVisualDocument";

function appendToLastText(content: JSONContent, suffix: string): JSONContent {
  const next = structuredClone(content);
  let last: JSONContent | null = null;
  const visit = (node: JSONContent) => {
    if (node.type === "text") last = node;
    node.content?.forEach(visit);
  };
  visit(next);
  (last as JSONContent | null)!.text += suffix;
  return next;
}

describe("narrow edits beside multi-character commands and in quotes", () => {
  it("keeps \\qquad when text after it changes", () => {
    const source = document("A\\\\\n  \\qquad B end");
    const projection = projectLatexVisualDocument(source);
    const changed = saveRewrite(source, projection, appendToLastText, "s");
    expect(changed?.source).toBe(source.replace("B end", "B ends"));
  });

  it("changes only the edited line of a quote", () => {
    const source = document(
      "\\begin{quote}\n  So far we've only unpacked definitions!{} We've\n  reformulated it ``here''.\n  Last line\n\\end{quote}",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks[0]?.node.type).toBe("blockquote");
    const changed = saveRewrite(source, projection, appendToLastText, "s");
    expect(changed?.source).toBe(source.replace("Last line", "Last lines"));
  });
});

/** Replace the first `from` in the text nodes, in order, by `to`. */
const EM = String.fromCodePoint(0x2003);

describe("partial edits to a command that prints several characters", () => {
  const change = (body: string, from: string, to: string) => {
    const source = document(body);
    const projection = projectLatexVisualDocument(source);
    return saveRewrite(source, projection, replaceText, from, to);
  };

  it("replaces only the command when one of its em spaces is deleted", () => {
    expect(change("\\qquad B", EM + EM, EM)?.source).toBe(document("\\quad B"));
    expect(change("A\\qquad{}", EM + EM, EM)?.source).toBe(document("A\\quad{}"));
    expect(change("A\\qquad B %note\nNext.", EM + EM, EM)?.source).toBe(
      document("A\\quad B %note\nNext."),
    );
    // Typing between the two em spaces keeps both and adds the text between them.
    expect(change("A\\qquad B", EM + EM, `${EM}x${EM}`)?.source).toBe(
      document("A\\quad{}x\\quad{}B"),
    );
  });

  it("keeps every other byte of a container or quote body", () => {
    for (const environment of ["widget", "quote"]) {
      const body = `\\begin{${environment}}\nA{}    B\\qquad C % note\n   Last.\n\\end{${environment}}`;
      expect(change(body, EM + EM, EM)?.source, environment).toBe(
        document(body.replace("\\qquad", "\\quad")),
      );
    }
  });

  it("never accepts a change to printed spaces with an unchanged source", () => {
    for (const body of ["\\qquad B", "A\\qquad{}", "A\\qquad B"]) {
      const changed = change(body, EM + EM, EM);
      expect(changed === null || changed.source !== document(body), body).toBe(true);
    }
  });
});
