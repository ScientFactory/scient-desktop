import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import { createMathRenderer } from "./scientTeX/mathRenderer";
import "./scient-latex.css";

function documentFor(body: string) {
  return createScientexSession(
    "\\documentclass{article}\n\\newcommand{\\V}[1]{\\mathrm{Var}(#1)}\n\\begin{document}\n" +
      body +
      "\n\\end{document}",
  );
}
function mounted(body: string, doc = documentFor(body), onInspectBlock?: (block: number) => void) {
  const host = document.createElement("div");
  host.style.cssText = "height:560px;width:720px";
  document.body.append(host);
  const view = mountInk(host, doc.paper, {
    ...(onInspectBlock ? { onInspectBlock } : {}),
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
  view.goToBlock(0);
  view.focus();
  const input = host.querySelector<HTMLTextAreaElement>("[data-ink-writing]")!;
  return {
    host,
    view,
    input,
    doc,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}
it("wraps unspaced text and keeps a single live input across edits", async () => {
  using f = mounted("汉字测试".repeat(100));
  expect(f.input.wrap).toBe("soft");
  expect(f.input.scrollWidth).toBeLessThanOrEqual(f.input.clientWidth + 1);
  expect(f.input.offsetHeight).toBeGreaterThan(60);
  await userEvent.keyboard("abc");
  expect(f.doc.source()).toContain("abc汉字");
  expect(document.activeElement).toBe(f.input);
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).not.toContain("abc");
});
it("maps the live caret after insertion and parks an ambiguous replacement", async () => {
  using f = mounted("Alpha one.\n\nBravo.");
  await userEvent.keyboard("{ArrowRight}");
  const next = documentFor("Inserted.\n\nAlpha one.\n\nBravo.");
  f.view.replaceDocument(next.paper);
  await userEvent.keyboard("Z");
  expect(next.source()).toContain("Inserted.\n\nAZlpha one.");
  const ambiguous = documentFor("AZlpha one.\n\nAZlpha one.");
  f.view.replaceDocument(ambiguous.paper);
  expect(document.activeElement).not.toBe(f.input);
});
it("retains both ends and direction of an unchanged field after a refresh", async () => {
  using f = mounted("Alpha one.\n\nBravo.");
  f.input.setSelectionRange(6, 9, "backward");
  const next = documentFor("Inserted.\n\nAlpha one.\n\nBravo.");
  f.view.replaceDocument(next.paper);
  expect([f.input.selectionStart, f.input.selectionEnd, f.input.selectionDirection]).toEqual([
    6,
    9,
    "backward",
  ]);
  await userEvent.keyboard("two");
  expect(next.source()).toContain("Alpha two.");
});

it("preserves generated operators while editing only the argument", () => {
  using f = mounted("Measure $\\V{x}$ here.");
  const formula = f.host.querySelector('[data-block="0"]')!;
  expect(formula.textContent).toContain("Var(x)");
  expect(formula.querySelector("[data-mathlive]")?.textContent).toBe("Var");
  const field = f.doc.paper.block(0).fields.findIndex((x) => x.text === "x");
  expect(f.doc.paper.replace(0, { block: 0, field, caret: 1 }, "y")).toBe(true);
  expect(f.doc.source()).toContain("Measure $\\V{y}$ here.");
});
it("leaves an unknown expression unresolved and clones cached MathML per field", () => {
  const render = createMathRenderer();
  expect(render("\\Unresolved{x}")).toBeNull();
  const formula = render("x+1")!;
  expect(formula.textContent).toBe("x+1");
  formula.dataset.inkField = "2";
  expect(render("x+1")!.dataset.inkField).toBeUndefined();
});

it("extends by one wrapped line rather than selecting the rest of the paragraph", async () => {
  using f = mounted("Some long sentence with several words. ".repeat(15) + "\n\nNext.");
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(f.input.selectionEnd).toBeGreaterThan(0);
  expect(f.input.selectionEnd).toBeLessThan(200);
});

it("retains vertical movement and the focused field in mixed paragraphs", async () => {
  const text = "Multiple lines of scientific text. ".repeat(15) + "with $x$ here.";
  using f = mounted(text);
  document.getSelection()!.collapse(activeRun(f.host).firstChild, 150);
  await userEvent.keyboard("{ArrowDown}");
  expect(f.input.selectionStart).toBeGreaterThan(150);
  expect(f.input.selectionStart).toBeLessThan(310);
  const caret = f.input.selectionStart;
  f.view.replaceDocument(documentFor("New.\n\n" + text).paper);
  expect(activeRun(f.host).closest<HTMLElement>("[data-block]")?.dataset.block).toBe("1");
  expect(document.getSelection()?.focusOffset).toBe(caret);
});

it("shows wrapped composition without prematurely changing source", () => {
  using f = mounted("Text.");
  const start = f.doc.source();
  f.input.dispatchEvent(new CompositionEvent("compositionstart"));
  f.input.value = "汉字测试".repeat(50);
  f.input.dispatchEvent(new InputEvent("input", { isComposing: true }));
  expect(f.doc.source()).toBe(start);
  expect(f.input.clientHeight).toBeGreaterThanOrEqual(f.input.scrollHeight - 1);
  f.input.dispatchEvent(new CompositionEvent("compositionend"));
  expect(f.doc.source()).toContain("汉字测试");
});

it("undoes a burst next to a formula as one edit", async () => {
  using f = mounted("First $x$ last.");
  const original = f.doc.source();
  await userEvent.keyboard("abc");
  expect(f.doc.source()).toContain("abcFirst");
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(original);
});

it("extends a native line selection across inline math and replaces it in one transaction", async () => {
  using f = mounted("First $x$ last.");
  const host = activeParagraph(f.host);
  const source = f.doc.source();
  await userEvent.keyboard("{End}{Shift>}{Home}{/Shift}");
  expect(activeParagraph(f.host)).toBe(host);
  const sel = document.getSelection()!;
  expect(sel.anchorNode?.textContent).toBe(" last.");
  expect(sel.focusNode?.textContent).toBe("First ");
  expect(f.view.readSelection().selectedText).toContain("last.");
  await userEvent.keyboard("New");
  expect(f.doc.source()).toBe(source.replace("First $x$ last.", "New"));
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(source);
});

it("uses the visible line boundary in a wrapped native paragraph", async () => {
  using f = mounted("Multiple lines of scientific prose. ".repeat(20));
  await userEvent.keyboard("{End}");
  expect(f.input.selectionStart).toBeGreaterThan(10);
  expect(f.input.selectionStart).toBeLessThan(150);
  await userEvent.keyboard("{Home}");
  expect(f.input.selectionStart).toBe(0);
});

it("retains only the focused mixed row outside the viewport and releases it on blur", () => {
  using f = mounted("First $x$ here.\n\n" + "Body paragraph.\n\n".repeat(500));
  const scroll = f.host.querySelector<HTMLElement>("[data-scient-ink]")!;
  const first = f.host.querySelector('[data-block="0"]')!;
  scroll.scrollTop = scroll.scrollHeight;
  scroll.dispatchEvent(new Event("scroll"));
  expect(first.isConnected).toBe(true);
  expect(f.host.querySelectorAll("[data-block]").length).toBeLessThan(100);
  activeParagraph(f.host).blur();
  scroll.dispatchEvent(new Event("scroll"));
  expect(first.isConnected).toBe(false);
});

function activeParagraph(host: HTMLElement) {
  const run = host.querySelector<HTMLElement>('[contenteditable="true"]');
  expect(run).toBeTruthy();
  expect(document.activeElement).toBe(run);
  return run!;
}

function activeRun(host: HTMLElement) {
  const paragraph = activeParagraph(host);
  const field = document
    .getSelection()
    ?.focusNode?.parentElement?.closest<HTMLElement>("[data-ink-field]");
  expect(field && paragraph.contains(field)).toBe(true);
  return field!;
}

it("keeps a native caret on each side of a formula without remounting during typing", async () => {
  using f = mounted("First $x$ last.");
  const run = activeRun(f.host);
  expect(run.textContent).toBe("First ");
  await userEvent.keyboard("abc");
  expect(activeRun(f.host)).toBe(run);
  expect(document.getSelection()?.focusOffset).toBe(3);
  document.getSelection()!.collapse(run.firstChild, run.textContent.length);
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(f.input);
  expect(f.input.value).toBe("x");
  await userEvent.keyboard("{Escape}");
  expect(activeRun(f.host).textContent).toBe(" last.");
  await userEvent.keyboard("!");
  expect(f.doc.source()).toContain("abcFirst $x$! last.");
  expect(f.host.querySelectorAll('[contenteditable="true"]')).toHaveLength(1);
});

it("edits the text of emphasis and leaves citation markup untouched", async () => {
  using f = mounted("Read \\emph{carefully} before \\cite{key} here.");
  const field = Array.from(f.host.querySelectorAll<HTMLElement>("[data-ink-field]")).find(
    (e) => e.textContent === "carefully",
  )!;
  await userEvent.click(field);
  const run = activeRun(f.host);
  expect(run.textContent).toBe("carefully");
  document.getSelection()!.setBaseAndExtent(run.firstChild!, 0, run.firstChild!, 9);
  await userEvent.keyboard("well");
  expect(f.doc.source()).toContain("Read \\emph{well} before \\cite{key} here.");
  expect(f.host.querySelector("math [contenteditable], a [contenteditable]")).toBeNull();
});

it("isolates an IME draft at the start of a styled field and restores its neighbors", () => {
  using f = mounted("The \\emph{result} is $x+1$.");
  const row = activeParagraph(f.host);
  const first = activeRun(f.host);
  const styled = row.querySelector("em [data-ink-field]")!;
  document.getSelection()!.collapse(styled.firstChild, 0);
  row.dispatchEvent(new CompositionEvent("compositionstart"));
  expect(first.isContentEditable).toBe(false);
  expect(row.querySelector("math")!.parentElement!.isContentEditable).toBe(false);
  styled.firstChild!.textContent = "検証result";
  document.getSelection()!.collapse(styled.firstChild, 2);
  row.dispatchEvent(new CompositionEvent("compositionend", { data: "検証" }));
  expect(f.doc.source()).toContain("The \\emph{検証result} is $x+1$.");
  expect(first.isContentEditable).toBe(true);
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toContain("The \\emph{result} is $x+1$.");
});

it("publishes mixed composition once and remaps the focused paragraph", () => {
  using f = mounted("Results $x$ here.");
  const run = activeRun(f.host);
  const start = f.doc.source();
  activeParagraph(f.host).dispatchEvent(new CompositionEvent("compositionstart"));
  run.firstChild!.textContent = "試験Results ";
  document.getSelection()?.collapse(run.firstChild, 2);
  activeParagraph(f.host).dispatchEvent(new InputEvent("input", { isComposing: true }));
  expect(f.doc.source()).toBe(start);
  activeParagraph(f.host).dispatchEvent(new CompositionEvent("compositionend"));
  expect(f.doc.source()).toContain("試験Results $x$ here.");
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(start);
  f.view.replaceDocument(documentFor("Results $x$ here.\n\nResults $x$ here.").paper);
  expect(f.host.querySelector("[contenteditable]")).toBeNull();
  expect(document.activeElement).not.toBe(f.input);
});

it("copies and cuts through the source-aware clipboard and honors read-only mode", () => {
  using f = mounted("First $x$ last.");
  const run = activeRun(f.host);
  document.getSelection()!.setBaseAndExtent(run.firstChild!, 4, run.firstChild!, 1);
  const clipboardData = new DataTransfer();
  activeParagraph(f.host).dispatchEvent(
    new ClipboardEvent("cut", { clipboardData, cancelable: true }),
  );
  expect(clipboardData.getData("text/plain")).toBe("irs");
  expect(f.doc.source()).toContain("Ft $x$ last.");
  activeParagraph(f.host).dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, cancelable: true }),
  );
  expect(f.doc.source()).toContain("First $x$ last.");
  f.view.setReadOnly(true);
  expect(f.host.querySelector("[contenteditable]")).toBeNull();
  expect(f.input.readOnly).toBe(true);
  f.view.setReadOnly(false);
  expect(activeRun(f.host).textContent).toBe("First ");
});

