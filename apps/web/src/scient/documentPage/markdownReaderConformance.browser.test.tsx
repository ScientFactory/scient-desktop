import type { ScientDocumentPageInput } from "@t3tools/contracts";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import * as katex from "../math/katexRuntime";
import { ScientProseMirrorSession } from "../markdownEditor/prosemirror/session";
import { DocumentPageTracker } from "./documentPageReadiness";
import { ScientDocumentPage } from "./ScientDocumentPage";

const CASES: Record<string, string> = {
  "size span": 'A <span style="font-size:18pt">big</span> word.',
  "font span": "A <span style=\"font-family:'Courier New'\">code</span> word.",
  "size and font nested":
    'A <span style="font-size:18pt"><span style="font-family:\'Georgia\'">both</span></span> word.',
  "size around bold": 'A <span style="font-size:18pt">**bold**</span> word.',
  "size inside link": 'A [<span style="font-size:18pt">link</span>](https://example.com) word.',
  "size around math": 'A <span style="font-size:18pt">x $y$ z</span> w.',
  "size, space after colon": 'A <span style="font-size: 18pt">big</span> word.',
  "size, trailing semicolon": 'A <span style="font-size:18pt;">big</span> word.',
  "size, capital SPAN": 'A <SPAN style="font-size:18pt">big</SPAN> word.',
  "size, single-quoted attribute": "A <span style='font-size:18pt'>big</span> word.",
  "size, extra class": 'A <span class="k" style="font-size:18pt">big</span> word.',
  "size and bold in one style": 'A <span style="font-size:18pt; font-weight:bold">big</span> word.',
  "same-kind nested sizes":
    'A <span style="font-size:12pt">x <span style="font-size:20pt">y</span> z</span> word.',
  "html b": "A <b>bold</b> word.",
  "html i": "A <i>italic</i> word.",
  "html sub and sup": "H<sub>2</sub>O and x<sup>2</sup>.",
  "html u": "A <u>under</u> word.",
  "colour span": 'A <span style="color:red">red</span> word.',
  "html comment": "A <!-- note --> word.",
  "html table block": "<table><tr><td>cell</td></tr></table>",
  emphasis: "A **bold** and *italic* and ~~strike~~ and `code`.",
  "intraword emphasis": "un**be**lie*va*ble",
  links: "See [site](https://example.com) and https://example.org now.",
  "hard breaks": "one  \ntwo\\\nthree",
  lists: "- a\n- b\n  - c\n1. d",
  quote: "> quoted **text**",
  escapes: "\\*not italic\\* and &amp; and &copy;",
  "dollar math": "Euler: $e^{i\\pi}+1=0$ done.",
  "backslash math": "Euler: \\(e^{i\\pi}+1=0\\) done.",
  "display math": "$$\na^2+b^2=c^2\n$$",
  "bracket display math": "\\[\na^2+b^2=c^2\n\\]",
  "wiki link": "See [[Other note]] here.",
  "single tilde": "A ~single~ word.",
  "backslash math before a digit": "Value \\(x\\)2 here.",
  "backslash math in a later code span": "Fences ` ```math ` and `\\(x\\)` here.",
};

/** Update an entry when a reader changes; remove it once the readers agree. */
const KNOWN_DIVERGENCES: Record<string, { readonly editor: string; readonly page: string }> = {
  "size, space after colon": {
    editor: 'A <span style="font-size: 18pt">big</span> word.',
    page: "A big word.",
  },
  "size, trailing semicolon": {
    editor: 'A <span style="font-size:18pt;">big</span> word.',
    page: "A big word.",
  },
  "size, capital SPAN": {
    editor: 'A <SPAN style="font-size:18pt">big</SPAN> word.',
    page: "A | [size=18]big | word.",
  },
  "size, single-quoted attribute": {
    editor: "A <span style='font-size:18pt'>big</span> word.",
    page: "A | [size=18]big | word.",
  },
  "size, extra class": {
    editor: 'A <span class="k" style="font-size:18pt">big</span> word.',
    page: "A | [size=18]big | word.",
  },
  "size and bold in one style": {
    editor: 'A <span style="font-size:18pt; font-weight:bold">big</span> word.',
    page: "A big word.",
  },
  "same-kind nested sizes": {
    editor:
      '[source]A <span style="font-size:12pt">x <span style="font-size:20pt">y</span> z</span> word.',
    page: "A | [size=12]x | [size=20]y | [size=12]z | word.",
  },
  "html b": { editor: "A <b>bold</b> word.", page: "A | [b]bold | word." },
  "html i": { editor: "A <i>italic</i> word.", page: "A | [i]italic | word." },
  "html sub and sup": {
    editor: "H<sub>2</sub>O and x<sup>2</sup>.",
    page: "H | [sub]2 | O and x | [sup]2 | .",
  },
  "html u": { editor: "A <u>under</u> word.", page: "A under word." },
  "colour span": { editor: 'A <span style="color:red">red</span> word.', page: "A red word." },
  "html comment": { editor: "A <!-- note --> word.", page: "A word." },
  "html table block": { editor: "[source]<table><tr><td>cell</td></tr></table>", page: "cell" },
  "wiki link": { editor: "See ⟨wiki_link⟩ here.", page: "See [[Other note]] here." },
  "single tilde": { editor: "A ~single~ word.", page: "A | [s]single | word." },
  "backslash math before a digit": { editor: "Value ⟨math⟩2 here.", page: "Value $$x$$2 here." },
  "backslash math in a later code span": {
    editor: "Fences | [code]```math | and | [code]\\(x\\) | here.",
    page: "Fences | [code]```math | and | [code]$$x$$ | here.",
  },
};

