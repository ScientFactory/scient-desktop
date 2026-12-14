import { render as _fixtureRender } from "../../../test/render";
import type { Editor, JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-exam-keys";
let latest = "";

async function mount(stack: AsyncDisposableStack, initial: string) {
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
  const host = () =>
    container.querySelector(".scient-latex-visual-document") as
      | (HTMLElement & { editor?: Editor })
      | null;
  await expect.poll(() => host()?.editor).toBeTruthy();
  const editor = host()!.editor!;
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return editor;
}

const conditionalExam = (key: string, branch = "\\printanswers") =>
  `\\documentclass{exam}
\\newif\\ifkey
\\key${key}
\\begin{document}
\\unless\\ifkey
${branch}
\\fi

\\begin{questions}
\\question[4] Which number is even?
\\begin{choices}
\\choice Three
\\CorrectChoice Four
\\choice Five
\\end{choices}
\\end{questions}
\\end{document}
`;

it.each(["true", "false"])(
  "keeps the nonprinting answer switch out of the page for key %s",
  async (key) => {
    await using stack = new AsyncDisposableStack();
    const original = conditionalExam(key);
    const editor = await mount(stack, original);
    const dom = editor.view.dom;
    expect(dom.querySelector(".scient-latex-visual-raw")).toBeNull();
    expect(dom.textContent).not.toContain("\\printanswers");
    expect(dom.querySelector("[data-latex-exam-correct]")?.textContent).toContain("Four");
    expect(!!dom.querySelector("[data-latex-exam-answers]")).toBe(key === "false");
    const correct = dom.querySelector("[data-latex-exam-correct]")!;
    const other = correct.previousElementSibling!;
    const markerColor = (item: Element) => getComputedStyle(item, "::marker").color;
    expect(markerColor(correct) === markerColor(other)).toBe(key === "true");
    expect(getComputedStyle(correct).fontWeight === getComputedStyle(other).fontWeight).toBe(
      key === "true",
    );
    const edit = dom.querySelector<HTMLButtonElement>("[data-latex-answer-setting] button")!;
    expect(edit).not.toBeNull();
    edit.click();
    await vi.waitFor(() =>
      expect(dom.querySelector("textarea")?.value).toBe("\\unless\\ifkey\n\\printanswers\n\\fi"),
    );
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(dom.querySelector(".scient-latex-visual-raw")).toBeNull());
    expect(latest).toBe(original);
    const pos = position(editor, "even?");
    editor.commands.insertContentAt(pos, " More.");
    await vi.waitFor(() => expect(latest).toBe(original.replace("even?", "even? More.")));
  },
);

it("keeps the source card for conditional answer settings with text or an unknown flag", async () => {
  for (const source of [
    conditionalExam("true", "\\printanswers Extra"),
    conditionalExam("true").replace("unless\\ifkey", "unless\\ifmissing"),
  ]) {
    await using stack = new AsyncDisposableStack();
    const editor = await mount(stack, source);
    expect(editor.view.dom.querySelector(".scient-latex-visual-raw")?.textContent).toContain(
      "\\printanswers",
    );
    expect(editor.view.dom.querySelector("[data-latex-answer-setting]")).toBeNull();
  }
});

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

/** Selects the first node of `type` (and `kind`), as a click on a piece does. */
function selectNode(editor: Editor, type: string, kind?: string) {
  let at = -1;
  editor.state.doc.descendants((node, offset) => {
    if (at < 0 && node.type.name === type && (kind === undefined || node.attrs.kind === kind))
      at = offset;
    return at < 0;
  });
  expect(at, type).toBeGreaterThan(0);
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)));
  editor.view.focus();
}

function select(editor: Editor, from: number, to = from) {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
  editor.view.focus();
}

const exam = (body: string) =>
  `\\documentclass{exam}\n\\begin{document}\n\\begin{questions}\n${body}\n\\end{questions}\n\\end{document}\n`;

// What Chromium computes for the class's question label, `1.`.
const DECIMAL = '"" counter(list-item) ". "';

/** The inline counter style of the item that shows `text`. */
const stepOf = (editor: Editor, text: string) =>
  [...editor.view.dom.querySelectorAll("li")]
    .find((item) => item.textContent?.includes(text))
    ?.getAttribute("style") ?? null;

it.each([
  ["\\setcounter{question}{5}", /counter-set: \S+ 6/u],
  ["\\addtocounter{question}{3}", /counter-increment: \S+ 4/u],
])("deletes a whole item after %s and numbers the next from the source", async (command, step) => {
  await using stack = new AsyncDisposableStack();
  const original = exam(`${command}\n\\question Beta\n\\question Gamma`);
  const editor = await mount(stack, original);
  // From the start of Beta to the start of Gamma: the whole item.
  select(editor, position(editor, "Beta", true), position(editor, "Gamma", true));
  await userEvent.keyboard("{Delete}");
  await vi.waitFor(() => expect(latest).toBe(exam(`${command}\n\\question Gamma`)));
  // The counter now numbers Gamma, as a fresh reading of the saved source does.
  await vi.waitFor(() => expect(stepOf(editor, "Gamma")).toMatch(step));
});

