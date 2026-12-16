import type { ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { expect, it, vi } from "vite-plus/test";
import { randomUUID } from "~/lib/utils";
import { commands, page, userEvent } from "vitest/browser";
import { DOMParser as ProseMirrorDOMParser, DOMSerializer, Fragment } from "@tiptap/pm/model";
vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
import { mountVisual, type MountedVisual } from "./latexVisualBrowser.testkit";
import { LATEX_WRAPPER_MARK_NAMES } from "./latexBeamer";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import "~/index.css";
import "./scient-latex.css";

function mount(input: string) {
  return mountVisual(`beamer-slides-review-${randomUUID()}`, input, {
    viewport: [1300, 1750],
    width: 1100,
    height: 1700,
    captureFinish: true,
    renderEmptyFirst: true,
  });
}

const deck = String.raw`\documentclass[aspectratio=169]{beamer}
\title{Visual decks}
\author{Ada}
\begin{document}
\begin{frame}{First idea}{Why it matters}
Plain text with \alert{an alert}.
\begin{itemize}
\item<1-> One
\item<2-> Two
\end{itemize}
\pause
Final line.
\end{frame}

\begin{frame}
\frametitle{Second idea}
\begin{columns}
\begin{column}{0.5\textwidth}
\begin{block}{Claim}
Body of block.
\end{block}
\end{column}
\begin{column}{0.5\textwidth}
\begin{alertblock}{Caveat}
\only<2>{Shown later.}
\end{alertblock}
\end{column}
\end{columns}
\note{Say this slowly.}
\end{frame}
\end{document}
`;

function textblockEnd(editor: Editor, text: string): number {
  let at = -1;
  editor.state.doc.descendants((node, position) => {
    if (at < 0 && node.isTextblock && node.textContent.trim() === text)
      at = position + node.nodeSize - 1;
    return at < 0;
  });
  expect(at).toBeGreaterThan(0);
  return at;
}

it("shows frames as slide cards with editable titles and moves between them by keyboard", async () => {
  await using visual = await mount(deck);
  const { editor } = visual;

  const slides = [...visual.container.querySelectorAll<HTMLElement>(".scient-latex-slide")];
  expect(slides).toHaveLength(2);
  expect(visual.container.querySelector(".node-latexRawBlock")).toBeNull();
  const card = slides[0]!.getBoundingClientRect();
  expect(card.width / card.height).toBeCloseTo(16 / 9, 1);
  const titles = slides.map((slide) =>
    slide.querySelector<HTMLElement>('.scient-latex-slide-title[data-role="title"]'),
  );
  expect(titles.map((title) => title?.textContent)).toEqual(["First idea", "Second idea"]);
  expect(titles[0]!.closest("[contenteditable=false]")).toBeNull();
  expect(slides[1]!.querySelectorAll(".scient-latex-slide-block")).toHaveLength(2);
  expect(slides[1]!.querySelector('[data-latex-beamer="only"]')?.textContent).toBe("Shown later.");
  expect(slides[0]!.querySelector('[data-latex-beamer="alert"]')?.textContent).toBe("an alert");

  const directory = import.meta.env.VITE_SCIENT_LATEX_SLIDES_SCREENSHOTS;
  if (directory) {
    await page.screenshot({ path: `${directory}/slides-light.png` });
    document.documentElement.classList.add("dark");
    try {
      await page.screenshot({ path: `${directory}/slides-dark.png` });
    } finally {
      document.documentElement.classList.remove("dark");
    }
  }

  const titleEnd = textblockEnd(editor, "First idea");
  editor.commands.focus(titleEnd);
  expect(visual.container.querySelector(".sr-only[role=status]")?.textContent).toContain(
    "Slide title",
  );
  editor.view.dispatch(editor.state.tr.insertText(" now", titleEnd));
  await expect
    .poll(() => visual.source)
    .toContain(String.raw`\begin{frame}{First idea now}{Why it matters}`);
  expect(visual.source).toBe(deck.replace("{First idea}", "{First idea now}"));

  editor.commands.focus(textblockEnd(editor, "Final line."));
  await userEvent.keyboard("{ArrowDown}");
  // Between two frames the caret first stops in the gap, where a section may go.
  await expect.poll(() => editor.state.selection.toJSON().type).toBe("gapcursor");
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => editor.state.selection.$from.parent.textContent).toBe("Second idea");
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => editor.state.selection.toJSON().type).toBe("gapcursor");
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => editor.state.selection.$from.parent.textContent).toBe(" Final line.");
});

/** The document range of `text` inside the first textblock whose text contains it. */
function textRange(editor: Editor, text: string, occurrence = 0): { from: number; to: number } {
  let range: { from: number; to: number } | null = null;
  editor.state.doc.descendants((node, position) => {
    if (range || !node.isTextblock) return !range;
    const offsets: number[] = [];
    let value = "";
    node.forEach((child, offset) => {
      const part = child.isText ? child.text! : "\uFFFC";
      for (let index = 0; index < part.length; index++) offsets.push(position + 1 + offset + index);
      value += part;
    });
    let at = value.indexOf(text);
    for (let n = 0; at >= 0 && n < occurrence; n++) at = value.indexOf(text, at + text.length);
    if (at >= 0) range = { from: offsets[at]!, to: offsets[at + text.length - 1]! + 1 };
    return false;
  });
  expect(range).not.toBeNull();
  return range!;
}

const overlayDeck = (body: string) =>
  `\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}{T}\n${body}\n\\end{frame}\n\\end{document}\n`;

const overlayInput = overlayDeck(
  "Before   \\only<2>{AB}  after.\n\nA \\pause B \\only<2>{XYZ} tail",
);

/** Visual's existing messages when it does not save an edit. */
const REFUSED =
  /Your LaTeX was not changed|could not yet be synchronized to LaTeX|Visual could not synchronize it yet|This edit is unavailable in Visual/u;

/** Runs `refused` on `input` and shows that Visual says so and leaves the source unchanged. */
async function refusesEdit(input: string, refused: (editor: Editor) => Promise<void>) {
  await using visual = await mount(input);
  const { editor } = visual;
  await refused(editor);
  await expect.poll(() => visual.container.textContent ?? "").toMatch(REFUSED);
  expect(visual.source).toBe(input);
  // Refusal leaves no draft, even if the edit first appeared as deferred typing.
  await expect.poll(() => showsSource(visual)).toBe(true);
  expect(visual.finishEditing?.()).toBe(true);
}

/** Whether the editor shows what the source holds, and nothing it could not save. */
function showsSource(visual: MountedVisual) {
  const { editor } = visual;
  const shown = editor.schema.nodeFromJSON(projectLatexVisualDocument(visual.source).content);
  return editor.state.doc.eq(shown);
}
const refusesOverlayEdit = (refused: (editor: Editor) => Promise<void>) =>
  refusesEdit(overlayInput, refused);

/** Tiptap focuses on the next frame; a key sent before then goes to the page. */
async function press(editor: Editor, keys: string) {
  await expect.poll(() => editor.view.hasFocus()).toBe(true);
  await userEvent.keyboard(keys);
}

