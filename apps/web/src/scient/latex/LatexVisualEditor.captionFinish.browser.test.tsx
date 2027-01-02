import "../../index.css";
import "./scient-latex.css";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { mountVisual } from "./latexVisualBrowser.testkit";
import { stubLatexReadingFonts } from "./latexVisualTestOwner";
import { batch, composing, typing } from "./latexCdpInput.testkit";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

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