it("routes a multiline paste through source editing without collapsing line breaks", () => {
  using f = mounted("First $x$ last.");
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "One.\r\n\r\nTwo. ");
  clipboardData.setData("text/html", "<b>Misleading</b>");
  activeParagraph(f.host).dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, cancelable: true }),
  );
  expect(f.doc.source()).toContain("One.\n\nTwo. First $x$ last.");
});

it("retains a mixed selection when the wrapping width changes", async () => {
  using f = mounted("First $x$ last.");
  const run = activeRun(f.host);
  document.getSelection()!.setBaseAndExtent(run.firstChild!, 5, run.firstChild!, 2);
  await expect.poll(() => f.input.selectionStart).toBe(2);
  f.view.refreshGeneratedContent();
  expect(activeRun(f.host).textContent).toBe("First ");
  expect(document.getSelection()?.toString()).toBe("rst");
  await userEvent.keyboard("nd");
  expect(f.doc.source()).toContain("Find $x$ last.");
});

it("splits a paragraph beside math and restores the original with Undo", async () => {
  using f = mounted("First $x$ last.");
  const start = f.doc.source();
  document.getSelection()!.collapse(activeRun(f.host).firstChild, 6);
  await userEvent.keyboard("{Enter}");
  expect(f.doc.source()).toMatch(/First *\n\n *\$x\$ last\./u);
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(start);
});