it("makes a new item on Enter after a counter command in the item before", async () => {
  await using stack = new AsyncDisposableStack();
  const original = exam("\\question Alpha\\stepcounter{question}Beta\n\\question Gamma");
  const editor = await mount(stack, original);
  select(editor, position(editor, "Beta"));
  await userEvent.keyboard("{Enter}Z");
  await vi.waitFor(() =>
    expect(latest).toBe(
      exam("\\question Alpha\\stepcounter{question}Beta\n\\question Z\n\\question Gamma"),
    ),
  );
  // The step after Beta now numbers the new item; Gamma follows it by one.
  await vi.waitFor(() => expect(stepOf(editor, "Z")).toMatch(/counter-increment: \S+ 2/u));
  expect(stepOf(editor, "Gamma")).toBeNull();
});

it("deletes a selected counter piece inside a question as it does outside a list", async () => {
  await using stack = new AsyncDisposableStack();
  const original = exam("\\question Alpha\\stepcounter{question}Beta\n\\question Gamma");
  const editor = await mount(stack, original);
  selectNode(editor, "latexInlineCommand");
  await userEvent.keyboard("{Delete}");
  await vi.waitFor(() => expect(latest).toBe(exam("\\question AlphaBeta\n\\question Gamma")));
});

it.each([
  ["at the end of its line", "\\question Alpha% KEEP\n", "\\question Z\n"],
  ["on a line of its own", "\\question Alpha\n% KEEP\n", "\\question Z\n"],
])("makes a new question on Enter beside a comment %s", async (_case, first, added) => {
  await using stack = new AsyncDisposableStack();
  const original = exam(`${first}\\question Beta`);
  const editor = await mount(stack, original);
  select(editor, position(editor, "Alpha"));
  await userEvent.keyboard("{Enter}");
  // The new item is saved before the next key; keys in the same frame are tested below.
  await vi.waitFor(() => expect(latest).toBe(exam(`${first}\\question \\par\n\\question Beta`)));
  await userEvent.keyboard("Z");
  await vi.waitFor(() => expect(latest).toBe(exam(`${first}${added}\\question Beta`)));
});

/** A trusted key's down and up events, as Chromium receives them from the keyboard. */
const key = (name: string, code: string, keyCode: number, text?: string) => [
  {
    type: "keyDown" as const,
    key: name,
    code,
    windowsVirtualKeyCode: keyCode,
    ...(text ? { text } : {}),
  },
  { type: "keyUp" as const, key: name, code, windowsVirtualKeyCode: keyCode },
];

it.each([
  ["after a comment", "\\question Alpha% KEEP\n"],
  ["with points", "\\question[4] Alpha% KEEP\n"],
  ["after a leading counter", "\\setcounter{question}{5}\n\\question Alpha% KEEP\n"],
])(
  "types into the new question when Enter and letters come in one batch %s",
  async (_case, first) => {
    await using stack = new AsyncDisposableStack();
    const editor = await mount(stack, exam(`${first}\\question Gamma`));
    select(editor, position(editor, "Alpha"));
    await expect.poll(() => editor.view.hasFocus()).toBe(true);
    // Every event is sent at once, so no frame passes between Enter and the letters.
    const events = [...key("Enter", "Enter", 13, "\r"), ...key("z", "KeyZ", 90, "z")];
    events.push(...key("y", "KeyY", 89, "y"));
    await Promise.all(events.map((event) => cdp().send("Input.dispatchKeyEvent", event)));
    await vi.waitFor(() => expect(latest).toBe(exam(`${first}\\question zy\n\\question Gamma`)));
  },
);

it.each([
  [
    "a question",
    "\\question Alpha\n\\question Beta",
    "\\question Alpha\n\n\\begin{parts}\n\\part Beta\n\\end{parts}",
  ],
  [
    "a part",
    "\\question Alpha\n\\begin{parts}\n\\part One\n\\part Two\n\\end{parts}",
    "\\question Alpha\n\\begin{parts}\n\\part One\n\n\\begin{subparts}\n\\subpart Two\n\\end{subparts}\n\\end{parts}",
  ],
])("Tab on %s with nothing below it starts the next level", async (_case, body, tabbed) => {
  await using stack = new AsyncDisposableStack();
  const original = exam(body);
  const editor = await mount(stack, original);
  const word = body.includes("Two") ? "Two" : "Beta";
  select(editor, position(editor, word));
  await userEvent.keyboard("{Tab}");
  await vi.waitFor(() => expect(latest).toBe(exam(tabbed)));
  // The new level is a list Visual can save typing into, key by key.
  await userEvent.keyboard("Z");
  await vi.waitFor(() => expect(latest).toBe(exam(tabbed.replace(word, `${word}Z`))));
  await userEvent.keyboard("Y");
  await vi.waitFor(() => expect(latest).toBe(exam(tabbed.replace(word, `${word}ZY`))));
});

