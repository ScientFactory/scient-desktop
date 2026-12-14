import { render as _fixtureRender, type Screen } from "../../../test/render";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { useState, type ReactNode } from "react";

import type { Editor } from "@tiptap/core";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";
vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
import { LatexVisualEditor } from "./LatexVisualEditor";
import { clearVisualDraft } from "./visualDrafts";
import "~/index.css";
import "./scient-latex.css";
import { userEvent } from "vitest/browser";

let source = "";
// Accepted saves: a test can wait for the save of each key before the next.
let saves = 0;
// Each mount gets its own draft: a refused edit keeps a recovery copy of the writing.
let mounts = 0;
let draftKey = "beamer-slides-review";
async function _cleanupFixture0(_fixture: _Fixture) {
  await _fixture.root0?.unmount();
  _fixture.host?.remove();
  clearVisualDraft(draftKey);
}
async function mount(_fixture: _Fixture, input: string) {
  await page.viewport(1300, 1750);
  source = input;
  draftKey = `beamer-slides-review-${++mounts}`;
  clearVisualDraft(draftKey);
  _fixture.host = document.createElement("div");
  _fixture.host.style.cssText = "width:1100px;height:1700px";
  document.body.append(_fixture.host);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
  function Harness() {
    const [text, setText] = useState(input);
    const owner = useLatexVisualTestOwner(text);
    return (
      <LatexVisualEditor
        sourceSnapshot={owner.snapshot}
        source={text}
        draftKey={draftKey}
        fileRevision="r1"
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const result = owner.edit(request);
          if (result.accepted) {
            saves++;
            source = result.snapshot.source;
            setText(source);
          }
          return result;
        }}
      />
    );
  }
  await _fixture.root0.rerender(<Harness />);
  await expect
    .poll(
      () =>
        _fixture.host.querySelector<HTMLElement & { editor: Editor }>(
          ".scient-latex-visual-document",
        )?.editor,
    )
    .toBeTruthy();
  const editor = _fixture.host.querySelector<HTMLElement & { editor: Editor }>(
    ".scient-latex-visual-document",
  )!.editor;
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return editor;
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
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
  const editor = await mount(_fixture, deck);

  const slides = [..._fixture.host.querySelectorAll<HTMLElement>(".scient-latex-slide")];
  expect(slides).toHaveLength(2);
  expect(_fixture.host.querySelector(".node-latexRawBlock")).toBeNull();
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
  expect(_fixture.host.querySelector(".sr-only[role=status]")?.textContent).toContain(
    "Slide title",
  );
  editor.view.dispatch(editor.state.tr.insertText(" now", titleEnd));
  await expect
    .poll(() => source)
    .toContain(String.raw`\begin{frame}{First idea now}{Why it matters}`);
  expect(source).toBe(deck.replace("{First idea}", "{First idea now}"));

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
function textRange(editor: Editor, text: string): { from: number; to: number } {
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
    const at = value.indexOf(text);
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
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
  const editor = await mount(_fixture, input);
  await refused(editor);
  await expect.poll(() => _fixture.host.textContent ?? "").toMatch(REFUSED);
  expect(source).toBe(input);
}
const refusesOverlayEdit = (refused: (editor: Editor) => Promise<void>) =>
  refusesEdit(overlayInput, refused);

/** Tiptap focuses on the next frame; a key sent before then goes to the page. */
async function press(editor: Editor, keys: string) {
  await expect.poll(() => editor.view.hasFocus()).toBe(true);
  await userEvent.keyboard(keys);
}

it("refuses typing over a wrapper", () =>
  refusesOverlayEdit(async (editor) => {
    editor.chain().focus().setTextSelection(textRange(editor, "Before AB")).run();
    await press(editor, "X");
  }));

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
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
  const editor = await mount(_fixture, overlayInput);
  editor.chain().focus().setTextSelection(textRange(editor, "Before AB")).toggleMark("bold").run();
  // `}  after` keeps its two spaces.
  await expect
    .poll(() => source)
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
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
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
  await mount(_fixture, input);
  const slide = _fixture.host.querySelector<HTMLElement>(".scient-latex-slide")!;
  await expect
    .poll(() =>
      [...slide.querySelectorAll(".scient-latex-slide-contents > li")].map((li) => li.textContent),
    )
    .toEqual(["Intro"]);
  expect(slide.textContent).not.toContain("hideallsubsections");
  expect(source).toBe(input);
});

it("shows a title page's source when the body sets its fields", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
  const input = String.raw`\documentclass{beamer}
\title{Real}
\begin{document}
\title{Body}
\begin{frame}\titlepage\end{frame}
\end{document}
`;
  await mount(_fixture, input);
  const piece = _fixture.host.querySelector<HTMLElement>(
    ".scient-latex-slide .scient-latex-beamer-piece",
  )!;
  await expect.poll(() => piece.textContent).toBe("\\titlepage");
  expect(piece.querySelector(".scient-latex-slide-titlepage")).toBeNull();
});

