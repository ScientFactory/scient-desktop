import { createMarkdownSourceLedger } from "@scientfactory/scient-markdown";
import { describe, expect, it } from "vite-plus/test";

import { createScientMarkdownProjection, projectScientMarkdownSource } from "./projection";
import { ScientProseMirrorSession } from "./session";

const SOURCE = [
  "---",
  'title: "Source fidelity"',
  "---",
  "",
  "# Results",
  "",
  "Paragraph with  deliberate spacing.",
  "",
  "- first",
  "  - nested",
  "",
  "| Group | Mean |",
  "| :--- | ---: |",
  "| A | 2.4 |",
  "",
].join("\n");

/** One item per level, each inside the one before. */
function nestedBullets(levels: number): string {
  return Array.from({ length: levels }, (_, i) => `${"  ".repeat(i)}- item ${i + 1}\n`).join("");
}

describe("Scient ProseMirror projection", () => {
  it("projects an empty file as one writable paragraph without changing its bytes", () => {
    const projection = createScientMarkdownProjection("");

    expect(projection.document.childCount).toBe(1);
    expect(projection.document.firstChild?.type.name).toBe("paragraph");
    expect(projectScientMarkdownSource(projection, projection.document).source).toBe("");
  });

  it("round-trips 250 varied Unicode and CRLF projections without normalization", () => {
    const words = ["result", "תוצאה", "نتيجة", "😀", "e\u0301", "\u2067RTL\u2069"];
    for (let seed = 0; seed < 250; seed += 1) {
      const eol = seed % 2 === 0 ? "\n" : "\r\n";
      const left = words[seed % words.length];
      const right = words[(seed * 7 + 3) % words.length];
      const source =
        [
          ...(seed % 5 === 0 ? ["---", `title: ${left}`, "---", ""] : []),
          `${"#".repeat((seed % 6) + 1)} ${left} ${right}`,
          "",
          `Paragraph  with __${left}__ and &copy; ${right}.`,
          "",
          `- ${left}`,
          `  ${seed % 2 === 0 ? "+" : "*"} nested ${right}`,
          "",
          `| Name|Value |`,
          `|:--| --:|`,
          `| ${left} | ${seed} |`,
          "",
          seed % 3 === 0 ? `<!-- malformed -- ${right} -->` : `$$${left}_${seed}$$`,
          ...(seed % 4 === 0 ? ["", "````text meta=kept", `${left} ${right}`, "````"] : []),
        ].join(eol) + (seed % 3 === 0 ? "" : eol);
      const projection = createScientMarkdownProjection(source);
      expect(projectScientMarkdownSource(projection, projection.document).source).toBe(source);
    }
  });

  it("serializes only an edited paragraph and preserves unsupported blocks verbatim", () => {
    const projection = createScientMarkdownProjection(SOURCE);
    let paragraphPosition: number | null = null;
    projection.document.forEach((node, offset) => {
      if (paragraphPosition === null && node.type.name === "paragraph")
        paragraphPosition = offset + 1;
    });
    expect(paragraphPosition).not.toBeNull();
    const state = new ScientProseMirrorSession({ source: SOURCE, revision: "sha256:before" });
    const transaction = state.state.tr.insertText(
      "Updated ",
      paragraphPosition!,
      paragraphPosition!,
    );
    state.applyTransaction(transaction, "user");

    const next = state.session.draftSource;
    expect(next).toContain("Updated Paragraph with  deliberate spacing.");
    expect(next).toContain("- first\n  - nested");
    expect(next).toContain("| Group | Mean |\n| :--- | ---: |\n| A | 2.4 |");
    expect(next.startsWith('---\ntitle: "Source fidelity"\n---\n')).toBe(true);
  });

  it("patches text without normalizing list markers or emphasis delimiters", () => {
    const source = "- parent\n  * nested __item__\n  * untouched  spacing\n";
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    let itemPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "item") itemPosition = position;
    });
    expect(itemPosition).not.toBeNull();

    state.applyTransaction(
      state.state.tr.insertText("result", itemPosition!, itemPosition! + "item".length),
      "user",
    );

    expect(state.session.draftSource).toBe(
      "- parent\n  * nested __result__\n  * untouched  spacing\n",
    );
  });

  it("patches CRLF hard wraps without reflowing or mixing line endings", () => {
    const source = "Sentence one\r\nsentence two stays wrapped.\r\n\r\nAfter.\r\n";
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    let position: number | null = null;
    state.state.doc.descendants((node, nodePosition) => {
      if (node.isText && node.text?.includes("two")) {
        position = nodePosition + node.text.indexOf("two");
      }
    });
    expect(position).not.toBeNull();

    state.applyTransaction(state.state.tr.insertText("three", position!, position! + 3), "user");

    expect(state.session.draftSource).toBe(
      "Sentence one\r\nsentence three stays wrapped.\r\n\r\nAfter.\r\n",
    );
    expect(state.session.draftSource.replaceAll("\r\n", "")).not.toContain("\n");
  });

  it("patches an emoji replacement without splitting its Unicode surrogate pair", () => {
    const source = "Mood  😀  remains exact.\n";
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    let emojiPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.isText && node.text?.includes("😀"))
        emojiPosition = position + node.text.indexOf("😀");
    });
    expect(emojiPosition).not.toBeNull();

    expect(() =>
      state.applyTransaction(
        state.state.tr.insertText("😁", emojiPosition!, emojiPosition! + "😀".length),
        "user",
      ),
    ).not.toThrow();

    expect(state.session.draftSource).toBe("Mood  😁  remains exact.\n");
  });

  it("patches a table cell without normalizing the table source", () => {
    const source = "| Name|Value |\n|:--| --:|\n|  A  | **2.4** |\n";
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    let valuePosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "2.4") valuePosition = position;
    });
    expect(valuePosition).not.toBeNull();

    state.applyTransaction(
      state.state.tr.insertText("3.1", valuePosition!, valuePosition! + "2.4".length),
      "user",
    );

    expect(state.session.draftSource).toBe("| Name|Value |\n|:--| --:|\n|  A  | **3.1** |\n");
  });

  it("projects task lists, strikethrough, and wiki links as editable rich structure", () => {
    const source = [
      "- [x] Collected",
      "- [ ] Analyze",
      "",
      "Keep ~~obsolete~~ notes in [[Methods/Protocol|the protocol]].",
      "",
    ].join("\n");
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    const list = state.state.doc.firstChild;
    expect(list?.type.name).toBe("bullet_list");
    expect(list?.child(0).attrs.taskChecked).toBe(true);
    expect(list?.child(1).attrs.taskChecked).toBe(false);

    let strikeText = false;
    let wikiPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "obsolete") {
        strikeText = node.marks.some((mark) => mark.type.name === "strike");
      }
      if (node.type.name === "wiki_link") wikiPosition = position;
    });
    expect(strikeText).toBe(true);
    expect(wikiPosition).not.toBeNull();
    expect(state.state.doc.nodeAt(wikiPosition!)?.attrs).toMatchObject({
      label: "the protocol",
      target: "Methods/Protocol",
    });

    state.applyTransaction(
      state.state.tr.setNodeMarkup(wikiPosition!, undefined, {
        label: "updated protocol",
        target: "Methods/Updated",
      }),
      "user",
    );
    expect(state.session.draftSource).toContain(
      "Keep ~~obsolete~~ notes in [[Methods/Updated|updated protocol]].",
    );
  });

  // regression: a line in code that looks like a task item had the whole list rewritten.
  it.each([
    ["- [x] Complete\n- [X]  _Pending_\n\nFollowing  bytes.\n", "[x]", "[ ]"],
    ["- - [ ] a\n- ~~~\n  - [ ] fake\n  ~~~\n- [X]  _it_\n", "[ ]", "[x]"],
    ["* ~~~\r\n  - [ ] fake\r\n  ~~~\r\n* \r\n  [ ]  _real_\r\n", "[ ]  ", "[x]  "],
  ])("changes one character of %j for a task checkbox", (source, marker, ticked) => {
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    let task = -1;
    state.state.doc.descendants((node, position) => {
      if (task < 0 && typeof node.attrs.taskChecked === "boolean") task = position;
    });
    const checked = state.state.doc.nodeAt(task)!.attrs.taskChecked;
    state.applyTransaction(state.state.tr.setNodeAttribute(task, "taskChecked", !checked), "user");

    expect(state.session.draftSource).toBe(source.replace(marker, ticked));
  });

  // regression: the outer item of `- - [ ] task` got the checkbox.
  it("gives a checkbox only to the item whose first paragraph has the task marker", () => {
    const itemsOf = (session: ScientProseMirrorSession) => {
      const items: { position: number; taskChecked: unknown }[] = [];
      session.state.doc.descendants((node, position) => {
        if (node.type.name === "list_item")
          items.push({ position, taskChecked: node.attrs.taskChecked });
      });
      return items;
    };
    const state = new ScientProseMirrorSession({
      source: "- - [ ] task\n- [X] next\n",
      revision: "r",
    });
    const [outer, inner] = itemsOf(state);
    expect([outer!.taskChecked, inner!.taskChecked]).toEqual([null, false]);
    state.applyTransaction(
      state.state.tr.setNodeMarkup(inner!.position, undefined, { taskChecked: true }),
      "user",
    );
    expect(state.session.draftSource).toBe("- - [x] task\n- [X] next\n");

    for (const source of [
      "- > [ ] quoted\n",
      "- # [ ] heading\n",
      "- ```\n  a\n  ```\n\n  [ ] later\n",
    ])
      expect(
        itemsOf(new ScientProseMirrorSession({ source, revision: "r" }))[0]!.taskChecked,
      ).toBeNull();
  });

  it("shows the structure and text the source ledger reads", () => {
    const kinds: Record<string, string> = {
      bullet_list: "list",
      ordered_list: "list",
      list_item: "listItem",
      code_block: "code",
      horizontal_rule: "thematicBreak",
    };
    const compact = (text: string) => text.replace(/\s+/gu, "");
    for (const source of [
      "Text **bold** `code` [link](u)  \nnext line\n",
      "Title\n===\n\n- a\n- b\n\n1. c\n2) d\n",
      "- [ ] a\n  - [x] b\n\n    more\n  - - [ ] c\n",
      "> # Head\n>\n> - a\nlazy\n>   ***\n>\n> 1. x\n>\n>        code\n",
      "- ~~~r\n  x <- 1\n  ~~~\n- | a | b |\n  |---|---|\n  | 1 | 2 |\n",
      nestedBullets(10),
      nestedBullets(49),
      `${"> ".repeat(99)}deep\n`,
    ]) {
      const session = new ScientProseMirrorSession({ source, revision: "r" });
      const { blocks } = createMarkdownSourceLedger(source);
      expect(session.state.doc.childCount).toBe(blocks.length);
      blocks.forEach((block, index) => {
        const node = session.state.doc.child(index);
        const nested = new Set<string>();
        node.descendants((child) => {
          if (child.isBlock) nested.add(kinds[child.type.name] ?? child.type.name);
          return child.type.name !== "table";
        });
        expect([kinds[node.type.name] ?? node.type.name, nested]).toEqual([
          block.kind,
          new Set(block.nestedBlockKinds),
        ]);
        expect(compact(node.textContent)).toBe(compact(block.logicalText));
      });
    }
  });

  // regression: from ten levels the deepest items were hidden and the whole list refused edits.
  it("edits the deepest item of a nested list, and keeps one past the limit as source", () => {
    const source = nestedBullets(49);
    const state = new ScientProseMirrorSession({ source, revision: "r" });
    let deepest = 0;
    state.state.doc.descendants((node, position) => {
      if (node.isText) deepest = position;
    });
    state.applyTransaction(state.state.tr.insertText("My ", deepest), "user");
    expect(state.session.draftSource).toBe(source.replace("item 49", "My item 49"));

    const tooDeep = nestedBullets(50);
    const island = createScientMarkdownProjection(tooDeep).document.firstChild!;
    expect(island.type.name).toBe("raw_block");
    expect(island.attrs.source).toBe(tooDeep.trimEnd());
  });

  it("projects citations and footnotes as rich references with editable source", () => {
    const source = [
      "Evidence [@smith2020, pp. 2-3] and note[^lab].",
      "",
      "[^lab]: Collected **twice**.",
      "",
    ].join("\n");
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    let citationPosition: number | null = null;
    let footnoteReferencePosition: number | null = null;
    let footnoteDefinitionPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.type.name === "citation") citationPosition = position;
      if (node.type.name === "footnote_reference") footnoteReferencePosition = position;
      if (node.type.name === "footnote_definition") footnoteDefinitionPosition = position;
    });

    expect(state.state.doc.nodeAt(citationPosition!)?.attrs.source).toBe("@smith2020, pp. 2-3");
    expect(state.state.doc.nodeAt(footnoteReferencePosition!)?.attrs.label).toBe("lab");
    expect(state.state.doc.nodeAt(footnoteDefinitionPosition!)?.attrs).toMatchObject({
      label: "lab",
      source: "[^lab]: Collected **twice**.",
    });

    state.applyTransaction(
      state.state.tr.setNodeMarkup(citationPosition!, undefined, {
        source: "@smith2020, p. 4",
      }),
      "user",
    );
    expect(state.session.draftSource).toContain("Evidence [@smith2020, p. 4] and note[^lab].");
    expect(state.session.draftSource.endsWith("\n\n[^lab]: Collected **twice**.\n")).toBe(true);
  });

  it("keeps footnote references bound when their definition label is renamed", () => {
    const state = new ScientProseMirrorSession({
      source: "Evidence[^lab].\n\n[^lab]: Collected twice.\n",
      revision: "sha256:before",
    });
    let definitionPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.type.name === "footnote_definition") definitionPosition = position;
    });
    expect(definitionPosition).not.toBeNull();
    const definition = state.state.doc.nodeAt(definitionPosition!);
    state.applyTransaction(
      state.state.tr.setNodeMarkup(definitionPosition!, undefined, {
        ...definition?.attrs,
        label: "method",
        source: "[^method]: Collected twice.",
      }),
      "user",
    );

    expect(state.session.draftSource).toBe("Evidence[^method].\n\n[^method]: Collected twice.\n");
    const labels: string[] = [];
    state.state.doc.descendants((node) => {
      if (node.type.name === "footnote_reference") labels.push(String(node.attrs.label));
    });
    expect(labels).toEqual(["method"]);
  });

  it("parses citation-like text inside Markdown links as a link, not a citation", () => {
    const projection = createScientMarkdownProjection("[see @smith](notes.md)\n");
    let citationCount = 0;
    let linkedText = false;
    projection.document.descendants((node) => {
      if (node.type.name === "citation") citationCount += 1;
      if (node.isText && node.text === "see @smith") {
        linkedText = node.marks.some(
          (mark) => mark.type.name === "link" && mark.attrs.href === "notes.md",
        );
      }
    });
    expect(citationCount).toBe(0);
    expect(linkedText).toBe(true);
  });

  it("preserves CRLF fences and raw blocks around a mixed-direction edit", () => {
    const source = [
      "~~~python linenos",
      'print("עברית 😀")',
      "~~~",
      "",
      "פסקה בעברית with **bold**.",
      "",
      "<!-- keep  exact -->",
      "",
    ].join("\r\n");
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    let hebrewPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.isText && node.text?.includes("פסקה בעברית")) {
        hebrewPosition = position + "פסקה ".length;
      }
    });
    expect(hebrewPosition).not.toBeNull();
    state.applyTransaction(
      state.state.tr.insertText("חדשה", hebrewPosition!, hebrewPosition! + "בעברית".length),
      "user",
    );

    expect(state.session.draftSource).toContain(
      '~~~python linenos\r\nprint("עברית 😀")\r\n~~~\r\n\r\n',
    );
    expect(state.session.draftSource).toContain("פסקה חדשה with **bold**.");
    expect(state.session.draftSource.endsWith("\r\n\r\n<!-- keep  exact -->\r\n")).toBe(true);
  });

  it("keeps inline and display math as rich nodes and rewrites only the edited source block", () => {
    const source = [
      "Energy is $E=mc^2$.",
      "",
      "$$",
      "\\int_0^1 x \\, dx",
      "$$",
      "",
      "Untouched  spacing.",
      "",
    ].join("\n");
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    let inlineMathPosition: number | null = null;
    let displayMathPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.type.name === "inline_math") inlineMathPosition = position;
      if (node.type.name === "display_math") displayMathPosition = position;
    });

    expect(inlineMathPosition).not.toBeNull();
    expect(displayMathPosition).not.toBeNull();
    expect(state.state.doc.nodeAt(inlineMathPosition!)?.attrs.tex).toBe("E=mc^2");
    expect(state.state.doc.nodeAt(displayMathPosition!)?.attrs.tex).toBe("\\int_0^1 x \\, dx");

    state.applyTransaction(
      state.state.tr.setNodeMarkup(inlineMathPosition!, undefined, {
        ...state.state.doc.nodeAt(inlineMathPosition!)?.attrs,
        tex: "E=mc^3",
      }),
      "user",
    );

    expect(state.session.draftSource).toBe(
      [
        "Energy is $E=mc^3$.",
        "",
        "$$",
        "\\int_0^1 x \\, dx",
        "$$",
        "",
        "Untouched  spacing.",
        "",
      ].join("\n"),
    );
  });

  it("opens a capital symbol as math but keeps joined shell variables as text", () => {
    const source = "Heat $Q$ flows; echo $A$B stays.\n";
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    const tex: string[] = [];
    state.state.doc.descendants((node) => {
      if (node.type.name === "inline_math") tex.push(String(node.attrs.tex));
    });

    expect(tex).toEqual(["Q"]);
    expect(state.session.draftSource).toBe(source);
  });

  it("shares backslash-delimited math with the preview while preserving authored source", () => {
    const source = [
      "Inline \\(x + 1\\), display \\[E = mc^2\\], and `\\(literal\\)`.",
      "",
      "\\[",
      "\\int_0^1 x \\, dx",
      "\\]",
      "",
      '<span title="\\(literal\\)">raw</span>',
      "",
    ].join("\n");
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    const inlineMath: Array<{
      display: boolean;
      delimiter: string;
      position: number;
      tex: string;
    }> = [];
    let displayPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.type.name === "inline_math") {
        inlineMath.push({
          display: node.attrs.display === true,
          delimiter: String(node.attrs.delimiter),
          position,
          tex: String(node.attrs.tex),
        });
      }
      if (node.type.name === "display_math") displayPosition = position;
    });

    expect(inlineMath.map(({ position: _position, ...math }) => math)).toEqual([
      { delimiter: "\\(", display: false, tex: "x + 1" },
      { delimiter: "\\[", display: true, tex: "E = mc^2" },
    ]);
    expect(displayPosition).not.toBeNull();
    expect(state.state.doc.nodeAt(displayPosition!)?.attrs).toMatchObject({
      delimiter: "\\[",
      tex: "\\int_0^1 x \\, dx",
    });
    expect(state.session.draftSource).toBe(source);

    state.applyTransaction(
      state.state.tr.setNodeMarkup(inlineMath[0]!.position, undefined, {
        ...state.state.doc.nodeAt(inlineMath[0]!.position)?.attrs,
        tex: "x + 2",
      }),
      "user",
    );
    state.applyTransaction(
      state.state.tr.setNodeMarkup(displayPosition!, undefined, {
        ...state.state.doc.nodeAt(displayPosition!)?.attrs,
        tex: "\\int_0^2 x \\, dx",
      }),
      "user",
    );

    expect(state.session.draftSource).toContain("Inline \\(x + 2\\), display \\[E = mc^2\\]");
    expect(state.session.draftSource).toContain("\\[\n\\int_0^2 x \\, dx\n\\]");
    expect(state.session.draftSource).toContain("`\\(literal\\)`");
    expect(state.session.draftSource).toContain('<span title="\\(literal\\)">raw</span>');
    const reopened = new ScientProseMirrorSession({
      source: state.session.draftSource,
      revision: "sha256:reopened",
    });
    expect(reopened.state.doc.eq(state.state.doc)).toBe(true);
  });

  it("keeps serializer-escaped literal brackets distinct from TeX delimiters", () => {
    const state = new ScientProseMirrorSession({
      source: "| Value |\n| --- |\n| original |\n",
      revision: "sha256:before",
    });
    let textPosition: number | null = null;
    state.state.doc.descendants((node, position) => {
      if (node.text === "original") textPosition = position;
    });
    expect(textPosition).not.toBeNull();

    state.applyTransaction(
      state.state.tr.insertText("[x] [0,1] [x](file.md) ", textPosition!),
      "user",
    );

    expect(state.session.draftSource).toContain(
      "&#91;x&#93; &#91;0,1&#93; &#91;x&#93;(file.md) original",
    );
    const reopened = new ScientProseMirrorSession({
      source: state.session.draftSource,
      revision: "sha256:reopened",
    });
    expect(reopened.state.doc.eq(state.state.doc)).toBe(true);
    const mathNodes: string[] = [];
    reopened.state.doc.descendants((node) => {
      if (node.type.name === "inline_math" || node.type.name === "display_math") {
        mathNodes.push(node.type.name);
      }
    });
    expect(mathNodes).toEqual([]);
  });

  it("matches the preview's GFM bare-link recognition without rewriting untouched URLs", () => {
    const source =
      "Read https://example.com and www.example.org, email team@example.org, and keep file.md plain.\n";
    const state = new ScientProseMirrorSession({ source, revision: "sha256:before" });
    const links: string[] = [];
    state.state.doc.descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name === "link") links.push(String(mark.attrs.href));
      }
    });

    expect(links).toEqual([
      "https://example.com",
      "http://www.example.org",
      "mailto:team@example.org",
    ]);
    expect(state.session.draftSource).toBe(source);
    state.applyTransaction(state.state.tr.insertText("Now: ", 1), "user");
    expect(state.session.draftSource).toBe(`Now: ${source}`);
    const reopened = new ScientProseMirrorSession({
      source: state.session.draftSource,
      revision: "sha256:reopened",
    });
    expect(reopened.state.doc.eq(state.state.doc)).toBe(true);
  });
});

describe("incremental source projection", () => {
  it.each(["x", "|", "\\", "\n"])(
    "reopens table row edits exactly as the live document: %s",
    (replacement) => {
      for (const text of ["Heading", "sample"]) {
        const source =
          "| Heading | B |\r\n| :--- | ---: |\r\n| sample | **value** |\r\n| sample | stable |\r\n";
        const session = new ScientProseMirrorSession({ source, revision: "r1", mode: "write" });
        let position: number | undefined;
        session.state.doc.descendants((node, offset) => {
          if (position === undefined && node.isText && node.text === text) position = offset + 2;
        });
        session.applyTransaction(
          session.state.tr.insertText(replacement, position!, position!),
          "user",
        );
        const reopened = createScientMarkdownProjection(session.session.draftSource).document;
        const content = (value: unknown) =>
          JSON.stringify(value, (key, item) =>
            key === "sourceId" || key === "sourceCopyId" ? undefined : item,
          );
        expect(content(reopened.toJSON())).toBe(content(session.state.doc.toJSON()));
        if (replacement === "x")
          expect(session.session.draftSource).toBe(
            source.replace(text, text.slice(0, 2) + "x" + text.slice(2)),
          );
      }
    },
  );
});