it("deletes a selected counter piece outside a list", async () => {
  await using stack = new AsyncDisposableStack();
  const original =
    "\\documentclass{exam}\n\\begin{document}\nAlpha\\stepcounter{question}Beta\n\\end{document}\n";
  const editor = await mount(stack, original);
  selectNode(editor, "latexInlineCommand");
  await userEvent.keyboard("{Delete}");
  await vi.waitFor(() => expect(latest).toBe(original.replace("\\stepcounter{question}", "")));
});

it("types into its own paragraph when another paragraph of the item gets the same text", async () => {
  await using stack = new AsyncDisposableStack();
  const body = "\\question Alpha   Beta\n\nAlpha BetaZ\n\\question Gamma";
  const editor = await mount(stack, exam(body));
  select(editor, position(editor, "Beta"));
  await userEvent.keyboard("Z");
  await vi.waitFor(() => expect(latest).toBe(exam(body.replace("Beta\n", "BetaZ\n"))));
});

it.each([
  [
    "a comment on its own line",
    "\\question AlphaBeta\n% KEEP\n\\question Gamma",
    "\\question Alpha\n\\question Beta\n% KEEP\n\\question Gamma",
  ],
  [
    "points and a comment on its own line",
    "\\question[4] AlphaBeta\n% KEEP\n\\question Gamma",
    "\\question[4] Alpha\n\\question Beta\n% KEEP\n\\question Gamma",
  ],
  [
    "a comment after its text",
    "\\question AlphaBeta% KEEP\n\\question Gamma",
    "\\question Alpha\n\\question Beta% KEEP\n\\question Gamma",
  ],
])(
  "splits a question with %s at the caret, keeping the comment once",
  async (_case, body, split) => {
    await using stack = new AsyncDisposableStack();
    const editor = await mount(stack, exam(body));
    select(editor, position(editor, "Beta", true));
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(latest).toBe(exam(split)));
  },
);

const choices = (body: string) =>
  exam(`\\question Pick\n\\begin{choices}\n${body}\n\\end{choices}`);

/**
 * Proves an edit was refused: a later keystroke after `word` saves on top of the unchanged
 * source, so nothing of the earlier edit reached it.
 */
async function expectRefused(editor: Editor, source: string, word: string) {
  select(editor, position(editor, word));
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(latest).toBe(source.replace(word, `${word}!`)));
}

it.each([
  [
    "identical scored questions",
    exam("\\question Alpha\n\\question[5] Explain.\n\\question[5] Explain."),
    "Alpha",
  ],
  [
    "identical correct choices",
    choices("\\choice One\n\\CorrectChoice Two\n\\CorrectChoice Two"),
    "One",
  ],
])("refuses a join that would drop the opener of one of %s", async (_case, source, before) => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, source);
  select(editor, position(editor, before));
  await userEvent.keyboard("{Delete}");
  await expectRefused(editor, source, before);
});

/** The `n`th (from 0) item that shows `text`, as a whole-item node selection. */
function selectItem(editor: Editor, text: string, n: number) {
  const found: number[] = [];
  editor.state.doc.descendants((node, at) => {
    if (node.type.name === "listItem" && node.textContent.startsWith(text)) found.push(at);
    return true;
  });
  editor.view.dispatch(
    editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, found[n]!)),
  );
  editor.view.focus();
}

it.each([
  [
    "one of two equal scored questions",
    exam("\\question Alpha\n\\question[5] Beta\n\\question[5] Beta\n\\question Gamma"),
    "Beta",
    exam("\\question Alpha\n\\question[5] Beta\n\\question Gamma"),
  ],
  [
    "one of two equal correct choices",
    choices("\\choice One\n\\CorrectChoice Two\n\\CorrectChoice Two\n\\choice Three"),
    "Two",
    choices("\\choice One\n\\CorrectChoice Two\n\\choice Three"),
  ],
  [
    "a scored question beside a longer one with its text",
    exam("\\question[5] Alpha\n\\question Alphabet\n\\question Gamma"),
    "Alpha",
    exam("\\question Alphabet\n\\question Gamma"),
  ],
])("deletes %s whole, by its place", async (_case, source, text, deleted) => {
  for (const n of text === "Alpha" ? [0] : [0, 1])
    for (const how of ["range", "node"]) {
      await using stack = new AsyncDisposableStack();
      const editor = await mount(stack, source);
      if (how === "node") selectItem(editor, text, n);
      else {
        const items = [...editor.view.dom.querySelectorAll("li")];
        const at = items.filter((item) => item.textContent?.startsWith(text))[n]!;
        const from = editor.view.posAtDOM(at.querySelector("p")!, 0);
        const next = items[items.indexOf(at) + 1]!;
        select(editor, from, editor.view.posAtDOM(next.querySelector("p")!, 0));
      }
      await userEvent.keyboard("{Delete}");
      await vi.waitFor(() => expect(latest, `${how} ${n}`).toBe(deleted));
    }
});