type Run = readonly [styles: string, text: string];

function signature(runs: Array<{ text: string; styles: string }>): Run[] {
  const merged: Array<[string, string]> = [];
  for (const run of runs) {
    let { text, styles } = run;
    if (text.trim() === "") [text, styles] = [" ", ""];
    const last = merged.at(-1);
    if (last && last[0] === styles) last[1] += text;
    else merged.push([styles, text]);
  }
  return merged
    .map(([styles, text]) => [styles, text.replace(/\s+/gu, " ").trim()] as const)
    .filter(([, text]) => text !== "");
}

const format = (runs: Run[]) =>
  runs.map(([styles, text]) => (styles ? `[${styles}]${text}` : text)).join(" | ");

const join = (set: Map<string, string>) =>
  [...set]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => (v ? `${k}=${v}` : k))
    .join(",");

function editorReading(markdown: string): Run[] {
  const session = new ScientProseMirrorSession({ source: markdown, revision: "r0" });
  const runs: Array<{ text: string; styles: string }> = [];
  const visit = (node: ProseMirrorNode) => {
    const name = node.type.name;
    if (name === "raw_block")
      return runs.push({ text: String(node.attrs.source), styles: "source" });
    if (name === "hard_break") return runs.push({ text: " ", styles: "" });
    if (name.includes("math")) return runs.push({ text: "⟨math⟩", styles: "" });
    if (node.isText) {
      const set = new Map<string, string>();
      for (const mark of node.marks) {
        const markName = { strong: "b", em: "i", strike: "s" }[mark.type.name] ?? mark.type.name;
        if (markName === "font_size") set.set("size", String(mark.attrs.size));
        else if (markName === "font_family") set.set("font", String(mark.attrs.family));
        else set.set(markName, "");
      }
      return runs.push({ text: node.text ?? "", styles: join(set) });
    }
    if (node.isInline && node.isAtom) return runs.push({ text: `⟨${name}⟩`, styles: "" });
    node.forEach(visit);
    if (node.isBlock) runs.push({ text: " ", styles: "" });
  };
  session.state.doc.forEach(visit);
  return signature(runs);
}

const PAGE_STYLE_TAGS: Record<string, string> = {
  STRONG: "b",
  B: "b",
  EM: "i",
  I: "i",
  DEL: "s",
  S: "s",
  CODE: "code",
  A: "link",
  SUB: "sub",
  SUP: "sup",
  U: "u",
};

function pageReading(article: HTMLElement): Run[] {
  const runs: Array<{ text: string; styles: string }> = [];
  const visit = (node: Node, set: Map<string, string>) => {
    if (node.nodeType === Node.TEXT_NODE)
      return runs.push({ text: node.textContent ?? "", styles: join(set) });
    if (!(node instanceof HTMLElement)) return;
    if (node.dataset.scientMath !== undefined) return runs.push({ text: "⟨math⟩", styles: "" });
    if (node.tagName === "BR") return runs.push({ text: " ", styles: "" });
    if (node.tagName === "SECTION" && node.classList.contains("scient-document-notes")) return;
    if (node.classList.contains("scient-document-title")) return;
    const next = new Map(set);
    const tag = PAGE_STYLE_TAGS[node.tagName];
    if (tag) next.set(tag, "");
    const size = /font-size:\s*([\d.]+)pt/u.exec(node.getAttribute("style") ?? "")?.[1];
    if (size) next.set("size", String(Number(size)));
    const font = /font-family:\s*["']?([^"',]+)/u.exec(node.getAttribute("style") ?? "")?.[1];
    if (font && node.tagName === "SPAN") next.set("font", font.trim());
    node.childNodes.forEach((child) => visit(child, next));
    if (getComputedStyle(node).display !== "inline") runs.push({ text: " ", styles: "" });
  };
  visit(article, new Map());
  return signature(runs);
}

const pageInput = (markdown: string) =>
  ({
    protocol: 1,
    captureId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    documentKind: "workspace-file",
    sourceDigest: `sha256:${"a".repeat(64)}`,
    profile: "document",
    title: "Conformance fixture",
    language: null,
    direction: "auto",
    createdAt: null,
    markdown,
    assets: [],
    warnings: [],
  }) satisfies ScientDocumentPageInput;

describe("Markdown reader conformance", () => {
  it("reads the same inline text and styles in the editor and on the printed page", async () => {
    const divergent: Record<string, { editor: string; page: string }> = {};
    for (const [name, source] of Object.entries(CASES)) {
      const markdown = `${source}\n`;
      await using screen = await render(
        <ScientDocumentPage
          input={pageInput(markdown)}
          inputUrl={new URL("https://environment.test/api/assets/token/document.json")}
          katex={katex}
          tracker={new DocumentPageTracker()}
          renderWarnings={[]}
        />,
        // The printed page is a standalone document outside the app's routes.
        { router: false },
      );
      const editor = format(editorReading(markdown));
      const page = format(pageReading(screen.container.querySelector<HTMLElement>("article")!));
      if (editor !== page) divergent[name] = { editor, page };
      if (name === "size span") {
        // Both readers must see the size, so empty readings cannot pass as agreement.
        expect(page).toBe("A | [size=18]big | word.");
      }
    }
    expect(divergent).toEqual(KNOWN_DIVERGENCES);
  });
});
