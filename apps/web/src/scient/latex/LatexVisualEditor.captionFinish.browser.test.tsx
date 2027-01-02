import "../../index.css";
import "./scient-latex.css";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { mountVisual } from "./latexVisualBrowser.testkit";
import { stubLatexReadingFonts } from "./latexVisualTestOwner";
import { act } from "../../../test/render";
import { UNDO, batch, composing, press, typing } from "./latexCdpInput.testkit";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const REDO = "{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}";

const document_ = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

const open = async (name: string, source: string, label: string, caret: number) => {
  const visual = await mountVisual(name, source, { captureFinish: true });
  const field = visual.container.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${label}"]`,
  )!;
  field.focus();
  field.setSelectionRange(caret, caret);
  return { visual, field };
};

// Build and Save finish input in the task that prepares the document.
it.each([
  [
    "Figure caption",
    "typed",
    typing("ねこ"),
    "Radial velocities.",
    document_(
      "\\begin{figure}\n\\includegraphics{slice.pdf}\n\\caption{Radial velocities.}\n\\end{figure}",
    ),
  ],
  [
    "Table caption",
    "composed",
    composing("ねこ"),
    "Signal",
    document_(
      "\\begin{table}\n\\caption{Signal}\n\\begin{tabular}{l}\nAlpha \\\\\n\\end{tabular}\n\\end{table}",
    ),
  ],
] as const)(
  "%s finished in the same task: %s text is source at once",
  async (label, _input, input, caption, source) => {
    const finished = source.replace(caption, `${caption}ねこ`);
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const { visual, field } = await open(`caption-finish-${label}`, source, label, caption.length);
    await using _visual = visual;
    if (input[0]!.method === "Input.imeSetComposition") {
      await batch(input.slice(0, 1));
      await expect.poll(() => field.value).toBe(`${caption}ねこ`);
      // An open composition is not finished input, and is kept.
      expect(visual.finishEditing!()).toBe(false);
      expect(visual.source).toBe(source);
      expect(field.value).toBe(`${caption}ねこ`);
      await batch(input.slice(1));
    } else await batch(input);
    await expect.poll(() => field.value).toBe(`${caption}ねこ`);
    expect(visual.finishEditing!()).toBe(true);
    expect(visual.source).toBe(finished);
    await expect.poll(() => field.hasAttribute("data-local-draft")).toBe(false);
    expect(field.value).toBe(`${caption}ねこ`);
    expect(visual.finishEditing!()).toBe(true);
  },
);

// A blank line ends \caption's argument in the build. One line break is a space there.
it("a second Enter in a caption is refused, and the text typed after it is kept", async () => {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  const source = document_(
    "\\begin{table}\n\\caption{Signal}\n\\begin{tabular}{l}\nAlpha \\\\\n\\end{tabular}\n\\end{table}",
  );
  const { visual, field } = await open("caption-enter", source, "Table caption", 3);
  await using _visual = visual;
  await userEvent.keyboard("{Enter}{Enter}");
  await expect
    .poll(() => visual.container.textContent)
    .toContain("This edit is unavailable in Visual");
  // The first break is then published. The notice stays.
  await expect.poll(() => visual.source).toBe(source.replace("Signal", "Sig\nnal"));
  expect(visual.container.textContent).toContain("This edit is unavailable in Visual");
  await userEvent.keyboard("Z");
  await expect.poll(() => visual.source).toBe(source.replace("Signal", "Sig\nZnal"));
  expect(field.value).toBe("Sig\nZnal");
  // Pasted text holding a blank line would end the argument too.
  const copied = document.body.appendChild(document.createElement("textarea"));
  using _copied = { [Symbol.dispose]: () => copied.remove() };
  copied.value = "one\n\ntwo";
  copied.select();
  await userEvent.copy();
  field.focus();
  await userEvent.paste();
  await expect
    .poll(() => visual.container.textContent)
    .toContain("This edit is unavailable in Visual");
  expect(field.value).toBe("Sig\nZnal");
  // So would taking out the only word between two line ends, however it goes.
  field.setSelectionRange(5, 5);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => visual.source).toBe(source.replace("Signal", "Sig\nZ\nnal"));
  const composition = (text: string) => ({
    method: "Input.imeSetComposition" as const,
    event: { text, selectionStart: text.length, selectionEnd: text.length },
  });
  for (const remove of [
    () => userEvent.keyboard("{Delete}"),
    () => userEvent.cut(),
    () => batch([composition("x"), composition("")]),
  ]) {
    field.setSelectionRange(4, 5);
    await remove();
    expect(field.value).toBe("Sig\nZ\nnal");
  }
  field.setSelectionRange(5, 5);
  await userEvent.keyboard("Y");
  await expect.poll(() => visual.source).toBe(source.replace("Signal", "Sig\nZY\nnal"));
});