it("saves typing after a contents or title command in a slide", async () => {
  for (const command of ["\\tableofcontents", "\\maketitle"]) {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`${command}\n\nBody`);
    const editor = await mount(_fixture, input);
    await select(editor, textblockEnd(editor, "Body"));
    await userEvent.keyboard("X");
    await expect.poll(() => source).toBe(input.replace("Body", "BodyX"));
  }
});

// Re-check BD4: equal colour wrappers side by side stay two wrappers.
it("keeps two equal colour wrappers side by side as two", async () => {
  for (const command of ["\\colorbox{red}", "\\textcolor{red}"]) {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`${command}{AX}${command}{YB} tail`);
    const editor = await mount(_fixture, input);
    expect(_fixture.host.querySelectorAll("[data-latex-color]")).toHaveLength(2);
    const first = textRange(editor, "AXYB").from;
    await select(editor, { from: first, to: first + 1 });
    await userEvent.keyboard("W");
    await expect.poll(() => source).toBe(input.replace("{AX}", "{WX}"));
    await select(editor, { from: first + 2, to: first + 3 });
    await userEvent.keyboard("Z");
    await expect.poll(() => source).toBe(input.replace("{AX}", "{WX}").replace("{YB}", "{ZB}"));
  }
});

// Re-check BD8: a replacement wholly inside a wrapper stays inside it, even at its end.
it("keeps typing over a wrapper's last letters inside the wrapper", async () => {
  for (const [wrapper, selected, typed] of [
    ["\\textcolor{red}", "X", "W"],
    ["\\only<2>", "X", "W"],
    ["\\alert", "AX", "W"],
  ] as const) {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`A ${wrapper}{AX} tail`);
    const editor = await mount(_fixture, input);
    const word = textRange(editor, "AX ");
    await select(editor, { from: word.from + 2 - selected.length, to: word.from + 2 });
    await userEvent.keyboard(typed);
    const replaced = input.replace(`{AX}`, `{${"AX".slice(0, 2 - selected.length)}${typed}}`);
    await expect.poll(() => source, { message: wrapper }).toBe(replaced);
    // Typing after the wrapper stays outside it.
    await select(editor, textRange(editor, " tail").from);
    await userEvent.keyboard("Q");
    await expect
      .poll(() => source, { message: wrapper })
      .toBe(replaced.replace("} tail", "}Q tail"));
  }
});

// Typing between two equal colour boxes side by side saves.
it("types between two equal colour boxes side by side", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
  const input = overlayDeck(`A \\colorbox{red}{AX}\\colorbox{red}{YB} tail`);
  const editor = await mount(_fixture, input);
  await select(editor, textRange(editor, "AX").from + 2);
  await userEvent.keyboard("Q");
  await expect.poll(() => source).toBe(input.replace("{AX}", "{AX}Q"));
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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`A ${wrapper}{AX}${other} tail`);
    const editor = await mount(_fixture, input);
    const word = textRange(editor, "AX");
    await select(editor, { from: word.from + 1, to: word.from + 2 });
    await userEvent.keyboard("Word");
    const typed = input.replace("{AX}", "{AWord}");
    await expect.poll(() => source, { message: wrapper + other }).toBe(typed);
    // Once the caret is placed again, typing at the wrapper's end goes after it.
    await select(editor, word.from + 5);
    await userEvent.keyboard("Q");
    await expect
      .poll(() => source, { message: wrapper + other })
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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`A ${wrapper}{AX} tail`);
    const editor = await mount(_fixture, input);
    const word = textRange(editor, "AX");
    await select(editor, { from: word.from + 2 - selected.length, to: word.from + 2 });
    const data = new DataTransfer();
    data.setData("text/plain", "W");
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    await expect
      .poll(() => source, { message: wrapper + selected })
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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`${first}{AX}${between}${second}{YB} tail`);
    const editor = await mount(_fixture, input);
    const from = textRange(editor, "AX").from + 2;
    await select(editor, { from, to: from + between.length });
    await userEvent.keyboard("{Backspace}");
    await expect
      .poll(() => source, { message: first + between + second })
      .toBe(input.replace(`{AX}${between}`, "{AX}"));
  }
});

/** A step of keys: one burst, or with each key's save written before the next key. */
type Speed = "burst" | "saves";
const SAVE = "save";