it("escapes a literal ampersand and keeps typing on the same side of math", async () => {
  using f = mounted("First $x$ last.");
  await userEvent.keyboard("R&D ");
  expect(f.doc.source()).toContain("R\\&D First $x$ last.");
});

it("keeps inline markup intact when a paragraph paste cannot safely split a group", () => {
  using f = mounted("\\emph{First} $x$ last.");
  const original = f.doc.source();
  const run = activeRun(f.host);
  document.getSelection()!.collapse(run.firstChild, 2);
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "A\n\nB");
  activeParagraph(f.host).dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, cancelable: true }),
  );
  expect(f.doc.source()).toBe(original);
  expect(f.input.value).toBe("FiA\n\nBrst");
  expect(run.textContent).toBe("First");
  expect(document.activeElement).toBe(f.input);
  f.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(activeRun(f.host).textContent).toBe("First");
});

it("maps a click in the first-line indent to the first run, even above a closer second line", async () => {
  using f = mounted("First line \\emph{second} $x$.");
  const run = activeRun(f.host);
  const row = run.closest<HTMLElement>("[data-block]")!;
  row.style.textIndent = "4em";
  const second = row.querySelector<HTMLElement>('[data-ink-field="1"]')!;
  second.style.display = "block";
  second.style.textIndent = "0";
  const first = run.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  expect(first.left - box.left).toBeGreaterThan(second.getBoundingClientRect().top - first.top);
  row.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      clientX: box.left + 2,
      clientY: first.top + first.height / 2,
    }),
  );
  await userEvent.keyboard("Z");
  expect(f.doc.source()).toContain("ZFirst line");
});