it("replaces a selected wrapper and its leading text, but refuses to take a pause with it", async () => {
  await refusesOverlayEdit(async (editor) => {
    await select(editor, textRange(editor, "\uFFFC B XYZ"));
    await press(editor, "X");
  });
  await using visual = await mount(overlayInput);
  const { editor } = visual;
  await select(editor, textRange(editor, "Before AB"));
  await press(editor, "X");
  await expect.poll(() => visual.source).toBe(overlayInput.replace("Before   \\only<2>{AB}", "X"));
});

it("refuses Enter inside a wrapper, which would write it twice", () =>
  refusesOverlayEdit(async (editor) => {
    editor
      .chain()
      .focus()
      .setTextSelection(textRange(editor, "XYZ").from + 1)
      .run();
    await press(editor, "{Enter}");
  }));

it("bolds across a wrapper by replacing only the selected text and its command", async () => {
  await using visual = await mount(overlayInput);
  const { editor } = visual;
  editor.chain().focus().setTextSelection(textRange(editor, "Before AB")).toggleMark("bold").run();
  // `}  after` keeps its two spaces.
  await expect
    .poll(() => visual.source)
    .toBe(
      overlayInput.replace("Before   \\only<2>{AB}", "\\textbf{Before }\\only<2>{\\textbf{AB}}"),
    );
});

it("refuses a copy of a pause", () =>
  refusesOverlayEdit(async (editor) => {
    const pause = textRange(editor, "\uFFFC");
    editor.view.dispatch(
      editor.state.tr.insert(pause.to, editor.state.doc.nodeAt(pause.from)!.copy()),
    );
  }));

it("keeps each item's overlay specification when deleting across items", () =>
  refusesEdit(
    overlayDeck(
      "\\begin{itemize}\n  \\item<1-> First\n  \\item<2-> Second\n  \\item<3-> Last\n\\end{itemize}",
    ),
    async (editor) => {
      editor
        .chain()
        .focus()
        .setTextSelection({
          from: textRange(editor, "First").to,
          to: textRange(editor, "Second").to,
        })
        .run();
      await press(editor, "{Backspace}");
    },
  ));

it("lists in the contents only what the PDF lists", async () => {
  const input = String.raw`\documentclass{beamer}
\begin{document}
\begin{frame}\tableofcontents[hideallsubsections]\end{frame}
\section{Intro}
\subsection{Details}
\begin{frame}First\end{frame}
\section*{Unlisted}
\begin{frame}Last\end{frame}
\end{document}
`;
  await using visual = await mount(input);
  const slide = visual.container.querySelector<HTMLElement>(".scient-latex-slide")!;
  await expect
    .poll(() =>
      [...slide.querySelectorAll(".scient-latex-slide-contents > li")].map((li) => li.textContent),
    )
    .toEqual(["Intro"]);
  expect(slide.textContent).not.toContain("hideallsubsections");
  expect(visual.source).toBe(input);
});

it("shows a title page's source when the body sets its fields", async () => {
  const input = String.raw`\documentclass{beamer}
\title{Real}
\begin{document}
\title{Body}
\begin{frame}\titlepage\end{frame}
\end{document}
`;
  await using visual = await mount(input);
  const piece = visual.container.querySelector<HTMLElement>(
    ".scient-latex-slide .scient-latex-beamer-piece",
  )!;
  await expect.poll(() => piece.textContent).toBe("\\titlepage");
  expect(piece.querySelector(".scient-latex-slide-titlepage")).toBeNull();
});

it("saves typing after a contents or title command in a slide", async () => {
  for (const command of ["\\tableofcontents", "\\maketitle"]) {
    const input = overlayDeck(`${command}\n\nBody`);
    await using visual = await mount(input);
    const { editor } = visual;
    await select(editor, textblockEnd(editor, "Body"));
    await userEvent.keyboard("X");
    await expect.poll(() => visual.source).toBe(input.replace("Body", "BodyX"));
  }
});

// Re-check BD4: equal colour wrappers side by side stay two wrappers.
it("keeps two equal colour wrappers side by side as two", async () => {
  for (const command of ["\\colorbox{red}", "\\textcolor{red}"]) {
    const input = overlayDeck(`${command}{AX}${command}{YB} tail`);
    await using visual = await mount(input);
    const { editor } = visual;
    expect(visual.container.querySelectorAll("[data-latex-color]")).toHaveLength(2);
    const first = textRange(editor, "AXYB").from;
    await select(editor, { from: first, to: first + 1 });
    await userEvent.keyboard("W");
    await expect.poll(() => visual.source).toBe(input.replace("{AX}", "{WX}"));
    await select(editor, { from: first + 2, to: first + 3 });
    await userEvent.keyboard("Z");
    await expect
      .poll(() => visual.source)
      .toBe(input.replace("{AX}", "{WX}").replace("{YB}", "{ZB}"));
  }
});

// Re-check BD8: a replacement wholly inside a wrapper stays inside it, even at its end.
it("keeps typing over a wrapper's last letters inside the wrapper", async () => {
  for (const [wrapper, selected, typed] of [
    ["\\textcolor{red}", "X", "W"],
    ["\\only<2>", "X", "W"],
    ["\\alert", "AX", "W"],
  ] as const) {
    const input = overlayDeck(`A ${wrapper}{AX} tail`);
    await using visual = await mount(input);
    const { editor } = visual;
    const word = textRange(editor, "AX ");
    await select(editor, { from: word.from + 2 - selected.length, to: word.from + 2 });
    await userEvent.keyboard(typed);
    const replaced = input.replace(`{AX}`, `{${"AX".slice(0, 2 - selected.length)}${typed}}`);
    await expect.poll(() => visual.source, { message: wrapper }).toBe(replaced);
    // Typing after the wrapper stays outside it.
    await select(editor, textRange(editor, " tail").from);
    await userEvent.keyboard("Q");
    await expect
      .poll(() => visual.source, { message: wrapper })
      .toBe(replaced.replace("} tail", "}Q tail"));
  }
});

// Typing between two equal colour boxes side by side saves.
it("types between two equal colour boxes side by side", async () => {
  const input = overlayDeck(`A \\colorbox{red}{AX}\\colorbox{red}{YB} tail`);
  await using visual = await mount(input);
  const { editor } = visual;
  await select(editor, textRange(editor, "AX").from + 2);
  await userEvent.keyboard("Q");
  await expect.poll(() => visual.source).toBe(input.replace("{AX}", "{AX}Q"));
});

// Re-check R10: the whole run of typing that replaced a wrapper's text stays in it.
it("keeps a typed word that replaced a wrapper's letter inside the wrapper", async () => {
  for (const [wrapper, other] of [
    ["\\textcolor{red}", ""],
    ["\\colorbox{red}", ""],
    ["\\only<2>", ""],
    ["\\alert", ""],
    ["\\colorbox{red}", "\\colorbox{red}{YB}"],
  ] as const) {
    const input = overlayDeck(`A ${wrapper}{AX}${other} tail`);
    await using visual = await mount(input);
    const { editor } = visual;
    const word = textRange(editor, "AX");
    await select(editor, { from: word.from + 1, to: word.from + 2 });
    await userEvent.keyboard("Word");
    const typed = input.replace("{AX}", "{AWord}");
    await expect.poll(() => visual.source, { message: wrapper + other }).toBe(typed);
    // Once the caret is placed again, typing at the wrapper's end goes after it.
    await select(editor, word.from + 5);
    await userEvent.keyboard("Q");
    await expect
      .poll(() => visual.source, { message: wrapper + other })
      .toBe(typed.replace("{AWord}", "{AWord}Q"));
  }
});