it("joins identical plain questions", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, exam("\\question Alpha\n\\question Beta\n\\question Beta"));
  select(editor, position(editor, "Alpha"));
  await userEvent.keyboard("{Delete}");
  await vi.waitFor(() => expect(latest).toBe(exam("\\question AlphaBeta\n\\question Beta")));
});

it.each([
  ["last", "\\question Alpha\n\\bonustitledquestion{Design}[5] Beta"],
  ["middle", "\\question Alpha\n\\bonustitledquestion{Design}[5] Beta\n\\question Gamma"],
])(
  "refuses Backspace that would lift the %s scored question out of its list",
  async (_case, body) => {
    await using stack = new AsyncDisposableStack();
    const editor = await mount(stack, exam(body));
    select(editor, position(editor, "Beta", true));
    await userEvent.keyboard("{Backspace}");
    await expectRefused(editor, exam(body), "Alpha");
  },
);

it("lifts a plain last question out of its list on Backspace", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, exam("\\question Alpha\n\\question Beta"));
  select(editor, position(editor, "Beta", true));
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() => expect(latest).toMatch(/\\end\{questions\}\s+Beta\n\\end\{document\}/u));
});

it.each([
  ["questions", "\\setcounter{question}{5}", "\\question"],
  ["questions", "\\addtocounter{question}{3}", "\\question"],
  ["enumerate", "\\setcounter{enumi}{25}", "\\item"],
])("keeps %s's leading %s once when Backspace lifts the first item", async (kind, lead, opener) => {
  await using stack = new AsyncDisposableStack();
  const document = (body: string) =>
    `\\documentclass{exam}\n\\begin{document}\n${body}\n\\end{document}\n`;
  const list = (items: string) => `\\begin{${kind}}\n${lead}\n${items}\\end{${kind}}`;
  const editor = await mount(
    stack,
    document(list(`${opener} Alpha\n${opener} Beta\n${opener} Gamma\n`)),
  );
  select(editor, position(editor, "Alpha", true));
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() =>
    expect(latest).toBe(document(`Alpha\n\n${list(`${opener} Beta\n${opener} Gamma\n`)}`)),
  );
  // Deleting the whole first item leaves them on the list too.
  select(editor, position(editor, "Beta", true), position(editor, "Gamma", true));
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() => expect(latest).toBe(document(`Alpha\n\n${list(`${opener} Gamma\n`)}`)));
});

/** Each item's text, as the editor holds it or as a fresh open of the source shows it. */
function itemTexts(doc: JSONContent): string[] {
  const texts: string[] = [];
  const text = (node: JSONContent): string =>
    node.type === "text" ? (node.text ?? "") : (node.content ?? []).map(text).join("");
  const walk = (node: JSONContent) => {
    if (node.type === "listItem") texts.push(text(node.content?.[0] ?? {}));
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return texts;
}

it.each(
  [" ", "  ", "   "].flatMap((spaces) =>
    ["% KEEP", "\n% KEEP", ""].map((comment) => [JSON.stringify(spaces), spaces, comment]),
  ),
)("Enter before %s splits an item as a fresh open reads it", async (_name, spaces, comment) => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    exam(`\\question[4] Alpha${spaces}Beta${comment}\n\\question Gamma`),
  );
  select(editor, position(editor, "Alpha"));
  await userEvent.keyboard("{Enter}");
  const split = exam(`\\question[4] Alpha\n\\question Beta${comment}\n\\question Gamma`);
  await vi.waitFor(() => expect(latest).toBe(split));
  expect(itemTexts(editor.getJSON())).toEqual(itemTexts(projectLatexVisualDocument(split).content));
  await userEvent.keyboard("z");
  await vi.waitFor(() =>
    expect(latest).toBe(exam(`\\question[4] Alpha\n\\question zBeta${comment}\n\\question Gamma`)),
  );
});