it("crosses inline math by visual line for Down, Up and Shift+Down", async () => {
  using f = mounted("Short $x$ " + "scientific prose ".repeat(30) + "\n\nEnd.");
  document.getSelection()!.collapse(activeRun(f.host).firstChild, 2);
  await userEvent.keyboard("{ArrowDown}");
  expect(activeRun(f.host).textContent).toContain("scientific");
  expect(f.view.readSelection().selectionStart).toBeGreaterThan(10);
  await userEvent.keyboard("{ArrowUp}");
  expect(activeRun(f.host).textContent).toBe("Short ");
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(f.view.readSelection().selectionRange?.to.block).toBe(0);
  expect(f.view.readSelection().selectedText).toContain("scientific");
});

it("finishes pending composition on focus transfer and stays editable after window blur", async () => {
  using f = mounted("First $x$ last.");
  const run = activeRun(f.host);
  activeParagraph(f.host).dispatchEvent(new FocusEvent("blur"));
  expect(activeRun(f.host)).toBe(run);
  activeParagraph(f.host).dispatchEvent(new CompositionEvent("compositionstart"));
  run.firstChild!.textContent = "字First ";
  document.getSelection()!.collapse(run.firstChild, 1);
  activeParagraph(f.host).dispatchEvent(new InputEvent("input", { isComposing: true }));
  activeParagraph(f.host).blur();
  expect(f.view.state()).toBe("clean");
  expect(f.doc.source()).toContain("字First $x$ last.");
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toContain("First $x$ last.");
});

it("splits mixed prose before a citation without swallowing the command", async () => {
  using f = mounted("Read this. Then \\cite{key} here.");
  document.getSelection()!.collapse(activeRun(f.host).firstChild, 10);
  await userEvent.keyboard("{Enter}");
  expect(f.doc.source()).toContain("Read this.\n\n Then \\cite{key} here.");
});

it("keeps the same text host beside a footnote and a page reference", async () => {
  using f = mounted(
    "First \\footnote{A note.} See \\pageref{result}.\n\n\\section{Results}\\label{result}",
  );
  const run = activeRun(f.host);
  await userEvent.keyboard("abc");
  expect(f.doc.source()).toContain("abcFirst \\footnote{A note.} See \\pageref{result}.");
  expect(activeRun(f.host)).toBe(run);
});