/** Presses `steps`; `SAVE` waits for the last change's save, at either speed. */
async function pressKeys(editor: Editor, steps: readonly string[], speed: Speed) {
  let burst = "";
  const settle = async () => {
    if (!burst) return;
    const before = editor.state.doc;
    const count = saves;
    await userEvent.keyboard(burst);
    burst = "";
    if (!editor.state.doc.eq(before))
      await expect.poll(() => saves, { timeout: 5000 }).toBeGreaterThan(count);
  };
  for (const step of steps) {
    if (step !== SAVE) burst += step;
    if (step === SAVE || speed === "saves") await settle();
  }
  if (burst) await userEvent.keyboard(burst);
}

// Re-check R17 as written, and the rule: typing that replaced a wrapper's text stays in it,
// emptied by the same typing too, until the caret moves, at any typing speed.
it.each(["burst", "saves"] as const)(
  "keeps typing in a wrapper whose replacement text was deleted again (%s)",
  async (speed) => {
    for (const wrapper of ["\\colorbox{red}", "\\textcolor{red}", "\\only<2>", "\\alert"]) {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
      const input = overlayDeck(`A ${wrapper}{AX} tail`);
      const editor = await mount(_fixture, input);
      const word = textRange(editor, "AX");
      await select(editor, { from: word.from, to: word.from + 2 });
      await pressKeys(editor, ["W", "{Backspace}", "Z"], speed);
      await expect.poll(() => source, { message: wrapper }).toBe(input.replace("{AX}", "{Z}"));
    }
  },
);

// Re-check R25-R28: a wrapper is a place, and stays one while it is empty. Typing over a
// selection is that selection deleted, then the key typed.
const TABLE_WRAPPERS = [
  "\\colorbox{red}",
  "\\textcolor{red}",
  "\\only<+->",
  "\\uncover<+->",
  "\\alert",
];
const TABLE_PLACES = {
  inline: (wrapper: string) => `A ${wrapper}{AX} tail`,
  first: (wrapper: string) => `A ${wrapper}{AX}${wrapper}{YB} tail`,
  second: (wrapper: string) => `A ${wrapper}{YB}${wrapper}{AX} tail`,
  alone: (wrapper: string) => `First\n\n${wrapper}{AX}\n\nLast`,
};
/** Each action: what it selects around `AX`, its keys, and the target's saved replacement. */
const TABLE_ACTIONS = {
  "type over all": { from: 0, to: 2, keys: ["Z"], saved: (w: string) => `${w}{Z}` },
  "Backspace then type": {
    from: 0,
    to: 2,
    keys: ["{Backspace}", "Z"],
    saved: (w: string) => `${w}{Z}`,
  },
  "Backspace, pause, type": {
    from: 0,
    to: 2,
    keys: ["{Backspace}", SAVE, "Z"],
    saved: (w: string) => `${w}{Z}`,
  },
  "Backspace then move away": {
    from: 0,
    to: 2,
    keys: ["{Backspace}", "{ArrowRight}"],
    // Alone in its paragraph, removing it would leave an empty paragraph: the command stays.
    saved: (w: string, place: string) => (place === "alone" ? `${w}{}` : ""),
  },
} as const;

it.each(
  TABLE_WRAPPERS.flatMap((wrapper) =>
    Object.keys(TABLE_PLACES).flatMap((place) =>
      (["burst", "saves"] as const).map((speed) => [wrapper, place, speed] as const),
    ),
  ),
)("keeps %s %s a place while it is empty (%s)", async (wrapper, place, speed) => {
  for (const [name, action] of Object.entries(TABLE_ACTIONS)) {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(TABLE_PLACES[place as keyof typeof TABLE_PLACES](wrapper));
    const editor = await mount(_fixture, input);
    const word = textRange(editor, "AX");
    await select(editor, { from: word.from + action.from, to: word.from + action.to });
    await pressKeys(editor, action.keys, speed);
    await expect
      .poll(() => source, { message: name })
      .toBe(input.replace(`${wrapper}{AX}`, action.saved(wrapper, place)));
  }
});

// Typing over a selection that crosses one edge of a wrapper: the wrapper keeps the rest of its
// text, and the key goes where it goes after Backspace on that selection.
it.each(
  TABLE_WRAPPERS.flatMap((wrapper) =>
    Object.keys(TABLE_PLACES).flatMap((place) =>
      (["burst", "saves"] as const).map((speed) => [wrapper, place, speed] as const),
    ),
  ),
)("types over a selection across an edge of %s %s (%s)", async (wrapper, place, speed) => {
  const input = overlayDeck(TABLE_PLACES[place as keyof typeof TABLE_PLACES](wrapper));
  for (const edge of ["left", "right"] as const) {
    const saved: string[] = [];
    for (const keys of [["Z"], ["{Backspace}", "Z"]]) {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
      const editor = await mount(_fixture, input);
      const word = textRange(editor, "AX");
      // One letter outside the wrapper and one inside: across a paragraph's end when alone.
      const outside = place === "alone" ? 3 : 1;
      await select(
        editor,
        edge === "left"
          ? { from: word.from - outside, to: word.from + 1 }
          : { from: word.from + 1, to: word.to + outside },
      );
      await pressKeys(editor, keys, speed);
      const kept = `${wrapper}{${edge === "left" ? "X" : "A"}}`;
      await expect
        .poll(() => source.includes(kept) && source.includes("Z"), { message: edge })
        .toBe(true);
      saved.push(source);
    }
    expect(saved[0], edge).toBe(saved[1]);
    expect(saved[0], edge).not.toBe(input);
  }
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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(body);
    const editor = await mount(_fixture, input);
    await select(editor, textRange(editor, word));
    await pressKeys(editor, keys, speed);
    await expect.poll(() => source, { message: body }).toBe(overlayDeck(expected));
  }
});