it("Enter before a space splits a paragraph as a fresh open reads it", async () => {
  await using stack = new AsyncDisposableStack();
  const document = (body: string) =>
    `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
  const editor = await mount(stack, document("Alpha  Beta"));
  select(editor, position(editor, "Alpha"));
  await userEvent.keyboard("{Enter}z");
  await vi.waitFor(() => expect(latest).toBe(document("Alpha\n\nzBeta")));
  const texts = (doc: JSONContent) =>
    (doc.content ?? []).map((node) => itemTexts({ type: "listItem", content: [node] })[0]);
  expect(texts(editor.getJSON())).toEqual(texts(projectLatexVisualDocument(latest).content));
});

it("lifts a plain first question and keeps the later numbers", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, exam("\\question Alpha\n\\question Beta"));
  select(editor, position(editor, "Alpha", true));
  await userEvent.keyboard("{Backspace}");
  const document = (body: string) =>
    `\\documentclass{exam}\n\\begin{document}\n${body}\n\\end{document}\n`;
  await vi.waitFor(() =>
    expect(latest).toBe(
      document(
        "Alpha\n\n\\begin{questions}\n\\setcounter{question}{1}\n\\question Beta\n\\end{questions}",
      ),
    ),
  );
});

it("lifts a plain middle question and keeps the later numbers", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    exam("\\question Alpha\n\\question Beta\n\\question Gamma\n\\question Delta"),
  );
  select(editor, position(editor, "Gamma", true));
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() =>
    expect(latest).toBe(
      exam(
        "\\question Alpha\n\\question Beta\n\\end{questions}\n\nGamma\n\n\\begin{questions}\n\\setcounter{question}{3}\n\\question Delta",
      ),
    ),
  );
  // Delta keeps its number, as a fresh open of the saved source draws it.
  await vi.waitFor(() => expect(stepOf(editor, "Delta")).toMatch(/counter-set: \S+ 4/u));
  expect((await drawn(editor, "Delta")).marker).toBe(DECIMAL);
});

it("keeps a list's counter commands with the first list when Backspace lifts a middle item", async () => {
  await using stack = new AsyncDisposableStack();
  const document = (body: string) =>
    `\\documentclass{article}\n\\usepackage{enumitem}\n\\begin{document}\n${body}\n\\end{document}\n`;
  const editor = await mount(
    stack,
    document(
      "\\begin{enumerate}\n\\setcounter{enumi}{25}\n\\item Alpha\n\\item Beta\n\\item Gamma\n\\end{enumerate}",
    ),
  );
  select(editor, position(editor, "Beta", true));
  await userEvent.keyboard("{Backspace}");
  // No guessed start: the counter, not the list, numbers the items after it.
  await vi.waitFor(() =>
    expect(latest).toBe(
      document(
        "\\begin{enumerate}\n\\setcounter{enumi}{25}\n\\item Alpha\n\\end{enumerate}\n\nBeta\n\n\\begin{enumerate}\n\\item Gamma\n\\end{enumerate}",
      ),
    ),
  );
});

it.each([
  [
    "a correct choice",
    choices("\\choice One\n\\CorrectChoice Beta\n\\choice Gamma"),
    choices("\\choice One\n\\choice \\par\n\\CorrectChoice Beta\n\\choice Gamma"),
  ],
  [
    "a titled bonus question",
    exam("\\question Alpha\n\\bonustitledquestion{Design}[5] Beta"),
    exam("\\question Alpha\n\\question \\par\n\\bonustitledquestion{Design}[5] Beta"),
  ],
])("Enter at the very start of %s makes a plain item before it", async (_case, source, entered) => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, source);
  select(editor, position(editor, "Beta", true));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(latest).toBe(entered));
});

/** Cuts the current selection as the browser does. */
const cut = (editor: Editor) =>
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("cut", {
      clipboardData: new DataTransfer(),
      bubbles: true,
      cancelable: true,
    }),
  );

it("cuts a whole correct choice with its mark, and a paste puts it back", async () => {
  await using stack = new AsyncDisposableStack();
  const source = choices("\\choice One\n\\CorrectChoice Beta\n\\choice Gamma");
  const editor = await mount(stack, source);
  select(editor, position(editor, "Beta", true), position(editor, "Gamma", true));
  const data = new DataTransfer();
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("cut", { clipboardData: data, bubbles: true, cancelable: true }),
  );
  await vi.waitFor(() => expect(latest).toBe(choices("\\choice One\n\\choice Gamma")));
  select(editor, position(editor, "Gamma", true));
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
  );
  await vi.waitFor(() => expect(latest).toBe(source));
});

it("cuts a whole plain choice", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, choices("\\choice One\n\\choice Beta\n\\choice Gamma"));
  select(editor, position(editor, "Beta", true), position(editor, "Gamma", true));
  cut(editor);
  await vi.waitFor(() => expect(latest).toBe(choices("\\choice One\n\\choice Gamma")));
});

const examWith = (preamble: string, body: string) =>
  `\\documentclass{exam}\n${preamble}\\begin{document}\n\\begin{questions}\n${body}\n\\end{questions}\n\\end{document}\n`;

/** What Chromium draws for the item whose own first line starts with `text`. */
async function drawn(editor: Editor, text: string) {
  const item = await vi.waitFor(() => {
    const found = [...editor.view.dom.querySelectorAll("li")].find((li) =>
      li.querySelector(":scope > p")?.textContent?.startsWith(text),
    );
    expect(found, text).toBeTruthy();
    return found!;
  });
  return {
    marker: getComputedStyle(item, "::marker").content,
    weight: getComputedStyle(item).fontWeight,
  };
}

it("counts no question inside a conditional and withholds the numbers after it", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    exam("\\question Alpha\n\\ifprintanswers\n\\question[5] Secret\n\\fi\n\\question Beta"),
  );
  expect((await drawn(editor, "Beta")).marker).toBe('""');
  expect(editor.view.dom.querySelectorAll("li")).toHaveLength(2);
});

it("locks only a conditional before the first question; the questions edit", async () => {
  await using stack = new AsyncDisposableStack();
  const conditional = "\\ifprintanswers\n\\question Hidden\n\\fi";
  const editor = await mount(stack, exam(`${conditional}\n\\question Alpha\n\\question Beta`));
  const list = editor.view.dom.querySelector("ol")!;
  // Its own source, line breaks as CSS escapes them.
  expect(getComputedStyle(list, "::before").content).toBe(
    JSON.stringify(conditional).replaceAll("\\n", "\\a "),
  );
  // What the conditional counts is not proved: no numbers from it on.
  expect((await drawn(editor, "Alpha")).marker).toBe('""');
  expect((await drawn(editor, "Beta")).marker).toBe('""');
  select(editor, position(editor, "Beta"));
  await userEvent.keyboard("!");
  await vi.waitFor(() =>
    expect(latest).toBe(exam(`${conditional}\n\\question Alpha\n\\question Beta!`)),
  );
});

it("locks only a conditional inside a question; its text edits", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    exam("\\question Alpha\n\\ifprintanswers Yes.\\fi\n\\question Gamma"),
  );
  expect(editor.view.dom.querySelectorAll("li .scient-latex-source-piece")).toHaveLength(1);
  expect((await drawn(editor, "Gamma")).marker).toBe(DECIMAL);
  select(editor, position(editor, "Alpha"));
  await userEvent.keyboard("!");
  await vi.waitFor(() =>
    expect(latest).toBe(exam("\\question Alpha!\n\\ifprintanswers Yes.\\fi\n\\question Gamma")),
  );
});

it("withholds the numbers after a call to a command that may step the counter", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    examWith(
      "\\newcommand{\\skipone}{\\stepcounter{question}}\n",
      "\\question Alpha\n\n\\skipone\n\n\\question Gamma",
    ),
  );
  expect((await drawn(editor, "Gamma")).marker).toBe('""');
});

it.each([
  [
    "a switch inside a conditional across paragraphs",
    "",
    "\\question Pick\n\n\\iffalse\n\n\\printanswers\n\n\\fi\n\n\\begin{choices}\n\\choice One\n\\CorrectChoice Two\n\\end{choices}",
  ],
  [
    "a switch between two choices",
    "\\printanswers\n",
    "\\question Pick\n\\begin{choices}\n\\choice One\n\n\\noprintanswers\n\n\\CorrectChoice Two\n\\end{choices}",
  ],
])("does not mark the correct choice after %s", async (_case, preamble, body) => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, examWith(preamble, body));
  expect((await drawn(editor, "Two")).weight).not.toBe("700");
});

it("draws each question's label from the format that holds at its opener", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    exam(
      "\\question Alpha\n\n\\qformat{\\thequestiontitle\\hfill}\n\n\\titledquestion{Proof} Gamma\n\\end{questions}\n\\begin{questions}\n\\titledquestion{Lemma} Delta\n\n\\noqformat\n\n\\titledquestion{Claim} Epsilon",
    ),
  );
  expect((await drawn(editor, "Alpha")).marker).toBe(DECIMAL);
  // The format is global: it holds into the next list, until the reset.
  expect((await drawn(editor, "Gamma")).marker).toBe('"Proof "');
  expect((await drawn(editor, "Delta")).marker).toBe('"Lemma "');
  expect((await drawn(editor, "Epsilon")).marker).toBe(DECIMAL);
});

it("marks a correct choice by the answer setting at its own opener", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    examWith(
      "\\printanswers\n",
      "\\question Pick\n\\begin{choices}\n\\CorrectChoice One\n\n\\noprintanswers\n\n\\CorrectChoice Two\n\\end{choices}",
    ),
  );
  expect((await drawn(editor, "One")).weight).toBe("700");
  expect((await drawn(editor, "Two")).weight).not.toBe("700");
});

it("numbers the questions after a call that only sets math", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    examWith(
      "\\newcommand{\\X}{\\mathbf{X}}\n\\newcommand{\\XX}{\\X\\X}\n",
      "\\question Alpha $\\XX$\n\\question Gamma",
    ),
  );
  expect((await drawn(editor, "Gamma")).marker).toBe(DECIMAL);
});

it.each([
  ["", "400"],
  ["\\blanktrue\n", "700"],
])("reads a declared flag's test as the flag (%s)", async (set, weight) => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    `\\documentclass{exam}\n\\newif\\ifblank\n\\begin{document}\n${set}\\ifblank{}\\printanswers\\fi\n\\begin{questions}\\question Pick.\\begin{choices}\\CorrectChoice Yes\\choice No\\end{choices}\\end{questions}\n\\end{document}\n`,
  );
  expect((await drawn(editor, "Yes")).weight).toBe(weight);
});

it("draws exam labels and withheld numbers inside a question, not enumerate levels", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    examWith(
      "\\usepackage{enumitem}\n",
      "\\question Alpha\n\\begin{enumerate}\n\\item One\n\\end{enumerate}\nText.\n\\begin{enumerate}[resume]\n\\item Two\n\\end{enumerate}\n\\begin{choices}\n\\choice Three\n\\end{choices}",
    ),
  );
  // An enumerate in a question is the first enumerate level: the list's own numbers.
  expect((await drawn(editor, "One")).marker).toBe("normal");
  expect((await drawn(editor, "Two")).marker).toBe('""');
  expect((await drawn(editor, "Three")).marker).toMatch(/upper-alpha/u);
});

const ARTICLE_COUNTERS = ["enumi", "enumii", "enumiii", "enumiv"];

it.each([1, 2, 3, 4])(
  "draws no number the reader withholds in a list at depth %i",
  async (depth) => {
    await using stack = new AsyncDisposableStack();
    const inner = `\\begin{enumerate}\n\\item A \\iftrue\\stepcounter{${ARTICLE_COUNTERS[depth - 1]}}\\fi\n\\item B\n\\end{enumerate}`;
    let body = inner;
    for (let level = depth - 1; level > 0; level--)
      body = `\\begin{enumerate}\n\\item Outer${level}\n${body}\n\\end{enumerate}`;
    const editor = await mount(
      stack,
      `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`,
    );
    const item = await vi.waitFor(() => {
      const found = [...editor.view.dom.querySelectorAll("li")].find(
        (li) => li.querySelector(":scope > p")?.textContent === "B",
      );
      expect(found?.getAttribute("data-latex-item-numbers")).toBe("unknown");
      return found!;
    });
    expect(getComputedStyle(item, "::marker").content).toBe('""');
  },
);

it.each(
  [
    ["questions", "\\ifprintanswers\\question[5] Hidden\\fi", "\\question", "exam"],
    ["enumerate", "\\iftrue\\item Hidden\\fi", "\\item", "article"],
    ["itemize", "\\iftrue\\item Hidden\\fi", "\\item", "article"],
  ].flatMap(([kind, lead, opener, documentClass]) =>
    ["Alpha", "Beta", "Gamma"].map(
      (word) => [kind!, lead!, word, opener!, documentClass!] as const,
    ),
  ),
)(
  "writes %s's lead %s once when Backspace lifts %s",
  async (kind, lead, word, opener, documentClass) => {
    await using stack = new AsyncDisposableStack();
    const document = (body: string) =>
      `\\documentclass{${documentClass}}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const editor = await mount(
      stack,
      document(
        `\\begin{${kind}}\n${lead}\n${opener} Alpha\n${opener} Beta\n${opener} Gamma\n\\end{${kind}}`,
      ),
    );
    select(editor, position(editor, word, true));
    await userEvent.keyboard("{Backspace}");
    // The word is its own paragraph now, and the lead stands once, on the first list.
    await vi.waitFor(() => expect(latest).not.toContain(`${opener} ${word}`));
    expect(latest).toMatch(new RegExp(`\\n${word}\\n`, "u"));
    expect(latest.split(lead)).toHaveLength(2);
    expect(latest).toContain(`\\begin{${kind}}\n${lead}\n`);
    expect(latest.indexOf(lead)).toBeLessThan(latest.indexOf(`\\end{${kind}}`));
  },
);