it("places recovery beside the current run on a later page", () => {
  using f = mounted("Some text.\n\n".repeat(160) + "\\emph{First} $x$ last.");
  f.view.goToBlock(160);
  const run = activeRun(f.host);
  const scroll = f.host.querySelector<HTMLElement>("[data-scient-ink]")!;
  const top = scroll.scrollTop;
  expect(top).toBeGreaterThan(500);
  document.getSelection()!.collapse(run.firstChild, 2);
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "A\n\nB");
  activeParagraph(f.host).dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, cancelable: true }),
  );
  const rect = f.input.getBoundingClientRect();
  expect(rect.top).toBeGreaterThanOrEqual(scroll.getBoundingClientRect().top);
  expect(rect.bottom).toBeLessThanOrEqual(scroll.getBoundingClientRect().bottom);
  expect(scroll.scrollTop).toBe(top);
});

it("retains an empty paragraph when splitting at the leading edge of mixed prose", async () => {
  using f = mounted("Read \\emph{this} here.");
  const original = f.doc.source();
  await userEvent.keyboard("{Enter}");
  expect(f.doc.source()).toBe(original.replace("Read ", "\n\nRead "));
  await userEvent.keyboard("More ");
  expect(f.doc.source()).toContain("More Read \\emph{this} here.");
});

it("keeps a partially visible paragraph still when a visible line is edited", async () => {
  using f = mounted("Long passage. ".repeat(700) + "with $x$ here.");
  const scroll = f.host.querySelector<HTMLElement>("[data-scient-ink]")!;
  scroll.scrollTop = 300;
  scroll.dispatchEvent(new Event("scroll"));
  const rect = scroll.getBoundingClientRect();
  const run = activeRun(f.host);
  const top = scroll.scrollTop;
  run.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      clientX: rect.left + 180,
      clientY: rect.top + 80,
    }),
  );
  await userEvent.keyboard("Z");
  expect(f.doc.source()).toContain("Z");
  expect(scroll.scrollTop).toBe(top);
});

it("keeps the focused run through sparse citation refreshes and remeasures its height", async () => {
  const body = "Results \\cite{key} here.\n\n" + "Later paragraph.\n\n".repeat(100);
  const doc = documentFor(body);
  const subscribe = doc.paper.subscribe.bind(doc.paper);
  // Reproduce the compiler's sparse notification for a distant dependency.
  doc.paper.subscribe = (listener) =>
    subscribe((point) => listener(point, 0, doc.paper.length, [0, 90]));
  using f = mounted(body, doc);
  const run = activeRun(f.host);
  const row = run.closest<HTMLElement>("[data-block]")!;
  const height = row.offsetHeight;
  const prefix = "An additional measurement. ".repeat(8);
  run.firstChild!.textContent = prefix + run.textContent;
  document.getSelection()!.collapse(run.firstChild, prefix.length);
  activeParagraph(f.host).dispatchEvent(
    new InputEvent("input", { inputType: "insertText", data: prefix }),
  );
  expect(activeRun(f.host)).toBe(run);
  expect(row.offsetHeight).toBeGreaterThan(height);
  await userEvent.keyboard("Z");
  expect(f.doc.source()).toContain(prefix + "ZResults \\cite{key} here.");
});

it("edits both edges of a paragraph without absorbing inline objects", async () => {
  for (const [body, key, expected] of [
    ["$x$ here.", "Home", "Q$x$ here."],
    ["\\cite{k} here.", "Home", "Q\\cite{k} here."],
    ["We write $x$", "End", "We write $x$Q"],
    ["As shown.\\footnote{A note.}", "End", "As shown.\\footnote{A note.}Q"],
  ] as const) {
    using f = mounted(body);
    const original = f.doc.source();
    await userEvent.keyboard("{" + key + "}Q");
    expect(f.doc.source()).toBe(original.replace(body, expected));
    expect(f.view.history(false)).toBe(true);
    expect(f.doc.source()).toBe(original);
  }
});

it("keeps the Hebrew visual direction when moving past inline math", async () => {
  using f = mounted("שלום $x$ עולם טוב");
  const row = activeParagraph(f.host);
  const after = row.querySelector('[data-ink-field="2"]')!;
  document.getSelection()!.collapse(after.firstChild, 0);
  await userEvent.keyboard("{ArrowLeft}Q");
  expect(f.doc.source()).toContain("שלום $x$ Qעולם טוב");
});

