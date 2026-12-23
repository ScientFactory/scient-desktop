import { Editor, Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";
import { act, render } from "../../../test/render";
import {
  latexEquationReferences,
  latexEquationReferencesKey,
  navigateToEquation,
} from "./latexEquationReferences";
import { useLatexReferenceState } from "./useLatexReferenceState";

const label = "sec:target";
const references = Extension.create({
  name: "testSectionReferences",
  addGlobalAttributes: () => [
    { types: ["heading"], attributes: { referenceLabel: { default: null, rendered: false } } },
  ],
  addProseMirrorPlugins: () => [
    latexEquationReferences(
      () => String.raw`\documentclass{article}
\begin{document}
Caller
\section{Target}\label{sec:target}
\end{document}`,
    ),
  ],
});

function Reader({ editor, name }: { editor: Editor; name: string }) {
  const target = useLatexReferenceState(editor, (current) =>
    latexEquationReferencesKey.getState(current.state)?.labels.get(label),
  );
  return (
    <button
      type="button"
      disabled={!target}
      onClick={(event) => target && navigateToEquation(editor.view, target, event.currentTarget)}
    >
      {name} section {target?.number}
    </button>
  );
}

it("recounts a remounted reference and follows its destination through undo", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  // Only references inside this view create a return destination. Keep the
  // React controls attached to the caller paragraph as headings move it.
  const callers = document.createElement("span");
  const inlineCallers = Extension.create({
    name: "testInlineCallers",
    addProseMirrorPlugins: () => [
      new Plugin({
        props: {
          decorations({ doc }) {
            const widgets: Decoration[] = [];
            doc.forEach((node, offset) => {
              if (node.type.name === "paragraph")
                widgets.push(Decoration.widget(offset + 1, callers, { key: "callers" }));
            });
            return DecorationSet.create(doc, widgets);
          },
        },
      }),
    ],
  });
  const editor = new Editor({
    element,
    extensions: [StarterKit, references, inlineCallers],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Caller" }] },
        {
          type: "heading",
          attrs: { level: 1, referenceLabel: label },
          content: [{ type: "text", text: "Target" }],
        },
      ],
    },
  });
  try {
    const on = vi.spyOn(editor, "on");
    const off = vi.spyOn(editor, "off");
    const subscribers = () =>
      on.mock.calls.filter(([event]) => event === "transaction").length -
      off.mock.calls.filter(([event]) => event === "transaction").length;
    const readers = (count: number) => (
      <>
        {count > 0 && <Reader editor={editor} name="First" />}
        {count > 1 && <Reader editor={editor} name="Second" />}
      </>
    );
    const insert = async (title: string) => {
      await act(async () => {
        const { schema, tr } = editor.state;
        const heading = schema.node("heading", { level: 1 }, schema.text(title));
        editor.view.dispatch(closeHistory(tr).insert(0, heading));
      });
    };
    const undo = async () => {
      await act(async () => {
        expect(editor.commands.undo()).toBe(true);
      });
    };
    const check = async (name: string, number: number) => {
      const link = page.getByRole("button", { name: name + " section " + number, exact: true });
      await expect.element(link).toBeVisible();
      const expected = element.querySelectorAll("h1")[number - 1]!;
      expect(expected.textContent).toBe("Target");
      const jump = vi.fn((event: Event) => {
        return (event as CustomEvent<{ destination: HTMLElement }>).detail.destination;
      });
      editor.view.dom.addEventListener("scient-reference-jump", jump, { once: true });
      await link.click();
      expect(jump).toHaveBeenCalledTimes(1);
      expect(jump.mock.results[0]?.value).toBe(expected);
    };

    await using screen = await render(readers(2), { container: callers, router: false });
    await check("First", 1);
    await check("Second", 1);
    expect(subscribers()).toBe(1);
    await screen.rerender(readers(1));
    await insert("Before");
    await check("First", 2);
    expect(subscribers()).toBe(1);

    await screen.rerender(readers(0));
    expect(subscribers()).toBe(0);
    await insert("While absent");
    await screen.rerender(readers(2));
    await check("First", 3);
    await check("Second", 3);
    expect(subscribers()).toBe(1);
    await insert("After remount");
    await check("First", 4);
    await check("Second", 4);
    for (const number of [3, 2, 1]) {
      await undo();
      await check("First", number);
      await check("Second", number);
    }
    await screen.rerender(readers(0));
    expect(subscribers()).toBe(0);
  } finally {
    editor.destroy();
    element.remove();
  }
});
