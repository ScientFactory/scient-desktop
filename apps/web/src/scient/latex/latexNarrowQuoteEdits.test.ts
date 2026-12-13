import { describe, expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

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
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      appendToLastText(projection.content, "s"),
    );
    expect(changed?.source).toBe(source.replace("B end", "B ends"));
  });

  it("changes only the edited line of a quote", () => {
    const source = document(
      "\\begin{quote}\n  So far we've only unpacked definitions!{} We've\n  reformulated it ``here''.\n  Last line\n\\end{quote}",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks[0]?.node.type).toBe("blockquote");
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      appendToLastText(projection.content, "s"),
    );
    expect(changed?.source).toBe(source.replace("Last line", "Last lines"));
  });
});

/** Replace the first `from` in the text nodes, in order, by `to`. */
function replaceText(content: JSONContent, from: string, to: string): JSONContent {
  const next = structuredClone(content);
  let done = false;
  const visit = (node: JSONContent) => {
    if (done) return;
    if (node.type === "text" && node.text?.includes(from)) {
      node.text = node.text.replace(from, to);
      done = true;
    }
    node.content?.forEach(visit);
  };
  visit(next);
  if (!done) throw new Error(`no text ${from}`);
  return next;
}

const EM = String.fromCodePoint(0x2003);

describe("partial edits to a command that prints several characters", () => {
  const change = (body: string, from: string, to: string) => {
    const source = document(body);
    const projection = projectLatexVisualDocument(source);
    return applyLatexVisualDocumentChange(
      source,
      projection,
      replaceText(projection.content, from, to),
    );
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

describe("a quote lifted to its paragraph", () => {
  /** Backspace at the start of the quoted paragraph: the quote becomes its one paragraph. */
  const lift = (body: string) => {
    const source = document(body);
    const projection = projectLatexVisualDocument(source);
    const content = (projection.content.content ?? []).flatMap((node) =>
      node.type === "blockquote" ? (node.content ?? []) : [node],
    );
    return applyLatexVisualDocumentChange(source, projection, { type: "doc", content })?.source;
  };
  const paragraphs = (source: string | undefined) =>
    projectLatexVisualDocument(source ?? "").blocks.map((block) => block.node.type);

  it("stays apart from the paragraphs next to it", () => {
    // The review's probes: without a blank line Alpha would join After, and Before too.
    const after = lift("\\begin{quote}\nAlpha\n\\end{quote}\nAfter.");
    expect(after).toBe(document("Alpha\n\nAfter."));
    expect(paragraphs(after)).toEqual(["paragraph", "paragraph"]);
    const both = lift("Before.\n\\begin{quote}\nAlpha\n\\end{quote}\nAfter.");
    expect(both).toBe(document("Before.\n\nAlpha\n\nAfter."));
    expect(paragraphs(both)).toEqual(["paragraph", "paragraph", "paragraph"]);
    expect(lift("\\begin{quote}\nAlpha\n\\end{quote}\n\nAfter.")).toBe(document("Alpha\n\nAfter."));
  });
});