it("restores a cancelled cross-formula selection, even when retyping its first letter", async () => {
  using f = mounted("Read $x$ before $y$ end.");
  const original = f.doc.source();
  const row = activeParagraph(f.host);
  const first = activeRun(f.host);
  const end = row.querySelector('[data-ink-field="2"]')!;
  document.getSelection()!.setBaseAndExtent(first.firstChild!, 2, end.firstChild!, 4);
  row.dispatchEvent(new CompositionEvent("compositionstart"));
  first.firstChild!.textContent = "Reniad ";
  row.dispatchEvent(new InputEvent("input", { isComposing: true, data: "ni" }));
  row.dispatchEvent(new CompositionEvent("compositionend"));
  expect(f.doc.source()).toBe(original);
  await userEvent.keyboard("abc");
  expect(f.doc.source()).toContain("Reabcore $y$ end.");
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(original);
});

it("splits at a selected formula and restores the exact delimiters with Undo", async () => {
  using f = mounted("Read $x$ before $y$ end.");
  const original = f.doc.source();
  const row = activeParagraph(f.host);
  const end = row.querySelector('[data-ink-field="2"]')!;
  document.getSelection()!.setBaseAndExtent(activeRun(f.host).firstChild!, 2, end.firstChild!, 4);
  await userEvent.keyboard("{Enter}");
  expect(f.doc.source()).toContain("Re\n\nore $y$ end.");
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(original);
});

it("quotes plain clipboard punctuation while preserving the surrounding math", () => {
  using f = mounted("First $x$ last.");
  const before = f.doc.source();
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "R&D at 50% ");
  activeParagraph(f.host).dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, cancelable: true }),
  );
  expect(f.doc.source()).toBe(before.replace("First", "R\\&D at 50\\% First"));
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(before);
});

it("joins literal paragraph edges without changing a distant formula or citation", async () => {
  using f = mounted("One $x$ with \\cite{k}.\n\nNext sentence.");
  const original = f.doc.source();
  const point = { block: 1, field: 0, caret: 0 };
  f.view.goToBlock(1);
  f.view.focus();
  expect(f.view.readSelection().active).toEqual(point);
  await userEvent.keyboard("{Backspace}Q");
  expect(f.doc.source()).toBe(original.replace(".\n\nNext", ".QNext"));
  expect(f.view.history(false)).toBe(true);
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(original);
});

it("splits literal prose next to an opaque command and reopens at the same text", async () => {
  using f = mounted("One \\unknowncmd{a} with ordinary text here.");
  const before = f.doc.source();
  const field = Array.from(activeParagraph(f.host).querySelectorAll("[data-ink-field]")).find(
    (node) => node.textContent.includes("ordinary"),
  )!;
  document.getSelection()!.collapse(field.firstChild, field.textContent.indexOf("ordinary"));
  await userEvent.keyboard("{Enter}Q");
  const expected = before.replace("ordinary", "\n\nQordinary");
  expect(f.doc.source()).toBe(expected);
  const reopened = createScientexSession(expected);
  expect(reopened.paper.length).toBe(2);
  expect(reopened.paper.block(1).fields[0]?.text).toBe("Qordinary text here.");
  expect(f.view.history(false)).toBe(true);
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(before);
});

it("preserves journal affiliations, title math and unknown commands without guessing their meaning", async () => {
  const source = [
    "\\documentclass{revtex4-2}",
    "\\begin{document}",
    "\\title{Energy $x^2$ and \\unknown{wave}}",
    "\\author{Ada}",
    "\\affiliation{Lab}",
    "\\author{Bob}",
    "\\maketitle",
    "Text.",
    "\\end{document}",
  ].join("\n");
  const inspected: number[] = [];
  using f = mounted("", createScientexSession(source), (block) => inspected.push(block));
  const lines = Array.from(f.host.querySelectorAll("[data-ink-title-line]"));
  expect(lines[0]?.querySelector("math")).toBeTruthy();
  expect(lines[0]?.textContent).toContain("\\unknown");
  expect(lines.slice(1).map((line) => line.textContent)).toEqual(["Ada", "Lab", "Bob"]);
  await userEvent.click(lines[2]!);
  expect(inspected).toHaveLength(1);
  expect(f.doc.blockSource(inspected[0]!)?.source).toBe("\\affiliation{Lab}");
  expect(f.doc.source()).toBe(source);
});

