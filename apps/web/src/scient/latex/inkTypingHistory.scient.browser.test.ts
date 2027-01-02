import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { compileScientex, createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import { multiOwnerFixture } from "./inkMultiOwnerFixture";
import { createInkSession } from "./scientTeX/inkDocument";
import { createMathRenderer } from "./scientTeX/mathRenderer";
import "./scient-latex.css";

type Session = Pick<ReturnType<typeof createScientexSession>, "paper" | "source">;
function single(body: string): Session {
  return createScientexSession(
    `\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n${body}\n\\end{document}`,
  );
}
function mounted(body: string, session = single(body)) {
  // A pause ends a typed run. Only `pause` passes time, so a slow machine cannot split one.
  let elapsed = 0;
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now() / 1000 + elapsed);
  const host = document.createElement("div");
  host.style.cssText = "height:560px;width:720px";
  document.body.append(host);
  const reads = new Set<number>();
  const block = session.paper.block;
  session.paper.block = (i) => {
    reads.add(i);
    return block(i);
  };
  const view = mountInk(host, session.paper, {
    renderMath: createMathRenderer(),
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  const input = host.querySelector<HTMLTextAreaElement>("[data-ink-writing]")!;
  /** Click the field that holds this text, then put the caret at the offset inside it. */
  async function caretIn(text: string, offset: number) {
    const find = () =>
      [...host.querySelectorAll<HTMLElement>("[data-ink-field]")].find((el) =>
        el.textContent.includes(text),
      )!;
    await userEvent.click(find());
    const at = find().textContent.indexOf(text) + offset;
    if (document.activeElement === input) input.setSelectionRange(at, at);
    else document.getSelection()!.collapse(find().firstChild, at);
    expect(host.contains(document.activeElement)).toBe(true);
  }
  return {
    host,
    view,
    input,
    reads,
    caretIn,
    paper: session.paper,
    source: session.source,
    pause(ms: number) {
      elapsed += ms;
    },
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
      clock.mockRestore();
    },
  };
}
const undo = () => userEvent.keyboard("{Control>}z{/Control}");
const redo = () => userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");

const table =
  "\\begin{table}\n\\caption{Cap words}\n\\begin{tabular}{ll}\nAlpha beta & $x+1$ \\\\\nLeft & Right\n\\end{tabular}\n\\end{table}";
// 60 keys. The last one is a space typed in front of the space already there.
const words = "typed words run on beside a formula and count as one change ";
const hebrew = "מילים בעברית and English יחד בתוך אותו שדה עם 12 numbers וסוף ";

describe("typing in any text field undoes as one edit", () => {
  it.each([
    [
      "a list item beside a formula",
      "\\begin{itemize}\n\\item Alpha beta $x$.\n\\item B\n\\end{itemize}",
    ],
    [
      "a list item beside protected markup",
      "\\begin{itemize}\n\\item Alpha beta \\unknowncmd{k}.\n\\item B\n\\end{itemize}",
    ],
    ["a heading", "\\section{Alpha beta}\n\nText."],
    ["a table cell beside a formula", table],
    ["a caption", table.replace("Alpha beta", "A").replace("Cap words", "Alpha beta")],
    ["a footnote", "Text\\footnote{Alpha beta $x$} more."],
    ["a theorem", "\\begin{theorem}\nAlpha beta $x$\n\\end{theorem}"],
    ["a paragraph beside a formula", "Alpha beta $x$."],
  ])("in %s", async (_, body) => {
    for (const typed of [words, hebrew]) {
      using f = mounted(body);
      const original = f.source();
      await f.caretIn("Alpha beta", 5);
      await userEvent.keyboard(typed);
      const edited = original.replace("Alpha beta", "Alpha" + typed + " beta");
      expect(f.source()).toBe(edited);
      const focus = document.activeElement;
      await undo();
      expect(f.source()).toBe(original);
      expect(f.paper.canUndo).toBe(false);
      expect(document.activeElement).toBe(focus);
      await redo();
      expect(f.source()).toBe(edited);
      // The caret returns to the end of the typed words.
      await userEvent.keyboard("!");
      expect(f.source()).toBe(edited.replace(typed, typed + "!"));
      await undo();
      expect(f.source()).toBe(edited);
    }
  });
});

describe("a new edit starts", () => {
  it("after moving away and back to the same caret", async () => {
    for (const keys of ["{ArrowLeft}{ArrowRight}", "{Home}{End}", "{Tab}{Shift>}{Tab}{/Shift}"]) {
      using f = mounted(table);
      const original = f.source();
      await f.caretIn("Left", 4);
      await userEvent.keyboard("ab");
      await userEvent.keyboard(keys);
      f.input.setSelectionRange(6, 6);
      await userEvent.keyboard("cd");
      expect(f.source()).toBe(original.replace("Left", "Leftabcd"));
      await undo();
      expect(f.source()).toBe(original.replace("Left", "Leftab"));
      await undo();
      expect(f.source()).toBe(original);
    }
  });

  it("after clicking the same place, typing over a selection, deleting and pausing", async () => {
    using f = mounted(table);
    const cell = (text: string) => table.replace("Left", text);
    const body = () => f.source().split("\\begin{document}\n")[1]!.split("\n\\end{document}")[0];
    await f.caretIn("Left", 4);
    await userEvent.keyboard("ab");
    await f.caretIn("Leftab", 6);
    await userEvent.keyboard("cd");
    f.input.setSelectionRange(4, 8);
    await userEvent.keyboard("ef");
    await userEvent.keyboard("{Backspace}");
    await userEvent.keyboard("gh");
    f.pause(800);
    await userEvent.keyboard("ij");
    expect(body()).toBe(cell("Lefteghij"));
    for (const text of ["Leftegh", "Lefte", "Leftef", "Leftabcd", "Leftab", "Left"]) {
      await undo();
      expect(body()).toBe(cell(text));
    }
    expect(f.paper.canUndo).toBe(false);
  });

  it("in the next cell and in the next list item", async () => {
    for (const [body, first, second] of [
      [table, "Left", "Right"],
      ["\\begin{itemize}\n\\item One\n\\item Two\n\\end{itemize}", "One", "Two"],
    ] as const) {
      using f = mounted(body);
      const original = f.source();
      await f.caretIn(first, 0);
      await userEvent.keyboard("ab");
      await f.caretIn(second, 0);
      await userEvent.keyboard("cd");
      await undo();
      expect(f.source()).toBe(original.replace(first, "ab" + first));
      await undo();
      expect(f.source()).toBe(original);
    }
  });
});

it("reads only the blocks around the caret while typing in a long document", async () => {
  using f = mounted(table + "\n\n" + "Body paragraph with words.\n\n".repeat(1500));
  await f.caretIn("Left", 4);
  await userEvent.keyboard("a");
  f.reads.clear();
  await userEvent.keyboard("bcdefgh");
  expect(f.source()).toContain("Leftabcdefgh");
  expect(Math.max(...f.reads)).toBeLessThan(60);
  // Typing delays the background row measurement but cannot hold it off: a key
  // 240 ms after the last batch lets it run to the end of the document. The time
  // passes inside the key's own event, so no frame can run before the key.
  f.host.addEventListener("beforeinput", () => f.pause(240), { capture: true, once: true });
  await userEvent.keyboard("i");
  await vi.waitFor(() => expect(f.reads).toContain(f.paper.length - 1), { timeout: 20_000 });
});

it("undoes one typed run in an included file and leaves its parent alone", async () => {
  const chapter =
    "\\begin{itemize}\r\n\\item Alpha beta $x$.\r\n\\item Second\r\n\\end{itemize}\r\n";
  using project = multiOwnerFixture(undefined, chapter);
  const old = project.read().editorSnapshot;
  const session = createInkSession(compileScientex(old.source, 0, old.setupSource), old, {
    read: project.read,
    write: project.write,
    reveal: () => {},
  });
  using f = mounted("", { paper: session.paper, source: () => session.current().source });
  const files = () => [
    project.root.getSnapshot().draftSource,
    project.chapter.getSnapshot().draftSource,
  ];
  const original = files();
  const [parent] = original;
  await f.caretIn("Start.", 5);
  await userEvent.keyboard("ed");
  const started = parent!.replace("Start.", "Started.");
  await f.caretIn("Alpha beta", 5);
  await userEvent.keyboard(hebrew);
  const typed = chapter.replace("Alpha", "Alpha" + hebrew);
  expect(files()).toEqual([started, typed]);
  await undo();
  expect(files()).toEqual([started, chapter]);
  await undo();
  expect(files()).toEqual(original);
  await redo();
  await redo();
  expect(files()).toEqual([started, typed]);
});
