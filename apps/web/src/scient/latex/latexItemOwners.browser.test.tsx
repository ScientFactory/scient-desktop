import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { latexItemOpenersKept } from "./latexItemOwners";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-item-owners";
let latest = "";

async function mount(stack: AsyncDisposableStack, initial: string) {
  let ready = false;
  latest = initial;
  clearVisualDraft(draftKey);
  function Harness() {
    const [source, setSource] = useState(initial);
    const owner = useLatexVisualTestOwner(source);
    return (
      <LatexVisualEditor
        sourceSnapshot={owner.snapshot}
        draftKey={draftKey}
        fileRevision="r1"
        source={source}
        disabled={false}
        onOpenResult={() => {
          ready = true;
        }}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const result = owner.edit(request);
          if (result.accepted) {
            latest = result.snapshot.source;
            setSource(result.snapshot.source);
          }
          return result;
        }}
      />
    );
  }
  await page.viewport(1400, 900);
  const container = document.createElement("div");
  Object.assign(container.style, { width: "1200px", height: "900px" });
  document.body.append(container);
  stack.defer(() => {
    container.remove();
    clearVisualDraft(draftKey);
  });
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  const mounted = () => ready && readMountedLatexVisualTestEditor(container);
  await expect.poll(mounted, { timeout: 15000 }).toBeTruthy();
  const editor = readMountedLatexVisualTestEditor(container)!;
  return editor;
}

/** The position just after the first `text` in the document, or before it with `before`. */
function position(editor: Editor, text: string, before = false): number {
  let target = -1;
  editor.state.doc.descendants((node, at) => {
    if (target >= 0 || !node.isText) return target < 0;
    const index = node.text!.indexOf(text);
    if (index >= 0) target = at + index + (before ? 0 : text.length);
    return false;
  });
  expect(target, text).toBeGreaterThan(0);
  return target;
}

function select(editor: Editor, from: number, to = from) {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
  editor.view.focus();
}

const frame = (items: string) =>
  `\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}\n\\begin{itemize}\n${items}\n\\end{itemize}\n\\end{frame}\n\\end{document}\n`;
const article = (items: string) =>
  `\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n${items}\n\\end{itemize}\n\\end{document}\n`;

it.each([
  { opening: "\\item<2->", document: frame, place: "the end" },
  { opening: "\\item<2->", document: frame, place: "the middle" },
  { opening: "\\item[Name]", document: frame, place: "the end" },
  { opening: "\\item[Name]", document: frame, place: "the middle" },
  { opening: "\\item<2->", document: article, place: "the end" },
  { opening: "\\item<2->", document: article, place: "the middle" },
  { opening: "\\item[Name]", document: article, place: "the end" },
  { opening: "\\item[Name]", document: article, place: "the middle" },
])(
  "Enter at $place of $opening keeps its opening, and the new item takes typing",
  async ({ opening, document, place }) => {
    await using stack = new AsyncDisposableStack();
    const original = document(`${opening} Alpha Beta\n\\item Gamma`);
    const editor = await mount(stack, original);
    select(editor, position(editor, place === "the end" ? "Alpha Beta" : "Alpha"));
    await userEvent.keyboard("{Enter}zy");
    const expected =
      place === "the end"
        ? original.replace("Alpha Beta\n", "Alpha Beta\n\\item zy\n")
        : original.replace("Alpha Beta\n", "Alpha\n\\item zyBeta\n");
    await vi.waitFor(() => expect(latest).toBe(expected));
  },
);
const choices = (items: string) => `\\documentclass{exam}
\\begin{document}
Before

\\begin{questions}
\\question Pick
\\begin{choices}
${items}
\\end{choices}
\\end{questions}
\\end{document}
`;

it.each(["Beta", "Betamax"])(
  "deletes either equal question while inserting %s above the list",
  async (added) => {
    const questions = (body: string) =>
      `\\documentclass{exam}\n\\begin{document}\nBefore\n\n\\begin{questions}\n\\question Alpha\n${body}\\question Gamma\n\\end{questions}\n\\end{document}\n`;
    const first = "\\question[5] Beta % first\n";
    const second = "\\question[5] Beta % second\n";
    const source = questions(first + second);
    await using stack = new AsyncDisposableStack();
    const editor = await mount(stack, source);
    for (const index of [2, 1]) {
      const doc = editor.state.doc;
      const starts: number[] = [];
      doc.descendants((node, pos) => {
        if (node.type.name === "listItem") starts.push(pos);
      });
      const tr = editor.state.tr.insertText(added, position(editor, "Before"));
      tr.delete(tr.mapping.map(starts[index]!), tr.mapping.map(starts[index + 1]!));
      editor.view.dispatch(tr);
      expect(latest).toBe(
        questions(index === 1 ? second : first).replace("Before", "Before" + added),
      );
      editor.commands.undo();
      expect(latest).toBe(source);
    }
  },
);