it("moves vertically between rich paragraphs and preserves the selection anchor", async () => {
  using f = mounted("First $x$ line.\n\nSecond $y$ line.");
  document.getSelection()!.collapse(activeRun(f.host).firstChild, 3);
  await expect.poll(() => f.input.selectionStart).toBe(3);
  await userEvent.keyboard("{ArrowDown}");
  expect(f.view.readSelection().active?.block).toBe(1);
  const end = f.view.readSelection().selectionStart;
  expect(end).toBeGreaterThan(0);
  await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
  const range = f.view.readSelection().selectionRange;
  expect(range?.from.block).toBe(0);
  expect(range?.to).toMatchObject({ block: 1, field: 0, caret: end });
});

it.each([
  ["en", "The energy $\\alpha$ holds as \\cite{einstein05}."],
  ["he", "האנרגיה $\\alpha$ נשמרת \\emph{English} כאן \\cite{einstein05}."],
])(
  "puts the caret on the clicked side of a narrow character or an object (%s)",
  async (language, body) => {
    using f = mounted(body);
    const rtl = language === "he";
    // A right-to-left line starts beyond the test viewport.
    const left = rtl ? -340 : 0;
    f.host.style.marginLeft = left + "px";
    await document.fonts.ready;
    const row = activeParagraph(f.host);
    const runs = Array.from(row.querySelectorAll<HTMLElement>("span[data-ink-field]"));
    const [first, second] = runs;
    function click(x: number, y: number) {
      const target = document.elementFromPoint(x, y)!;
      target.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, clientX: x, clientY: y }),
      );
      const { active, selectionStart } = f.view.readSelection();
      return [active?.field, selectionStart];
    }
    const field = (run: HTMLElement) => Number(run.dataset.inkField);
    const last = first!.textContent.length - 1;
    function space() {
      const range = document.createRange();
      range.setStart(first!.firstChild!, last);
      range.setEnd(first!.firstChild!, last + 1);
      return range.getBoundingClientRect();
    }
    // Put the middle of the narrow space at .3 of a pixel, so that both
    // clicks fall in the same whole pixel but on different halves of it.
    const before = space();
    f.host.style.marginLeft =
      left + 1.3 - ((((before.left + before.width / 2) % 1) + 1) % 1) + "px";
    const box = space();
    const middle = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    expect(click(middle - 0.2, y)).toEqual([field(first!), rtl ? last + 1 : last]);
    expect(click(middle + 0.4, y)).toEqual([field(first!), rtl ? last : last + 1]);

    // Each half of an object leads to the text on that side of it.
    const end = first!.textContent.length;
    const math = row.querySelector("math")!.getBoundingClientRect();
    const sides = [
      [field(first!), end],
      [field(second!), 0],
    ];
    if (rtl) sides.reverse();
    expect(click(math.left + math.width * 0.2, y)).toEqual(sides[0]);
    expect(click(math.left + math.width * 0.8, y)).toEqual(sides[1]);
  },
);

it("keeps a citation click on its own line", async () => {
  using f = mounted("Short text " + "and words ".repeat(12) + "$x+1$ \\cite{einstein05}.");
  const row = activeParagraph(f.host);
  const citation = row.querySelector<HTMLElement>("[data-ink-citation]")!;
  // Keep the closest line above the citation nearer than its own neighbors.
  citation.style.paddingInline = "8em";
  const box = citation.getBoundingClientRect();
  const fields = Array.from(row.querySelectorAll<HTMLElement>("span[data-ink-field]"));
  citation.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      clientX: box.left + box.width * 0.7,
      clientY: box.top + box.height / 2,
    }),
  );
  expect(f.view.readSelection().active).toMatchObject({
    field: Number(fields.at(-1)!.dataset.inkField),
    caret: 0,
  });
});

it("keeps a selection that moved on before the hidden input reported its last change", () => {
  using f = mounted("אב $x$ גד");
  const row = activeParagraph(f.host);
  const first = activeRun(f.host).firstChild!;
  const after = row.querySelector('[data-ink-field="2"]')!.firstChild!;
  const sel = document.getSelection()!;
  sel.setBaseAndExtent(first, 1, first, 3);
  row.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true }));
  expect(f.input.selectionEnd).toBe(3);
  sel.extend(after, 1);
  f.input.dispatchEvent(new Event("selectionchange", { bubbles: true }));
  expect(sel.focusNode).toBe(after);
  expect(f.view.readSelection().selectedText).toBe("ב x ");
});