it.each(
  (
    [
      ["parts", "\\part", "[5]"],
      ["choices", "\\choice", ""],
      ["enumerate", "\\item", ""],
      ["itemize", "\\item", ""],
    ] as const
  ).flatMap(([kind, opener, points]) =>
    ["{Backspace}", "{Shift>}{Tab}{/Shift}"].map((key) => [kind, key, opener, points] as const),
  ),
)("keeps the nested %s lead with A when %s lifts B", async (kind, key, opener, points) => {
  await using stack = new AsyncDisposableStack();
  const lead = `\\ifprintanswers${opener}${points} Hidden\\fi`;
  const list = (body: string) => `\\begin{${kind}}\n${body}\n\\end{${kind}}`;
  const editor = await mount(
    stack,
    exam(`\\question Q\n${list(`${lead}\n${opener} A\n${opener} B\n${opener} C`)}`),
  );
  select(editor, position(editor, "B", true));
  await userEvent.keyboard(key);
  await vi.waitFor(() => expect(latest).toContain("\\question B"));
  const expected = (a: string, c: string) =>
    exam(
      `\\question Q\n${list(`${lead}\n${opener} ${a}`)}\n\\question B\n\n${list(`${opener} ${c}`)}`,
    );
  expect(latest).toBe(expected("A", "C"));
  for (const word of ["C", "A"]) {
    select(editor, position(editor, word));
    await userEvent.keyboard("x");
    await vi.waitFor(() => expect(latest).toBe(expected(word === "A" ? "Ax" : "A", "Cx")));
  }
});