it.each(["{Delete}", "{Backspace}", "x", "composition", "paste"])(
  "refuses %s joining a plain answer into a correct one",
  async (action) => {
    await using stack = new AsyncDisposableStack();
    const original = choices("\\CorrectChoice Beta\n\\choice Gamma");
    const editor = await mount(stack, original);
    select(editor, position(editor, "Beta", true) + 1, position(editor, "Gamma", true));
    const before = editor.state.doc;
    if (action === "composition")
      editor.view.dispatch(editor.state.tr.insertText("x").setMeta("composition", 1));
    else if (action === "paste") {
      const data = new DataTransfer();
      data.setData("text/plain", "x");
      editor.view.dom.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    } else await userEvent.keyboard(action);
    await expect
      .poll(() => window.document.querySelector(".scient-latex-visual-notice"))
      .toBeTruthy();
    expect(latest).toBe(original);
    expect(editor.state.doc.eq(before)).toBe(true);
  },
);

it.each(["$x$", "\\cite{a}"])(
  "refuses to discard the opening of an item holding only %s",
  async (atom) => {
    await using stack = new AsyncDisposableStack();
    const original = article("\\item Beta\n\\item[x] " + atom);
    const editor = await mount(stack, original);
    const from = position(editor, "Beta");
    const before = editor.state.doc;
    select(editor, from, from + 4);
    await userEvent.keyboard("{Delete}");
    await expect
      .poll(() => window.document.querySelector(".scient-latex-visual-notice"))
      .toBeTruthy();
    expect(latest).toBe(original);
    expect(editor.state.doc.eq(before)).toBe(true);
  },
);

it.each(["Delta", "Gamut"])(
  "does not transfer a correct opening to %s in a multi-step edit",
  async (last) => {
    await using stack = new AsyncDisposableStack();
    const source = choices(
      "\\choice Alpha\n\\CorrectChoice Beta\n\\CorrectChoice Gamma\n\\choice " + last,
    );
    const editor = await mount(stack, source);
    const from = position(editor, "Beta", true) + 1;
    const to = position(editor, "Gamma", true);
    const tr = editor.state.tr.delete(from, to);
    const dest = tr.mapping.map(position(editor, last, true));
    const item = tr.doc.resolve(dest).node(-1);
    const marked = editor.state.doc.resolve(to).node(-1);
    const at = tr.doc.resolve(dest).before(-1);
    tr.replaceWith(at, at + item.nodeSize, [
      item.type.create(
        item.attrs,
        editor.schema.nodes.paragraph!.create(null, editor.schema.text("eta")),
      ),
      marked.type.create(marked.attrs, item.content),
    ]);
    expect(
      latexItemOpenersKept({ projection: projectLatexVisualDocument(source), transaction: tr }),
    ).toBe(false);
    const before = editor.state.doc;
    editor.view.dispatch(tr);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(latest).toBe(source);
  },
);

it("deletes a correct choice independently of extending a plain one", async () => {
  await using stack = new AsyncDisposableStack();
  const source = choices("\\CorrectChoice Alpha\n\\choice Alphabet");
  const editor = await mount(stack, source);
  const $first = editor.state.doc.resolve(position(editor, "Alpha"));
  const tr = editor.state.tr.insertText(" soup", position(editor, "Alphabet"));
  tr.delete($first.before(-1), $first.after(-1));
  editor.view.dispatch(tr);
  expect(latest).toBe(choices("\\choice Alphabet soup"));
});

it("accepts an opener edit only at the explicitly targeted item", async () => {
  await using stack = new AsyncDisposableStack();
  const source = choices("\\CorrectChoice Alpha\n\\choice Gamma");
  const editor = await mount(stack, source);
  const at = position(editor, "Alpha");
  const first = editor.state.doc.resolve(at).before(-1);
  const tr = editor.state.tr.setNodeAttribute(first, "latexExamItem", null).insertText("bet", at);
  editor.view.dispatch(tr);
  expect(latest).toBe(choices("\\choice Alphabet\n\\choice Gamma"));
});

it("removes a whole empty correct choice without affecting the next one", async () => {
  await using stack = new AsyncDisposableStack();
  const source = choices("\\choice First\n\\CorrectChoice \\par\n\\CorrectChoice Next");
  const editor = await mount(stack, source);
  const doc = editor.state.doc;
  const next = doc.resolve(position(editor, "Next")).before(-1);
  const empty = doc.resolve(next).nodeBefore!;
  expect(empty.textContent).toBe("");
  editor.view.dispatch(editor.state.tr.delete(next - empty.nodeSize, next));
  expect(latest).toBe(choices("\\choice First\n\\CorrectChoice Next"));
});