it("a composition refused right after typing keeps its notice", async () => {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  const source = document_(
    "\\begin{table}\n\\caption{Signal}\n\\begin{tabular}{l}\nAlpha \\\\\n\\end{tabular}\n\\end{table}",
  );
  const { visual, field } = await open("caption-compose", source, "Table caption", 3);
  await using _visual = visual;
  await batch([{ method: "Input.insertText", event: { text: "\nZ\n" } }]);
  field.setSelectionRange(4, 5);
  const composition = (text: string) => ({
    method: "Input.imeSetComposition" as const,
    event: { text, selectionStart: text.length, selectionEnd: text.length },
  });
  await batch([composition("x"), composition("")]);
  await expect.poll(() => visual.source).toBe(source.replace("Signal", "Sig\nZ\nnal"));
  expect(field.value).toBe("Sig\nZ\nnal");
  // Nothing is left to publish, so nothing takes the notice away.
  await expect.poll(() => field.hasAttribute("data-local-draft")).toBe(false);
  expect(visual.container.textContent).toContain("This edit is unavailable in Visual");
  await batch(UNDO);
  await expect.poll(() => visual.source).toBe(source);
  await userEvent.keyboard(REDO);
  await expect.poll(() => visual.source).toBe(source.replace("Signal", "Sig\nZ\nnal"));
});