// Re-check R31 as written: refilling a wrapper in an item keeps the item's whole opening.
it.each(["burst", "saves"] as const)(
  "keeps an item's overlay when its emptied wrapper is refilled (%s)",
  async (speed) => {
    for (const opener of ["\\item<2->[Name]", "\\item<2->"])
      for (const wrapper of ["\\only<+->", "\\colorbox{red}"]) {
        await using _fixture = _createFixture();
        _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
        const input = overlayDeck(
          `\\begin{itemize}\n${opener} A ${wrapper}{AX} tail % KEEP\n\\item Next\n\\end{itemize}`,
        );
        const editor = await mount(_fixture, input);
        await select(editor, textRange(editor, "AX"));
        await pressKeys(editor, ["{Backspace}", "Z"], speed);
        await expect
          .poll(() => source, { message: opener + wrapper })
          .toBe(input.replace("{AX}", "{Z}"));
      }
  },
);

// Re-check R26 as written.
it("types over a selection across a wrapper's right edge where Backspace leaves the key", async () => {
  for (const wrapper of ["\\colorbox{red}", "\\only<2>"]) {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`Before ${wrapper}{High} after`);
    const editor = await mount(_fixture, input);
    const word = textRange(editor, "h a");
    await select(editor, { from: word.from, to: word.from + 2 });
    await userEvent.keyboard("W");
    await expect
      .poll(() => source, { message: wrapper })
      .toBe(overlayDeck(`Before ${wrapper}{Hig}Wafter`));
  }
});

// A word deletion or a cut that empties a wrapper leaves its piece as Backspace does.
it.each(["burst", "saves"] as const)(
  "keeps a wrapper a word deletion or a cut emptied (%s)",
  async (speed) => {
    for (const wrapper of ["\\colorbox{red}", "\\only<+->"])
      for (const [name, keys] of [
        ["word", "{Alt>}{Backspace}{/Alt}"],
        ["cut", "{ControlOrMeta>}x{/ControlOrMeta}"],
      ] as const) {
        await using _fixture = _createFixture();
        _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
        const input = overlayDeck(`A ${wrapper}{AX} tail`);
        const editor = await mount(_fixture, input);
        const word = textRange(editor, "AX");
        await select(editor, name === "word" ? word.to : word);
        await pressKeys(editor, [keys, "Z"], speed);
        await expect
          .poll(() => source, { message: wrapper + name })
          .toBe(input.replace("{AX}", "{Z}"));
      }
  },
);

// An empty wrapper in the source prints or counts: it opens as a locked piece showing its
// source, writes back unchanged, and is selected and removed like every locked piece.
it("shows an empty wrapper as a piece and removes it like one", async () => {
  for (const wrapper of ["\\colorbox{red}{}", "\\only<+->{}"]) {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`A${wrapper}B`);
    const editor = await mount(_fixture, input);
    const chip = _fixture.host.querySelector("[data-source-piece-chip]");
    expect(chip?.textContent, wrapper).toContain(wrapper);
    const piece = textRange(editor, "A\uFFFCB");
    await select(editor, piece.to - 1);
    await userEvent.keyboard("{Backspace}");
    expect(editor.state.selection.toJSON().type, wrapper).toBe("node");
    expect(source, wrapper).toBe(input);
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => source, { message: wrapper }).toBe(overlayDeck("AB"));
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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`A ${wrapper}{AX} tail`);
    const editor = await mount(_fixture, input);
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
      expect(source).toBe(input);
      continue;
    }
    await expect
      .poll(() => source, { message: wrapper + selected })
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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const input = overlayDeck(`A ${first}{AX}${second}{YB} tail`);
    const editor = await mount(_fixture, input);
    await select(editor, textRange(editor, "AX").from + 2);
    await userEvent.keyboard(typed === " " ? "[Space]" : typed);
    await expect
      .poll(() => source, { message: first + second + JSON.stringify(typed) })
      .toBe(input.replace("{AX}", `{AX}${typed}`));
  }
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

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    host: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