// Re-check R9: plain text pasted over text inside a wrapper stays inside it.
it("pastes plain text over a wrapper's text inside the wrapper", async () => {
  for (const [wrapper, selected] of [
    ["\\colorbox{red}", "AX"],
    ["\\textcolor{red}", "AX"],
    ["\\only<2>", "AX"],
    ["\\alert", "AX"],
    ["\\colorbox{red}", "X"],
  ] as const) {
    const input = overlayDeck(`A ${wrapper}{AX} tail`);
    await using visual = await mount(input);
    const { editor } = visual;
    const word = textRange(editor, "AX");
    await select(editor, { from: word.from + 2 - selected.length, to: word.from + 2 });
    const data = new DataTransfer();
    data.setData("text/plain", "W");
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    await expect
      .poll(() => visual.source, { message: wrapper + selected })
      .toBe(input.replace("{AX}", `{${"AX".slice(0, 2 - selected.length)}W}`));
  }
});

// Re-check R16 as written, and the rule: deleting what stands between two wrappers removes
// only that; both commands stay, equal or not.
it("keeps both wrappers when what stands between them is deleted", async () => {
  for (const [first, second, between] of [
    ["\\colorbox{red}", "\\colorbox{red}", " "],
    ["\\colorbox{red}", "\\colorbox{red}", " and "],
    ["\\textcolor{red}", "\\textcolor{red}", " and "],
    ["\\only<2>", "\\only<2>", " "],
    ["\\alert", "\\alert", " and "],
    ["\\only<2>", "\\only<3>", " "],
  ] as const) {
    const input = overlayDeck(`${first}{AX}${between}${second}{YB} tail`);
    await using visual = await mount(input);
    const { editor } = visual;
    const from = textRange(editor, "AX").from + 2;
    await select(editor, { from, to: from + between.length });
    await userEvent.keyboard("{Backspace}");
    await expect
      .poll(() => visual.source, { message: first + between + second })
      .toBe(input.replace(`{AX}${between}`, "{AX}"));
  }
});

/** A step of keys: one burst, or with each key's save written before the next key. */
type Speed = "burst" | "saves";
const SAVE = "save";
/** A step that pastes `text` as plain text from another app. */
const PASTE = (text: string) => `paste:${text}`;

/** Presses `steps`; `SAVE` waits for the last change's own save, at either speed. */
async function pressKeys(visual: MountedVisual, steps: readonly string[], speed: Speed = "burst") {
  const { editor } = visual;
  let burst = "";
  const settle = async () => {
    if (!burst) return;
    const [before, saved] = [editor.state.doc, visual.source];
    await userEvent.keyboard(burst);
    burst = "";
    // Its save is written once the source holds it.
    if (!editor.state.doc.eq(before))
      await expect.poll(() => visual.source, { timeout: 5000 }).not.toBe(saved);
  };
  for (const step of steps) {
    if (step.startsWith("paste:")) {
      await settle();
      pastePlain(editor, step.slice("paste:".length));
      continue;
    }
    if (step !== SAVE) burst += step;
    if (step === SAVE || speed === "saves") await settle();
  }
  if (burst) await userEvent.keyboard(burst);
}

// Re-check R17 as written, and the rule: typing that replaced a wrapper's text stays in it,
// emptied by the same typing too, until the caret moves, at any typing speed.
// A save forced between these keys passed before the fix too: the table's saved Backspace is
// the case that tells them apart.
it.each(["burst"] as const)(
  "keeps typing in a wrapper whose replacement text was deleted again (%s)",
  async (speed) => {
    for (const wrapper of ["\\colorbox{red}", "\\textcolor{red}", "\\only<2>", "\\alert"]) {
      const input = overlayDeck(`A ${wrapper}{AX} tail`);
      await using visual = await mount(input);
      const { editor } = visual;
      const word = textRange(editor, "AX");
      await select(editor, { from: word.from, to: word.from + 2 });
      await pressKeys(visual, ["W", "{Backspace}", "Z"], speed);
      await expect
        .poll(() => visual.source, { message: wrapper })
        .toBe(input.replace("{AX}", "{Z}"));
    }
  },
);

// Re-check R25-R28 and R40: a wrapper is a place, and stays one while it is empty. Typing or
// pasting over a selection is that selection deleted, then the text entered. The fixtures
// space their text as authors do, and every case compares the whole source.
const TABLE_WRAPPERS = [
  "\\colorbox{red}",
  "\\colorbox {red}  ",
  "\\textcolor{red}",
  "\\only<+->",
  "\\uncover<+->",
  "\\alert",
];
const TABLE_PLACES = {
  inline: (wrapper: string) => `A  ${wrapper}{AX}   tail`,
  first: (wrapper: string) => `A ${wrapper}{AX}${wrapper}{YB}  tail`,
  second: (wrapper: string) => `A ${wrapper}{YB}${wrapper}{AX}  tail`,
  alone: (wrapper: string) => `First\n\n${wrapper}{AX}\n\n\nLast`,
};
type Place = keyof typeof TABLE_PLACES;
const TABLE_CASES = TABLE_WRAPPERS.flatMap((wrapper) =>
  Object.keys(TABLE_PLACES).map((place) => [wrapper, place as Place] as const),
);
/** Each action: what it selects around `AX`, its steps, and the target's saved replacement. */
const TABLE_ACTIONS = {
  "type over all": { keys: ["Z"], saved: (w: string) => `${w}{Z}` },
  "paste over all": { keys: [PASTE("Z")], saved: (w: string) => `${w}{Z}` },
  "Backspace then type": { keys: ["{Backspace}", "Z"], saved: (w: string) => `${w}{Z}` },
  "Backspace then paste": { keys: ["{Backspace}", PASTE("Z")], saved: (w: string) => `${w}{Z}` },
  "Backspace saved, then type": {
    keys: ["{Backspace}", SAVE, "Z"],
    saved: (w: string) => `${w}{Z}`,
  },
  // Alone in its paragraph too, exactly its command goes; the paragraph gaps stay.
  "Backspace then move away": { keys: ["{Backspace}", "{ArrowRight}"], saved: () => "" },
} as const;

it.each(TABLE_CASES)("keeps %s %s a place while it is empty", async (wrapper, place) => {
  for (const [name, action] of Object.entries(TABLE_ACTIONS)) {
    const input = overlayDeck(TABLE_PLACES[place](wrapper));
    await using visual = await mount(input);
    const { editor } = visual;
    await select(editor, textRange(editor, "AX"));
    await pressKeys(visual, action.keys);
    await expect
      .poll(() => visual.source, { message: name })
      .toBe(input.replace(`${wrapper}{AX}`, action.saved(wrapper)));
  }
});