// The title a document does not declare yet is published only when its field is left, so until
// then its text has no document step to undo: its history is the browser's.
describe("the history of a field saved on leaving it", () => {
  const SOURCE =
    "\\documentclass{article}\n\\author{Ada}\n\\begin{document}\n\\maketitle\nText.\n\\end{document}\n";
  const TEXT = "One\nY\nZ\nthe two";
  const insert = (text: string) => batch([{ method: "Input.insertText", event: { text } }]);
  const compose = (text: string) => ({
    method: "Input.imeSetComposition" as const,
    event: { text, selectionStart: text.length, selectionEnd: text.length },
  });
  /** Each leaves a blank line in place of the selected lines. */
  const REFUSED = {
    deleted: () => userEvent.keyboard("{Delete}"),
    cut: () => userEvent.cut(),
    // A space alone still leaves a blank line.
    pasted: async (field: HTMLTextAreaElement) => {
      // Copied from the field itself: leaving it would publish the title.
      const space = field.value.indexOf(" ");
      field.setSelectionRange(space, space + 1);
      await userEvent.copy();
      field.setSelectionRange(4, 7);
      await userEvent.paste();
    },
    composed: () => batch([compose("x"), compose("")]),
  };
  type Step = "undo" | "redo";
  const HISTORY = {
    "the shortcut": (step: Step) => (step === "undo" ? batch(UNDO) : userEvent.keyboard(REDO)),
    // As the Edit menu sends it, with no shortcut for the field to see.
    "the browser's command": (step: Step) => batch(press("F13", "F13", 124, { commands: [step] })),
  };
  const openTitle = async (name: string) => {
    const opened = await open(`title-${name}`, SOURCE, "Document title", 0);
    await insert(TEXT);
    expect(opened.field.value).toBe(TEXT);
    return opened;
  };
  const refuse = async (
    { visual, field }: Awaited<ReturnType<typeof open>>,
    how: keyof typeof REFUSED,
  ) => {
    const before = field.value;
    field.setSelectionRange(4, 7);
    await REFUSED[how](field);
    await expect
      .poll(() => visual.container.textContent)
      .toContain("This edit is unavailable in Visual");
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual([before, 4, 7]);
  };

  /** What the field shows after every Undo and Redo of two edits, one before and one after. */
  async function steps(how: keyof typeof REFUSED | null, by: keyof typeof HISTORY) {
    const opened = await openTitle(`${how}-${by}`);
    const { visual, field } = opened;
    await using _visual = visual;
    await userEvent.keyboard("ab");
    if (how) await refuse(opened, how);
    field.setSelectionRange(5, 5);
    await userEvent.keyboard("q");
    expect(field.value).toBe("One\nYq\nZ\nthe twoab");
    const seen: string[] = [];
    for (const step of ["undo", "undo", "undo", "undo", "redo", "redo", "redo", "redo"] as const) {
      await HISTORY[by](step);
      seen.push(`${step} ${JSON.stringify(field.value)} ${field.selectionStart}`);
    }
    await HISTORY[by]("undo");
    const left = field.value;
    expect(visual.source).toBe(SOURCE);
    await act(() => field.blur());
    await expect.poll(() => visual.source).toContain("\\title{");
    return { seen, left, source: visual.source };
  }

  it.each(Object.keys(HISTORY) as (keyof typeof HISTORY)[])(
    "a refused edit changes nothing about Undo and Redo by %s",
    async (by) => {
      using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
      const plain = await steps(null, by);
      expect(plain.seen).toContain(`undo "" 0`);
      expect(plain.seen.at(-1)).toContain(JSON.stringify("One\nYq\nZ\nthe twoab"));
      expect(plain.source).toContain("\\title{One\\\\\nY\\\\\nZ\\\\\nthe twoab}");
      for (const how of Object.keys(REFUSED) as (keyof typeof REFUSED)[])
        expect(await steps(how, by), how).toEqual(plain);
    },
  );

  it("Redo brings back a text undone to nothing", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const opened = await openTitle("empty");
    await using _visual = opened.visual;
    await refuse(opened, "deleted");
    await batch(UNDO);
    expect(opened.field.value).toBe("");
    await userEvent.keyboard(REDO);
    expect(opened.field.value).toBe(TEXT);
    // With nothing more to redo, the refused edit does not show and the caret stays.
    opened.field.setSelectionRange(1, 2);
    await userEvent.keyboard(REDO);
    expect(opened.field.value).toBe(TEXT);
    expect([opened.field.selectionStart, opened.field.selectionEnd]).toEqual([1, 2]);
  });

  it("a field left while a refused edit is handled does not publish its blank line", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const { visual, field } = await openTitle("left");
    await using _visual = visual;
    field.setSelectionRange(4, 7);
    window.addEventListener("input", () => field.blur(), { capture: true, once: true });
    await userEvent.keyboard("{Delete}");
    await expect.poll(() => visual.source).toContain("\\title{");
    expect(visual.source).toContain("\\title{One\\\\\nY\\\\\nZ\\\\\nthe two}");
  });

  it("Undo leaves the caret where the text was", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const opened = await openTitle("caret");
    await using _visual = opened.visual;
    await refuse(opened, "deleted");
    opened.field.setSelectionRange(TEXT.length, TEXT.length);
    await insert("oo");
    await batch(UNDO);
    expect(opened.field.value).toBe(TEXT);
    await userEvent.keyboard("x");
    expect(opened.field.value).toBe(`${TEXT}x`);
  });

  it("an edit refused within a burst of typing leaves the text before the burst to Undo", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const opened = await openTitle("burst");
    await using _visual = opened.visual;
    opened.field.setSelectionRange(4, 7);
    await userEvent.keyboard("vw{Backspace}{Backspace}");
    await expect
      .poll(() => opened.visual.container.textContent)
      .toContain("This edit is unavailable in Visual");
    expect(opened.field.value).toBe("One\nv\nthe two");
    for (let count = 0; count < 5 && opened.field.value !== TEXT; count += 1) {
      const shown = opened.field.value;
      await batch(UNDO);
      expect(opened.field.value).not.toBe(shown);
      expect(opened.field.value).not.toBe("One\n\nthe two");
    }
    expect(opened.field.value).toBe(TEXT);
    for (let count = 0; count < 5; count += 1) await userEvent.keyboard(REDO);
    expect(opened.field.value).toBe("One\nv\nthe two");
  });

  it("a cancelled composition is no step that Redo could lose text to", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const opened = await openTitle("cancelled");
    await using _visual = opened.visual;
    await refuse(opened, "cut");
    opened.field.setSelectionRange(TEXT.length, TEXT.length);
    await userEvent.keyboard("a");
    await batch([compose("b"), compose("")]);
    await userEvent.keyboard("b");
    expect(opened.field.value).toBe(`${TEXT}ab`);
    for (let count = 0; count < 2; count += 1) await batch(UNDO);
    for (let count = 0; count < 3; count += 1) await userEvent.keyboard(REDO);
    expect(opened.field.value).toBe(`${TEXT}ab`);
  });
});

it("text the editor did not take stays unfinished", async () => {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  const source = document_("Run \\verb|ls| now.");
  const label = "Inline literal text";
  const { visual, field } = await open("caption-finish-literal", source, label, 2);
  await using _visual = visual;
  // A literal cannot hold a line break: its handler writes nothing.
  await batch([{ method: "Input.insertText", event: { text: "\n-a" } }]);
  await expect.poll(() => field.value).toBe("ls\n-a");
  expect(visual.finishEditing!()).toBe(false);
  expect(visual.source).toBe(source);
  expect(field.value).toBe("ls\n-a");
});