it.each(["A", "C"])("keeps the sole nested lead when lifting %s leaves one list", async (word) => {
  await using stack = new AsyncDisposableStack();
  const lead = "\\ifprintanswers\\part[5] Hidden\\fi";
  const list = (items: string) => `\\begin{parts}\n${lead}\n${items}\n\\end{parts}`;
  const editor = await mount(stack, exam(`\\question Q\n${list("\\part A\n\\part B\n\\part C")}`));
  select(editor, position(editor, word, true));
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await vi.waitFor(() => expect(latest).toContain(`\\question ${word}`));
  expect(latest.split(lead)).toHaveLength(2);
  expect(latest).toContain(list(word === "A" ? "\\part B\n\\part C" : "\\part A\n\\part B"));
});

it.each([
  [
    "before the first question",
    "\\printanswers\n",
    "\\iftrue\\noprintanswers\\fi\n\\question Q\n\\begin{choices}\n\\CorrectChoice Yes\n\\choice No\n\\end{choices}",
    "400",
  ],
  [
    "before the first choice",
    "\\printanswers\n",
    "\\question Q\n\\begin{choices}\n\\iftrue\\noprintanswers\\fi\n\\CorrectChoice Yes\n\\choice No\n\\end{choices}",
    "400",
  ],
  [
    "proved, before the first choice",
    "\\printanswers\n",
    "\\question Q\n\\begin{choices}\n\\noprintanswers\n\\CorrectChoice Yes\n\\choice No\n\\end{choices}",
    "400",
  ],
  [
    "proved, turning answers on before the first choice",
    "",
    "\\question Q\n\\begin{choices}\n\\printanswers\n\\CorrectChoice Yes\n\\choice No\n\\end{choices}",
    "700",
  ],
])("reads an answer switch in a list's lead %s", async (_case, preamble, body, weight) => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, examWith(preamble, body));
  await vi.waitFor(async () => expect((await drawn(editor, "Yes")).weight).toBe(weight));
  const correct = editor.view.dom.querySelector("[data-latex-exam-correct]")!;
  const other = correct.nextElementSibling!;
  expect(
    getComputedStyle(correct, "::marker").color === getComputedStyle(other, "::marker").color,
  ).toBe(weight === "400");
});