/** The whole saved body after `Z` replaced one letter outside the wrapper and one inside. */
const EDGE_SAVED: Record<Place, Record<"left" | "right", (w: string) => string>> = {
  inline: { left: (w) => `AZ${w}{X}   tail`, right: (w) => `A  ${w}{A}Ztail` },
  first: { left: (w) => `AZ${w}{X}${w}{YB}  tail`, right: (w) => `A ${w}{A}Z${w}{B}  tail` },
  second: { left: (w) => `A ${w}{Y}Z${w}{X}  tail`, right: (w) => `A ${w}{YB}${w}{A}Ztail` },
  alone: { left: (w) => `FirsZ${w}{X}\n\n\nLast`, right: (w) => `First\n\n${w}{A}Zast` },
};

// Typing or pasting over a selection that crosses one edge of a wrapper: the wrapper keeps the
// rest of its text, and the text goes where it goes after Backspace on that selection.
it.each(TABLE_CASES)("types over a selection across an edge of %s %s", async (wrapper, place) => {
  const input = overlayDeck(TABLE_PLACES[place](wrapper));
  for (const edge of ["left", "right"] as const)
    for (const keys of [["Z"], [PASTE("Z")], ["{Backspace}", "Z"], ["{Backspace}", SAVE, "Z"]]) {
      await using visual = await mount(input);
      const { editor } = visual;
      const word = textRange(editor, "AX");
      // One letter outside the wrapper and one inside: across a paragraph's end when alone.
      const outside = place === "alone" ? 3 : 1;
      await select(
        editor,
        edge === "left"
          ? { from: word.from - outside, to: word.from + 1 }
          : { from: word.from + 1, to: word.to + outside },
      );
      await pressKeys(visual, keys);
      await expect
        .poll(() => visual.source, { message: `${edge} ${keys.join("")}` })
        .toBe(overlayDeck(EDGE_SAVED[place][edge](wrapper)));
    }
});

// Re-check R31, the list writer's: an item's overlay stays when a wrapper in it is retyped.
it("keeps an item's overlay when a wrapper in it is retyped", async () => {
  const input = overlayDeck(
    "\\begin{itemize}\n\\item<2->[Name] A \\only<+->{AX} tail\n\\end{itemize}",
  );
  await using visual = await mount(input);
  const { editor } = visual;
  await select(editor, textRange(editor, "AX"));
  await pressKeys(visual, ["{Backspace}", "Z"]);
  await expect.poll(() => visual.source).toBe(input.replace("{AX}", "{Z}"));
});

// Re-check R25 and R27 as written.
it.each(["burst", "saves"] as const)("keeps an emptied wrapper's identity (%s)", async (speed) => {
  for (const [body, word, keys, expected] of [
    [
      "\\only<+->{AX}\\only<+->{YB}",
      "AX",
      ["W", "{Backspace}", "Z"],
      "\\only<+->{Z}\\only<+->{YB}",
    ],
    ["A \\only<2>{High} B", "High", ["{Backspace}", SAVE, "N", "e", "w"], "A \\only<2>{New} B"],
  ] as const) {
    const input = overlayDeck(body);
    await using visual = await mount(input);
    const { editor } = visual;
    await select(editor, textRange(editor, word));
    await pressKeys(visual, keys, speed);
    await expect.poll(() => visual.source, { message: body }).toBe(overlayDeck(expected));
  }
});

// Re-check R31 as written: refilling a wrapper in an item keeps the item's whole opening.
it.each(["burst", "saves"] as const)(
  "keeps an item's overlay when its emptied wrapper is refilled (%s)",
  async (speed) => {
    for (const opener of ["\\item<2->[Name]", "\\item<2->"])
      for (const wrapper of ["\\only<+->", "\\colorbox{red}"]) {
        const input = overlayDeck(
          `\\begin{itemize}\n${opener} A ${wrapper}{AX} tail % KEEP\n\\item Next\n\\end{itemize}`,
        );
        await using visual = await mount(input);
        const { editor } = visual;
        await select(editor, textRange(editor, "AX"));
        await pressKeys(visual, ["{Backspace}", "Z"], speed);
        await expect
          .poll(() => visual.source, { message: opener + wrapper })
          .toBe(input.replace("{AX}", "{Z}"));
      }
  },
);

// Re-check R26 as written.
it("types over a selection across a wrapper's right edge where Backspace leaves the key", async () => {
  for (const wrapper of ["\\colorbox{red}", "\\only<2>"]) {
    const input = overlayDeck(`Before ${wrapper}{High} after`);
    await using visual = await mount(input);
    const { editor } = visual;
    const word = textRange(editor, "h a");
    await select(editor, { from: word.from, to: word.from + 2 });
    await userEvent.keyboard("W");
    await expect
      .poll(() => visual.source, { message: wrapper })
      .toBe(overlayDeck(`Before ${wrapper}{Hig}Wafter`));
  }
});

// The word deletion key of the platform the test runs on: Option on macOS, Control elsewhere.
const WORD_KEY = /Mac/u.test(navigator.platform) ? "Alt" : "Control";

// A word deletion, either way, or a cut that empties a wrapper leaves its piece as Backspace
// does. The deletion is known by what it does, so each platform's own key is pressed.
it.each(["burst", "saves"] as const)(
  "keeps a wrapper a word deletion or a cut emptied (%s)",
  async (speed) => {
    for (const wrapper of ["\\colorbox{red}", "\\only<+->"])
      for (const [name, keys] of [
        ["word", `{${WORD_KEY}>}{Backspace}{/${WORD_KEY}}`],
        ["word forward", `{${WORD_KEY}>}{Delete}{/${WORD_KEY}}`],
        ["cut", "{ControlOrMeta>}x{/ControlOrMeta}"],
      ] as const) {
        const input = overlayDeck(`A ${wrapper}{AX} tail`);
        await using visual = await mount(input);
        const { editor } = visual;
        const word = textRange(editor, "AX");
        await select(editor, name === "cut" ? word : name === "word" ? word.to : word.from);
        await pressKeys(visual, [keys, "Z"], speed);
        await expect
          .poll(() => visual.source, { message: wrapper + name })
          .toBe(input.replace("{AX}", "{Z}"));
      }
  },
);

// An empty wrapper in the source prints or counts: it opens as a locked piece showing its
// source, writes back unchanged, and is selected and removed like every locked piece.
it("shows an empty wrapper as a piece and removes it like one", async () => {
  for (const wrapper of ["\\colorbox{red}{}", "\\only<+->{}"]) {
    const input = overlayDeck(`A${wrapper}B`);
    await using visual = await mount(input);
    const { editor } = visual;
    const chip = visual.container.querySelector("[data-source-piece-chip]");
    expect(chip?.textContent, wrapper).toContain(wrapper);
    const piece = textRange(editor, "A\uFFFCB");
    await select(editor, piece.to - 1);
    await userEvent.keyboard("{Backspace}");
    expect(editor.state.selection.toJSON().type, wrapper).toBe("node");
    expect(visual.source, wrapper).toBe(input);
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => visual.source, { message: wrapper }).toBe(overlayDeck("AB"));
  }
});

