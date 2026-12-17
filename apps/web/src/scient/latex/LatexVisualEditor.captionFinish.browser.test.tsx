import "../../index.css";
import "./scient-latex.css";
import { describe, expect, it, vi } from "vite-plus/test";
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
describe.each([
  [
    "Figure caption",
    "Radial velocities.",
    document_(
      "\\begin{figure}\n\\includegraphics{slice.pdf}\n\\caption{Radial velocities.}\n\\end{figure}",
    ),
  ],
  [
    "Table caption",
    "Signal",
    document_(
      "\\begin{table}\n\\caption{Signal}\n\\begin{tabular}{l}\nAlpha \\\\\n\\end{tabular}\n\\end{table}",
    ),
  ],
] as const)("%s finished in the same task", (label, caption, source) => {
  const finished = source.replace(caption, `${caption}ねこ`);

  it.each([
    ["typed", typing("ねこ")],
    ["composed", composing("ねこ")],
  ] as const)("%s text is source at once", async (_input, input) => {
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