it("traverses an inline formula in both visual directions inside Hebrew prose", async () => {
  using f = mounted("לפני $xy$ אחרי.");
  const first = activeRun(f.host).firstChild!;
  document.getSelection()!.collapse(first, first.textContent!.length);
  const at = () => {
    const { active, selectionStart } = f.view.readSelection();
    return [active?.field, selectionStart];
  };
  for (const caret of [2, 1, 0]) {
    await userEvent.keyboard("{ArrowLeft}");
    expect(at()).toEqual([1, caret]);
  }
  await userEvent.keyboard("{ArrowLeft}");
  expect(at()).toEqual([2, 0]);
  for (const caret of [0, 1, 2]) {
    await userEvent.keyboard("{ArrowRight}");
    expect(at()).toEqual([1, caret]);
  }
  await userEvent.keyboard("{ArrowRight}");
  expect(at()).toEqual([0, "לפני ".length]);
  expect(f.doc.paper.canUndo).toBe(false);
});

it("takes paragraph direction from prose even when a formula comes first", async () => {
  using f = mounted("$\\alpha$ פותחת את הפסקה.");
  const row = activeParagraph(f.host);
  expect(getComputedStyle(row).direction).toBe("rtl");
  expect(getComputedStyle(row.querySelector("math")!).direction).toBe("ltr");
  const after = Array.from(row.querySelectorAll("[data-ink-field]")).find((el) =>
    el.textContent.includes("פותחת"),
  )!;
  document.getSelection()!.collapse(after.firstChild!, 0);
  await userEvent.keyboard("{ArrowRight}Z");
  expect(f.doc.source()).toContain("Z$\\alpha$ פותחת את הפסקה.");
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(documentFor("$\\alpha$ פותחת את הפסקה.").source());
});

it("edits a native Hebrew paragraph without rewriting its English, math or citation", async () => {
  const body = "שלום \\emph{English} עם $x^2$ לפי \\cite{key} כאן.";
  using f = mounted(body);
  const before = f.doc.source();
  expect(document.activeElement).toBe(f.host.querySelector('[contenteditable="true"]'));
  await userEvent.keyboard("אב");
  const edited = before.replace(body, "אב" + body);
  expect(f.doc.source()).toBe(edited);
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(before);
  expect(f.view.history(true)).toBe(true);
  expect(f.doc.source()).toBe(edited);
  using fresh = mounted("אב" + body);
  expect(f.doc.paper.block(0).tree).toEqual(fresh.doc.paper.block(0).tree);
});

// The browser adds pasted text to the hidden field itself, except in a live paragraph.
async function copyAndPaste(text: string, paste: () => Promise<void>) {
  const other = document.createElement("textarea");
  document.body.append(other);
  other.value = text;
  other.select();
  await userEvent.copy();
  other.remove();
  await paste();
}

it.each([
  ["heading", "\\section{Methods used}\n\nText.", "Methods used", "Methods", "One. Two."],
  [
    "caption",
    "\\begin{table}\n\\caption{Methods used}\n\\begin{tabular}{ll}\nA & B\n\\end{tabular}\n\\end{table}",
    "Methods used",
    "Methods",
    "One. Two.",
  ],
  ["paragraph", "Methods used.", "Methods used.", "Methods", "One.\n\nTwo."],
])("keeps the words of paragraphs pasted in a %s", async (_, body, words, before, pasted) => {
  using f = mounted(body);
  const original = f.doc.source();
  await copyAndPaste("One.\n\nTwo.", async () => {
    const field = [...f.host.querySelectorAll<HTMLElement>("[data-ink-field]")].find(
      (element) => element.textContent === words,
    )!;
    await userEvent.click(field);
    if (document.activeElement === f.input) f.input.setSelectionRange(before.length, before.length);
    else document.getSelection()!.collapse(field.firstChild, before.length);
    await userEvent.paste();
  });
  await expect
    .poll(() => f.doc.source())
    .toBe(original.replace(words, before + pasted + words.slice(before.length)));
  expect(f.view.state()).toBe("clean");
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(original);
});

it("pastes the text of a selection that ends inside a list", async () => {
  using f = mounted(
    "Intro text.\n\n\\begin{itemize}\n\\item One\n\\item Two\n\\end{itemize}\n\nEnd.",
  );
  const original = f.doc.source();
  f.input.setSelectionRange(6, 6);
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(f.view.readSelection().selectedText).toBe("text.\n\n");
  await userEvent.copy();
  f.view.goToBlock(2);
  f.view.focus();
  await userEvent.paste();
  await expect.poll(() => f.doc.source()).toBe(original.replace("End.", "text.\n\nEnd."));
  expect(f.view.history(false)).toBe(true);
  expect(f.doc.source()).toBe(original);
});