it.each([
  [
    "a skipped negated true flag",
    "\\newif\\ifkey\\keytrue\n",
    "\\unless\\ifkey\\printanswers\\fi",
    "400",
  ],
  [
    "a skipped negated true flag across paragraphs",
    "\\newif\\ifkey\\keytrue\n",
    "\\unless\\ifkey\n\n\\printanswers\n\n\\fi",
    "400",
  ],
  [
    "the skipped else of a negated false flag",
    "\\newif\\ifkey\n",
    "\\unless\\ifkey\\else\\printanswers\\fi",
    "400",
  ],
  [
    "the active else of a negated true flag across paragraphs",
    "\\newif\\ifkey\\keytrue\n",
    "\\unless\\ifkey\n\n\\else\n\n\\printanswers\n\n\\fi",
    "700",
  ],
  [
    "a false flag's branch across paragraphs",
    "\\newif\\ifblank\n",
    "\\ifblank{}\n\n\\printanswers\n\n\\fi",
    "400",
  ],
  [
    "a false \\ifdraft across paragraphs",
    "\\newif\\ifdraft\n",
    "\\ifdraft\n\n\\printanswers\n\n\\fi",
    "400",
  ],
  [
    "a true flag's branch across paragraphs",
    "\\newif\\ifkey\n\\keytrue\n",
    "\\ifkey\n\n\\printanswers\n\n\\fi",
    "700",
  ],
  [
    "a flag declared in the same paragraph",
    "",
    "\\newif\\ifblank\\blanktrue\\ifblank{}\\printanswers\\fi",
    "400",
  ],
  [
    "a flag declared in an earlier paragraph",
    "",
    "\\newif\\ifkey\\keytrue\n\n\\ifkey\\printanswers\\fi",
    "700",
  ],
])("reads %s before an answer", async (_case, preamble, before, weight) => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    `\\documentclass{exam}\n${preamble}\\begin{document}\n${before}\n\n\\begin{questions}\n\\question Q\n\\begin{choices}\n\\CorrectChoice Yes\n\\choice No\n\\end{choices}\n\\end{questions}\n\\end{document}\n`,
  );
  await vi.waitFor(async () => expect((await drawn(editor, "Yes")).weight).toBe(weight));
});

it("numbers again from a readable \\setcounter after a conditional lead", async () => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(
    stack,
    exam(
      "\\ifprintanswers\\question[5] Hidden\\fi\n\\question Alpha \\setcounter{question}{9}\n\\question Beta",
    ),
  );
  expect((await drawn(editor, "Alpha")).marker).toBe('""');
  await vi.waitFor(() => expect(stepOf(editor, "Beta")).toMatch(/counter-set: \S+ 10/u));
  expect((await drawn(editor, "Beta")).marker).toBe(DECIMAL);
});