// Re-check R18 as written, and the rule: a trailing line ending of pasted text is not content;
// a line break inside it, which would split the wrapper, is refused.
it("pastes text with a line ending inside the wrapper or refuses it", async () => {
  for (const [wrapper, selected, pasted, saved] of [
    ["\\colorbox{red}", "AX", "Word\n", "{Word}"],
    ["\\colorbox{red}", "X", "Word\r\n", "{AWord}"],
    ["\\only<2>", "AX", "Word\n", "{Word}"],
    ["\\textcolor{red}", "AX", "Wo\nrd", null],
    ["\\only<2>", "AX", "Wo\nrd\n", null],
  ] as const) {
    const input = overlayDeck(`A ${wrapper}{AX} tail`);
    await using visual = await mount(input);
    const { editor } = visual;
    const word = textRange(editor, "AX");
    await select(editor, { from: word.from + 2 - selected.length, to: word.from + 2 });
    const before = editor.state.doc;
    const data = new DataTransfer();
    data.setData("text/plain", pasted);
    const event = new ClipboardEvent("paste", {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(event);
    if (saved === null) {
      expect(event.defaultPrevented).toBe(true);
      expect(editor.state.doc.eq(before)).toBe(true);
      expect(visual.source).toBe(input);
      await expect.poll(() => visual.container.textContent ?? "").toMatch(REFUSED);
      expect(visual.finishEditing?.()).toBe(true);
      continue;
    }
    await expect
      .poll(() => visual.source, { message: wrapper + selected })
      .toBe(input.replace("{AX}", saved));
  }
});

// Re-check R22 as written, and the rule: text typed between two wrappers is outside both, at
// that exact place.
it("saves text typed between two wrappers outside both", async () => {
  for (const [first, second, typed] of [
    ["\\only<+->", "\\only<3>", "Q"],
    ["\\only<+->", "\\only<3>", " "],
    ["\\only<2>", "\\only<3>", "Q"],
    ["\\only<2>", "\\only<2>", "Q"],
    ["\\alert", "\\colorbox{red}", "Q"],
  ] as const) {
    const input = overlayDeck(`A ${first}{AX}${second}{YB} tail`);
    await using visual = await mount(input);
    const { editor } = visual;
    await select(editor, textRange(editor, "AX").from + 2);
    await userEvent.keyboard(typed === " " ? "[Space]" : typed);
    await expect
      .poll(() => visual.source, { message: first + second + JSON.stringify(typed) })
      .toBe(input.replace("{AX}", `{AX}${typed}`));
  }
});

const article = (body: string) =>
  `\\documentclass{article}\n\\usepackage{xcolor}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** Pastes plain text from another app at the selection. */
function pastePlain(editor: Editor, text: string) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
  );
}

/** Each way text enters over the selection: a key, an input method and a plain paste. */
const ENTRIES = {
  key: { text: "W", enter: () => userEvent.keyboard("W") },
  composition: { text: "漢", enter: () => commands.composeText(["k", "漢"], "漢") },
  paste: { text: "Word", enter: (editor: Editor) => pastePlain(editor, "Word") },
} as const;

const EDGE_SOURCES = [
  overlayDeck("Before \\colorbox{red}{High} after"),
  overlayDeck("Before \\only<+->{High} after"),
  article("Before \\colorbox{red}{High} after"),
];

// Re-check R32 and R36 as written: text entered over a selection across a wrapper's right edge
// lands where Backspace then the same text puts it, in a frame as in an article.
it("enters text over a selection across a wrapper's edge where Backspace leaves it", async () => {
  for (const input of EDGE_SOURCES)
    for (const [name, entry] of Object.entries(ENTRIES)) {
      await using visual = await mount(input);
      const { editor } = visual;
      const word = textRange(editor, "h a");
      await select(editor, { from: word.from, to: word.from + 2 });
      await entry.enter(editor);
      await expect
        .poll(() => visual.source, { message: name + input })
        .toBe(input.replace(/\{High\} after/u, `{Hig}${entry.text}after`));
    }
});

// Re-check R36 as written: in a wrapper emptied by Backspace, text entered goes in it.
it("enters text into a wrapper Backspace emptied", async () => {
  for (const input of EDGE_SOURCES)
    for (const [name, entry] of Object.entries(ENTRIES)) {
      await using visual = await mount(input);
      const { editor } = visual;
      await select(editor, textRange(editor, "High"));
      await userEvent.keyboard("{Backspace}");
      await entry.enter(editor);
      await expect
        .poll(() => visual.source, { message: name + input })
        .toBe(input.replace("{High}", `{${entry.text}}`));
    }
});

// Re-check R33 as written: an edit across wrappers deletes each wrapper's selected letters
// where they stand. Spacing, line breaks and comments outside them keep their bytes.
it("deletes only the selected letters of each wrapper an edit crosses", async () => {
  for (const [body, selected, keys, saved] of [
    ["\\only<+->{A   aX}\\only<+->{YB   b}", "XY", "W", "\\only<+->{A   a}W\\only<+->{B   b}"],
    [
      "\\only<+->{A\n  aX}\\only<+->{YB\n b}",
      "XY",
      "{Backspace}",
      "\\only<+->{A\n  a}\\only<+->{B\n b}",
    ],
    [
      "\\colorbox {red}  {AX}\\colorbox {red}  {YB}",
      "XY",
      "W",
      "\\colorbox {red}  {A}W\\colorbox {red}  {B}",
    ],
    ["\\only<+->{A% keep\naX} after", "X ", "W", "\\only<+->{A% keep\na}Wafter"],
    [
      "\\only<+->{AX}\n% keep\n\\only<+->{YB}",
      "X Y",
      "{Backspace}",
      "\\only<+->{A}% keep\n\\only<+->{B}",
    ],
    ["\\only{AX}<+->\\only{YB}<+->", "XY", "{Backspace}", "\\only{A}<+->\\only{B}<+->"],
  ] as const) {
    const input = overlayDeck(body);
    await using visual = await mount(input);
    const { editor } = visual;
    await select(editor, textRange(editor, selected));
    await userEvent.keyboard(keys);
    await expect.poll(() => visual.source, { message: body }).toBe(overlayDeck(saved));
    // What the editor shows is what was saved: a refused edit does not stay on screen.
    const shown = editor.state.doc.textContent;
    expect(shown, body).not.toContain(selected.trim());
  }
});

// Re-check R37 as written: a wrapper emptied inside another stays a place, then goes alone.
it("keeps a wrapper emptied inside another, then removes only its command", async () => {
  for (const [input, typed, left] of [
    [
      overlayDeck("A \\only<2>{one \\colorbox{red}{AX} two} end"),
      "A \\only<2>{one \\colorbox{red}{Z} two} end",
      "A \\only<2>{one  two} end",
    ],
    [overlayDeck("A \\only<2>{\\alert{AX}} end"), "A \\only<2>{\\alert{Z}} end", "A  end"],
    [
      article("A \\textcolor{red}{a \\colorbox{blue}{AX} b} end"),
      "A \\textcolor{red}{a \\colorbox{blue}{Z} b} end",
      "A \\textcolor{red}{a  b} end",
    ],
  ] as const)
    for (const [keys, saved] of [
      [["{Backspace}", "Z"], typed],
      [["{Backspace}", "{ArrowRight}"], left],
    ] as const) {
      await using visual = await mount(input);
      const { editor } = visual;
      await select(editor, textRange(editor, "AX"));
      for (const key of keys) await userEvent.keyboard(key);
      await expect
        .poll(() => visual.source, { message: keys.join("") })
        .toBe(input.replace(/A \\[^\n]* end/u, saved));
    }
});

// Re-check R38 as written: an emptied wrapper alone in its paragraph goes when the caret
// leaves it, and one empty in the file goes with Backspace, in a frame as in an article.
it("removes an empty wrapper alone in its paragraph, leaving the paragraph gaps", async () => {
  for (const [make, wrapper] of [
    [overlayDeck, "\\only<2>"],
    [overlayDeck, "\\colorbox{red}"],
    [article, "\\colorbox{red}"],
  ] as const) {
    {
      const input = make(`First\n\n${wrapper}{High}\n\nLast`);
      await using visual = await mount(input);
      const { editor } = visual;
      await select(editor, textRange(editor, "High"));
      await userEvent.keyboard("{Backspace}");
      await userEvent.keyboard("{ArrowUp}");
      await expect.poll(() => visual.source, { message: wrapper }).toBe(make("First\n\n\n\nLast"));
    }
    const input = make(`First\n\n${wrapper}{}\n\nLast`);
    await using visual = await mount(input);
    const { editor } = visual;
    await select(editor, textRange(editor, "\uFFFC").to);
    await userEvent.keyboard("{Backspace}");
    expect(editor.state.selection.toJSON().type, wrapper).toBe("node");
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => visual.source, { message: wrapper }).toBe(make("First\n\n\n\nLast"));
  }
});

it("leaves a temporary wrapper even when the arrow produces no selection change", async () => {
  const input = overlayDeck("Before \\only<2>{High} after");
  await using visual = await mount(input);
  const { editor } = visual;
  await select(editor, textRange(editor, "High"));
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => visual.source).toBe(overlayDeck("Before \\only<2>{} after"));
  // A synthetic key has no native caret motion, as can happen beside the inline
  // placeholder during repagination. The browser still owns normal navigation.
  const arrow = new KeyboardEvent("keydown", {
    key: "ArrowRight",
    bubbles: true,
    cancelable: true,
  });
  editor.view.dom.dispatchEvent(arrow);
  expect(arrow.defaultPrevented).toBe(false);
  await expect.poll(() => visual.source).toBe(overlayDeck("Before  after"));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.poll(() => visual.source).toBe(input);
});

// Re-check R39 as written: the removal on blur is undone with the edit that emptied it.
it("undoes an emptied wrapper's removal on blur with the deletion", async () => {
  const input = overlayDeck("Before \\only<2>{High} after");
  await using visual = await mount(input);
  const { editor } = visual;
  await select(editor, textRange(editor, "High"));
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => visual.source).toBe(overlayDeck("Before \\only<2>{} after"));
  // Undo groups by the time between edits: the blur comes 840 ms later, past its delay.
  vi.setSystemTime(Date.now() + 840);
  try {
    editor.view.dom.blur();
    await expect.poll(() => visual.source).toBe(overlayDeck("Before  after"));
    await select(editor, textRange(editor, "after").to);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => visual.source).toBe(input);
  } finally {
    vi.useRealTimers();
  }
});

/** The three inline fields an edit can be made in, each around `body`, and how to open it. */
const FIELDS = [
  {
    name: "note",
    make: (body: string) => article(`Before\\footnote{${body}} after.`),
    open: async () => {
      // What Insert › Footnote asks a note: open its text field.
      document
        .querySelector("[data-prose-command]")!
        .dispatchEvent(new Event("scient-latex-edit-footnote-text"));
    },
  },
  {
    name: "cell",
    make: (body: string) => article(`\\begin{tabular}{l}\n${body}\n\\end{tabular}`),
    open: async () => {
      await userEvent.click(page.elementLocator(document.querySelector("[data-table-cell]")!));
    },
  },
  {
    name: "caption",
    make: (body: string) =>
      article(`\\begin{figure}\\includegraphics{f}\\caption{${body}}\\end{figure}`).replace(
        "\\usepackage{xcolor}",
        "\\usepackage{xcolor}\n\\usepackage{graphicx}",
      ),
    open: async () => {
      await userEvent.click(page.getByRole("textbox", { name: "Figure caption" }));
    },
  },
] as const;

/** Opens `field` in the mounted document and returns its editor, focused. */
async function openField(editor: Editor, field: (typeof FIELDS)[number]) {
  await field.open();
  await expect
    .poll(() => {
      const active = document.activeElement?.closest(".ProseMirror");
      return !!active && active !== editor.view.dom;
    })
    .toBe(true);
  return (document.activeElement!.closest(".ProseMirror") as HTMLElement & { editor: Editor })
    .editor;
}

// Re-check R35 as written: a field writes the bytes it proved once. Deleting a coloured word
// between runs of spaces leaves both runs.
it("keeps both runs of spaces around a word deleted in a field", async () => {
  const body = "Here   \\textcolor{red}{AX}   tail";
  for (const field of FIELDS) {
    const input = field.make(body);
    await using visual = await mount(input);
    const { editor } = visual;
    const inner = await openField(editor, field);
    inner.chain().focus().setTextSelection(textRange(inner, "AX")).run();
    await userEvent.keyboard("{Backspace}");
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .poll(() => visual.source, { message: field.name })
      .toBe(input.replace(body, "Here      tail"));
  }
});

// Re-check R45 as written: a field edit is written where the field's transaction made it, as a
// document edit is. Repeated text and repeated wrappers keep the occurrence that was edited.
it("deletes the occurrence a field edit selected among repeated text and wrappers", async () => {
  const text = "A AX  AX    AX Z \\emph{end}";
  const deleted = [
    "A AX    AX Z \\emph{end}",
    "A AX  AX Z \\emph{end}",
    "A AX  AX    Z \\emph{end}",
  ];
  for (const eol of ["\n", "\r\n"]) {
    for (const field of FIELDS)
      for (const [index, saved] of deleted.entries()) {
        const input = field.make(text).replace(/\n/gu, eol);
        await using visual = await mount(input);
        const { editor } = visual;
        const inner = await openField(editor, field);
        inner
          .chain()
          .focus()
          .setTextSelection(textRange(inner, "AX ", index))
          .run();
        await userEvent.keyboard("{Backspace}");
        await userEvent.keyboard("{Escape}");
        await expect
          .poll(() => visual.source, { message: `${field.name} ${index}` })
          .toBe(input.replace(text, saved));
        expect(visual.finishEditing?.(), field.name).toBe(true);
      }
    for (const wrapper of ["\\textcolor", "\\colorbox"])
      for (const field of FIELDS) {
        const body = `A ${wrapper}{red}{AX}  ${wrapper} {red}  {BX}   Z`;
        const input = field.make(body).replace(/\n/gu, eol);
        await using visual = await mount(input);
        const { editor } = visual;
        const inner = await openField(editor, field);
        inner.chain().focus().setTextSelection(textRange(inner, "AX")).run();
        await userEvent.keyboard("{Backspace}");
        await userEvent.keyboard("{ArrowRight}");
        await expect
          .poll(() => visual.source, { message: `${field.name} ${wrapper}` })
          .toBe(input.replace(body, `A   ${wrapper} {red}  {BX}   Z`));
        expect(visual.finishEditing?.(), field.name).toBe(true);
      }
  }
});

// Re-check R42 as written: in a field, a paste over a selection is typing, as in the document.
it("pastes over a selection across a wrapper's edge in a field as typing does", async () => {
  const body = "Before \\colorbox{red}{High} after";
  for (const field of FIELDS)
    for (const enter of ["W", "PASTE"] as const) {
      const input = field.make(body);
      await using visual = await mount(input);
      const { editor } = visual;
      const inner = await openField(editor, field);
      const word = textRange(inner, "h a");
      inner
        .chain()
        .focus()
        .setTextSelection({ from: word.from, to: word.from + 2 })
        .run();
      if (enter === "PASTE") pastePlain(inner, "W");
      else await userEvent.keyboard("W");
      await userEvent.keyboard("{Escape}");
      await expect
        .poll(() => visual.source, { message: `${field.name} ${enter}` })
        .toBe(input.replace(body, "Before \\colorbox{red}{Hig}Wafter"));
    }
});

/** Drops plain text from another app at `at`, a document position. */
function dropPlain(editor: Editor, at: number, text: string) {
  const place = editor.view.coordsAtPos(at);
  const data = new DataTransfer();
  data.setData("text/plain", text);
  editor.view.dom.dispatchEvent(
    new DragEvent("drop", {
      dataTransfer: data,
      clientX: place.left + 1,
      clientY: (place.top + place.bottom) / 2,
      bubbles: true,
      cancelable: true,
    }),
  );
}

// Re-check R42 as written: text dropped on the selection replaces it; elsewhere it goes at
// the point.
it("replaces the selection with text dropped on it, and inserts it elsewhere", async () => {
  const input = overlayDeck("Before \\colorbox{red}{High} after");
  for (const [selected, offset, saved] of [
    ["h a", 1, "{Hig}Wafter"],
    ["High", 2, "{W} after"],
    ["Before", null, "{High} Wafter"],
    ["after", 2, "{High} W"],
  ] as const) {
    await using visual = await mount(input);
    const { editor } = visual;
    const word = textRange(editor, selected);
    const range = selected === "h a" ? { from: word.from, to: word.from + 2 } : word;
    await select(editor, range);
    dropPlain(editor, offset === null ? textRange(editor, "after").from : range.from + offset, "W");
    await expect
      .poll(() => visual.source, { message: selected })
      .toBe(input.replace("{High} after", saved));
  }
});

// Re-check R42 and the prose re-check's finding 3: a paste over a wrapper's text is never
// consumed silently. Two lines are refused with the notice; a link keeps its address.
it("refuses a multi-line paste inside a wrapper and keeps a pasted link's address", async () => {
  const input = article("A \\textcolor{red}{OLD} tail.").replace(
    "\\usepackage{xcolor}",
    "\\usepackage{xcolor}\n\\usepackage{hyperref}",
  );
  for (const [kind, data] of [
    ["plain", { "text/plain": "one\ntwo" }],
    ["paragraphs", { "text/plain": "one\n\ntwo", "text/html": "<p>one</p><p>two</p>" }],
  ] as const) {
    await using visual = await mount(input);
    const { editor } = visual;
    await select(editor, textRange(editor, "OLD"));
    const transfer = new DataTransfer();
    for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
    await expect.poll(() => visual.container.textContent ?? "", { message: kind }).toMatch(REFUSED);
    expect(visual.source, kind).toBe(input);
    expect(showsSource(visual), kind).toBe(true);
    expect(visual.finishEditing?.()).toBe(true);
  }
  await using visual = await mount(input);
  const { editor } = visual;
  await select(editor, textRange(editor, "OLD"));
  const transfer = new DataTransfer();
  transfer.setData("text/plain", "Report");
  transfer.setData(
    "text/html",
    '<a data-pm-slice="1 1 []" href="https://example.org/r">Report</a>',
  );
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
  await expect
    .poll(() => visual.source)
    .toBe(input.replace("OLD", "\\href{https://example.org/r}{Report}"));
  expect(visual.finishEditing?.()).toBe(true);
});

// Re-check R41 as written: each wrapper the page draws is read back with its occurrence, so two
// equal ones stay two through an edit the browser makes. Every mark with a number is covered.
it("reads every numbered wrapper back from the page with its number", async () => {
  await using visual = await mount(
    overlayDeck(
      "\\alert{a} \\alert{b} \\only<2>{c} \\only<2>{d} \\textcolor{red}{e} \\textcolor{red}{f} \\colorbox{red}{g} \\colorbox{red}{h}",
    ),
  );
  const { editor } = visual;
  const { schema } = editor;
  const seen = new Set<string>();
  editor.state.doc.descendants((node) => {
    for (const mark of node.marks) {
      if (!mark.attrs.run) continue;
      seen.add(mark.type.name);
      const dom = DOMSerializer.fromSchema(schema).serializeFragment(
        Fragment.from(schema.text("x", [mark])),
      );
      const holder = document.createElement("div");
      holder.append(dom);
      const read = ProseMirrorDOMParser.fromSchema(schema).parse(holder).firstChild?.firstChild;
      expect(read?.marks.find((item) => item.type === mark.type)?.attrs, mark.type.name).toEqual(
        mark.attrs,
      );
    }
  });
  expect([...seen].sort()).toEqual([...LATEX_WRAPPER_MARK_NAMES].sort());
});

// Re-check R41 as written: composition over two equal overlay commands saves what typing does,
// and the deletion it starts with is written with the composed text.
it("composes over the second of two equal overlay commands as typing does", async () => {
  for (const eol of ["\n", "\r\n"])
    for (const command of ["\\alert", "\\only<2>"])
      for (const [name, entry] of Object.entries(ENTRIES)) {
        const input = overlayDeck(`See ${command}{one} and ${command}{two} now.`).replace(
          /\n/gu,
          eol,
        );
        await using visual = await mount(input);
        const { editor } = visual;
        const word = textRange(editor, "o now");
        await select(editor, { from: word.from, to: word.from + 2 });
        await entry.enter(editor);
        await expect
          .poll(() => visual.source, { message: command + name })
          .toBe(input.replace("{two} now.", `{tw}${entry.text}now.`));
        await expect.poll(() => showsSource(visual)).toBe(true);
        expect(visual.finishEditing?.()).toBe(true);
      }
});

// Re-check R44 as written: a selection across emphasis nested in bold deletes each command's
// selected letters where they stand, by every way of entering text, on both line endings.
it("replaces a selection across nested emphasis inside the commands it crosses", async () => {
  for (const eol of ["\n", "\r\n"])
    for (const make of [article, overlayDeck])
      for (const steps of [["W"], ["PASTE"], ["{Backspace}", "W"]]) {
        const input = make("Before \\textbf{one \\emph{High} two} after").replace(/\n/gu, eol);
        await using visual = await mount(input);
        const { editor } = visual;
        await select(editor, textRange(editor, "h t"));
        for (const step of steps)
          if (step === "PASTE") pastePlain(editor, "W");
          else await userEvent.keyboard(step);
        await expect
          .poll(() => visual.source, { message: steps.join("") + JSON.stringify(eol) })
          .toBe(input.replace("{High} two}", "{HigW}wo}"));
        await expect.poll(() => showsSource(visual)).toBe(true);
        expect(visual.finishEditing?.()).toBe(true);
      }
});

// Re-check R43 as written: a selection that takes a whole reveal is the person's own deletion;
// the commands it did not touch keep their protection.
it("replaces a selection that consumes a whole reveal or alert", async () => {
  for (const eol of ["\n", "\r\n"])
    for (const [body, selected, saved] of [
      ["A \\only<2>{AX} and \\only<2>{YB} after", "AX and Y", "A W\\only<2>{B} after"],
      ["A \\alert{AX} and \\alert{YB} after", "AX a", "A Wnd \\alert{YB} after"],
      ["A \\pause \\alert{AX} and B", "AX and", "A \\pause W B"],
    ] as const) {
      const input = overlayDeck(body).replace(/\n/gu, eol);
      await using visual = await mount(input);
      const { editor } = visual;
      await select(editor, textRange(editor, selected));
      await userEvent.keyboard("W");
      await expect
        .poll(() => visual.source, { message: body + JSON.stringify(eol) })
        .toBe(input.replace(body, saved));
    }
});

it("retains an emptied final single cell with or without an authored row ending", async () => {
  for (const end of ["", "\\\\"]) {
    const body = "\\textcolor{red}{AX}";
    const field = FIELDS[1];
    const input = field.make(body + end);
    await using visual = await mount(input);
    const { editor } = visual;
    const inner = await openField(editor, field);
    await select(inner, textRange(inner, "AX"));
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => visual.source).toBe(input.replace("{AX}", "{}"));
    inner.view.dom.blur();
    await expect.poll(() => visual.source).toBe(field.make("\\\\"));
    expect(visual.container.querySelectorAll("[data-table-cell]")).toHaveLength(1);
    expect(visual.finishEditing?.()).toBe(true);
  }
});

it("undoes a field wrapper cleared then left after the history delay, restoring its selection", async () => {
  for (const field of FIELDS)
    for (const standalone of [false, true]) {
      const command = "\\textcolor{red}{AX}";
      const end = field === FIELDS[1] && standalone ? " & B" : "";
      const body = standalone ? command + end : `A ${command} Z`;
      const input = field.make(body).replace("{l}", end ? "{ll}" : "{l}");
      await using visual = await mount(input);
      const { editor } = visual;
      const inner = await openField(editor, field);
      const range = textRange(inner, "AX");
      await select(inner, range);
      await userEvent.keyboard("{Backspace}");
      await expect.poll(() => visual.source).toBe(input.replace("{AX}", "{}"));
      vi.setSystemTime(Date.now() + 840);
      try {
        inner.view.dom.blur();
        await expect
          .poll(() => visual.source, { message: field.name })
          .toBe(input.replace(command, ""));
        expect(editor.commands.undo()).toBe(true);
        await expect.poll(() => visual.source, { message: field.name }).toBe(input);
        expect(inner.isDestroyed, field.name).toBe(false);
        await expect
          .poll(() => inner.state.selection.toJSON(), { message: field.name })
          .toEqual({ type: "text", anchor: range.from, head: range.to });
      } finally {
        vi.useRealTimers();
      }
    }
});

it("takes back a field edit the table writer refuses", async () => {
  const input = FIELDS[1].make("3.0").replace("{l}", "{S}").replace("{xcolor}", "{xcolor,siunitx}");
  await using visual = await mount(input);
  const { editor } = visual;
  const inner = await openField(editor, FIELDS[1]);
  await select(inner, textRange(inner, "3.0").to);
  await userEvent.keyboard(".");
  await expect.poll(() => visual.container.textContent ?? "").toMatch(REFUSED);
  await expect.poll(() => inner.state.doc.textContent).toBe("3.0");
  expect(visual.source).toBe(input);
  expect(visual.finishEditing?.()).toBe(true);
});

it("takes back refused deferred typing and the deletion that began a refused composition", async () => {
  for (const composing of [false, true]) {
    await refusesEdit(overlayDeck("See   \\alert{one} and \\alert{two} now."), async (editor) => {
      const { from } = textRange(editor, "o now");
      await select(editor, { from, to: from + 2 });
      if (composing)
        editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      // A text step containing a paragraph break cannot be placed in a single source line.
      const tr = editor.state.tr.insertText("x\ny");
      // A long composition can cross the history grouping delay.
      if (composing) tr.setTime(tr.time + 840);
      editor.view.dispatch(tr);
      if (composing)
        editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
  }
});

// Re-check R48 as written: an emptied wrapper inside another shows the inner command.
it("shows the inner command of a wrapper emptied inside another", async () => {
  for (const [body, inner] of [
    ["A \\textcolor{red}{\\only<2>{AX}} end", "\\only<2>{}"],
    ["A \\colorbox{red}{\\alert{AX}} end", "\\alert{}"],
  ] as const) {
    const input = overlayDeck(body);
    await using visual = await mount(input);
    const { editor } = visual;
    await select(editor, textRange(editor, "AX"));
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => visual.source).toBe(input.replace("{AX}", "{}"));
    await expect
      .poll(() => visual.container.querySelector("[data-source-piece-chip]")?.textContent)
      .toContain(inner);
  }
});

it("shows the innermost emptied command inside a field", async () => {
  const field = FIELDS[1];
  const input = field.make("A \\colorbox{red}{\\textcolor{blue}{AX}} end");
  await using visual = await mount(input);
  const { editor } = visual;
  const inner = await openField(editor, field);
  await select(inner, textRange(inner, "AX"));
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => visual.source).toBe(input.replace("{AX}", "{}"));
  await expect
    .poll(() => inner.view.dom.querySelector("[data-source-piece-chip]")?.textContent)
    .toContain("\\textcolor{blue}{}");
});

/** Focus is deferred: keys go only once the editor has it, with this selection. */
async function select(editor: Editor, range: number | { from: number; to: number }) {
  editor.chain().focus().setTextSelection(range).run();
  const { from, to } = typeof range === "number" ? { from: range, to: range } : range;
  await expect
    .poll(
      () =>
        editor.view.hasFocus() &&
        editor.state.selection.from === from &&
        editor.state.selection.to === to,
    )
    .toBe(true);
}
