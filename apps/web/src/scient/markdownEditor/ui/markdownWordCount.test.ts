import { Node as ProseMirrorNode } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";

import { countWords } from "../../writing/documentCounts";
import { createScientMarkdownProjection } from "../prosemirror/projection";
import { countDocumentWords } from "./markdownWordCount";

/** The footer's count before it was kept per block. */
const scanned = (doc: ProseMirrorNode) =>
  countWords(doc.textBetween(0, doc.content.size, " ", " "));

const documentOf = (source: string) => createScientMarkdownProjection(source).document;

const SAMPLES: Record<string, string> = {
  marks: "Bo**ld**er and *it*alic `co`de, ~~struck~~through and [lin](https://e.com)ked.\n",
  blocks: "# Title\n\nOne two.\n\n> Quoted *words*\n> on two lines\n\n---\n\nAfter the rule.\n",
  lists:
    "- one\n- two words\n  - nested item\n\n1. first\n2. second\n\n- [ ] open task\n- [x] done task\n",
  table:
    "| Name | Value words |\n| --- | --- |\n| a b | **c**d |\n| | empty cell next |\n\nAfter.\n",
  leaves:
    "Line one  \nline two\\\nthree ![an image](a.png) after\n\n![](block.png)\n\nText.[^1]\n\n[^1]: The note text.\n",
  math: "Inline $x^2 + y$ math and\n\n$$\na = b c\n$$\n\nafter.\n",
  code: "```js\nconst a = 1; // two words\n```\n\n    indented code here\n",
  html: "<div>\nraw html words\n</div>\n\nText <span>in</span>line.\n",
  complex:
    "עברית עם **מילים** ו־English mixed.\n\n中文没有空格 日本語 テキスト\n\nEmoji 👩‍🔬 and e\u0301 combining, tab\tseparated\u00a0nbsp.\n",
  empty: "",
};

describe("the footer's word count, kept per block", () => {
  it.each(Object.entries(SAMPLES))("counts %s as the whole-document scan does", (_name, source) => {
    const doc = documentOf(source);
    expect(countDocumentWords(doc)).toBe(scanned(doc));
  });

  it("matches the scan after edits anywhere, including inside tables and lists", () => {
    let state = EditorState.create({
      doc: documentOf(Object.values(SAMPLES).join("\n\n")),
    });
    // A fixed sequence of edits: deterministic, and every kind of position is hit.
    let seed = 7;
    const next = (limit: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % limit;
    };
    const texts = ["word", " ", "two words ", "x", "\u00a0", "中"];
    let edits = 0;
    for (let step = 0; step < 300; step += 1) {
      const size = state.doc.content.size;
      const at = next(size + 1);
      const $at = state.doc.resolve(at);
      const tr = state.tr;
      if (step % 3 === 2 && size > 2) {
        const from = next(size);
        const to = Math.min(size, from + 1 + next(6));
        try {
          tr.delete(from, to);
        } catch {
          continue;
        }
      } else if ($at.parent.inlineContent) {
        tr.insertText(texts[next(texts.length)]!, at);
      } else continue;
      state = state.apply(tr);
      edits += 1;
      expect(countDocumentWords(state.doc)).toBe(scanned(state.doc));
    }
    expect(edits).toBeGreaterThan(150);
  });

  it("reads only the edited text block after typing, and nothing after moving the caret", () => {
    const paragraphs = Array.from({ length: 500 }, (_, i) => `Paragraph ${i} has five words.`);
    let state = EditorState.create({ doc: documentOf(paragraphs.join("\n\n")) });
    expect(countDocumentWords(state.doc)).toBe(2_500);
    const reads = vi.spyOn(ProseMirrorNode.prototype, "textBetween");
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 5)));
    expect(countDocumentWords(state.doc)).toBe(2_500);
    expect(reads).not.toHaveBeenCalled();
    state = state.apply(state.tr.insertText(" more", 5));
    expect(countDocumentWords(state.doc)).toBe(2_501);
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockRestore();
  });
});
