import { render as _fixtureRender, type Screen, act, fakeTimers } from "../../../test/render";
import { useLayoutEffect, useState, type ReactNode } from "react";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";
import { Editor } from "@tiptap/core";
import type { MathfieldElement } from "mathlive";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
const readiness = vi.hoisted(() => ({ hold: false }));
vi.mock("./mathFieldReadiness", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mathFieldReadiness")>();
  return {
    observeMathFieldReadiness: (...args: Parameters<typeof actual.observeMathFieldReadiness>) =>
      readiness.hold ? () => {} : actual.observeMathFieldReadiness(...args),
  };
});

import { LatexVisualEditor } from "./LatexVisualEditor";
import { batch, click, press } from "./latexCdpInput.testkit";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { heldKeys, retireHeldKey } from "./equationCheckpoint";
import { readStoredRecovery, removeRecovery } from "./visualRecovery";
import { pagedLayoutSettled } from "./latexPagedGeometry";
import { clearVisualDraft } from "./visualDrafts";
import { mathReadingPreviewReady } from "./mathReadingPreview";
import { viewportInk } from "./latexViewportInk";
import "./scient-latex.css";

const draftKey = "synthetic-math-reading-node-qualification";
const advanceAdmissionClock = async (ms = 32) => {
  await act(() => vi.advanceTimersByTimeAsync(ms));
};

const readers = (_fixture: _Fixture) => [
  ..._fixture.host.querySelectorAll<HTMLElement>("[data-math-reading-view]"),
];
const editor = (_fixture: _Fixture) =>
  (_fixture.host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
/** Selects the formula at `index` without a click, as inserting one from a menu does. */
function selectFormula(_fixture: _Fixture, index: number) {
  const positions: number[] = [];
  editor(_fixture).state.doc.descendants((node, position) => {
    if (node.type.name === "latexInlineMath" || node.type.name === "latexDisplayMath")
      positions.push(position);
  });
  editor(_fixture).commands.setNodeSelection(positions[index]!);
}

async function _cleanupFixture0(_fixture: _Fixture) {
  readiness.hold = false;
  await _fixture.root0?.unmount();
  const recovery = readStoredRecovery(draftKey);
  if (recovery) removeRecovery(draftKey, recovery);
  for (const row of await heldKeys(draftKey)) await retireHeldKey(row);
  _fixture.host?.remove();
  clearVisualDraft(draftKey);
}

it("protects the pending equation from typing, IME, paste and drop without changing source", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  await mount(_fixture, "Before $x+y$ after.");
  const original = _fixture.source;
  const model = editor(_fixture).state.doc;
  const reading = readers(_fixture)[0]!;
  readiness.hold = true;
  await userEvent.click(reading.querySelector<HTMLElement>(".scient-latex-mathfield")!);
  await vi.waitFor(async () => expect(reading.querySelector("math-field")).toBeTruthy());
  expect(document.activeElement).toBe(reading.querySelector(".scient-latex-math-receiver"));
  expect((document.activeElement as HTMLElement).isContentEditable).toBe(false);
  const data = new DataTransfer();
  data.setData("text/plain", "replacement");
  const events = [
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
    new CompositionEvent("compositionstart", { data: "字", bubbles: true, cancelable: true }),
    new InputEvent("beforeinput", {
      data: "字",
      inputType: "insertCompositionText",
      bubbles: true,
      cancelable: true,
    }),
  ];
  for (const event of events) {
    editor(_fixture).view.dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  await userEvent.keyboard("q");
  await advanceAdmissionClock();
  expect(_fixture.source).toBe(original);
  expect(editor(_fixture).state.doc).toBe(model);
  document.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true }));
  editor(_fixture).commands.setTextSelection(2);
  await advanceAdmissionClock();
  expect(reading.querySelector("math-field")).toBeNull();
});

// SCIENT-FORK:START — exercises the private admission fixture with real browser input
async function denominator(f: _Fixture, digit: Element) {
  // Sample a settled target and verify that the real pointer reached it.
  // The key is still delivered in the same CDP batch as the click.
  await vi.waitFor(async () => {
    await advanceAdmissionClock();
    expect(pagedLayoutSettled(editor(f).view)).toBe(true);
  });
  const rect = digit.getBoundingClientRect();
  let hit = false;
  f.host.addEventListener(
    "pointerdown",
    (e) => {
      hit = (digit.getRootNode() as ShadowRoot)
        .elementsFromPoint(e.clientX, e.clientY)
        .includes(digit);
    },
    { once: true, capture: true },
  );
  return { rect, hit: () => hit };
}

it("inserts an immediate key once at the clicked denominator, before another frame", async () => {
  await using fixture = _createFixture();
  fixture.cleanup.defer(() => _cleanupFixture0(fixture));
  await mount(fixture, "Before.\n\\[ T_n = \\frac{n(n+1)}{2}. \\]\nAfter.");
  const original = fixture.source;
  const preview = readers(fixture)[0]!.querySelector(".scient-latex-math-preview")!;
  const sheet = preview.shadowRoot!.querySelector("style")!;
  const host = readers(fixture)[0]!;
  const digit = [...(preview.shadowRoot ?? preview).querySelectorAll("*")].find(
    (element) => !element.children.length && element.textContent === "2",
  )!;
  const { rect, hit } = await denominator(fixture, digit);
  await batch([
    ...click(rect.left + 0.8 * rect.width, rect.top + 0.55 * rect.height),
    ...press("7", "Digit7", 55, { text: "7" }),
  ]);
  expect(hit()).toBe(true);
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(fixture.source).toBe(original.replace("{2}", "{27}")));
  const transferred = host.querySelector(".scient-latex-math-preview")!.shadowRoot!;
  expect(transferred.querySelector("style")).toBe(sheet);
  expect(transferred.contains(digit)).toBe(true);
  expect(preview.shadowRoot!.childElementCount).toBe(0);
  expect(await heldKeys(draftKey)).toEqual([]);
  expect(readStoredRecovery(draftKey)).toBeNull();
});
it.each([
  String.raw`\[ T=\rate{n}{2} \]`,
  String.raw`\begin{align} T&=\sum_{\substack{i\\\cdot\vspace{-2pt}\\j}}\rate{n}{2}\\ U&=v\end{align}`,
  String.raw`\begin{equation}\begin{split}T&=\rate{n}{2}\\ U&=v\end{split}\end{equation}`,
  String.raw`\begin{subequations}\begin{eqnarray} T&=&\rate{n}{2}\label{aa}\\ U&=&v\label{bb}\end{eqnarray}\end{subequations}`,
])("publishes an aliased fraction edit without expanding %s", async (formula) => {
  await using f = _createFixture();
  f.cleanup.defer(() => _cleanupFixture0(f));
  await mount(
    f,
    String.raw`Before.
${formula}
After.`,
    String.raw`\newcommand{\ratio}[2]{\frac{#1}{#2}}
\let\rate=\ratio`,
  );
  const original = f.source;
  const host = readers(f)[0]!;
  const preview = host.querySelector(".scient-latex-math-preview")!;
  const digit = [...preview.shadowRoot!.querySelectorAll("*")].find(
    (element) => !element.children.length && element.textContent === "2",
  )!;
  const { rect, hit } = await denominator(f, digit);
  await batch([
    ...click(rect.left + rect.width * 0.8, rect.top + rect.height * 0.55),
    ...press("7", "Digit7", 55, { text: "7" }),
  ]);
  expect(hit()).toBe(true);
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(f.source).toBe(original.replace("\\rate{n}{2}", "\\rate{n}{27}")));
  expect(host.querySelector<MathfieldElement>("math-field")!.hasFocus()).toBe(true);
  expect(await heldKeys(draftKey)).toEqual([]);
});

it.each([
  ["\\rate[3]{\\eval{2}}", "\\rate[3]{\\eval{27}}"],
  ["\\eval[2]{5}", "\\eval[2]{57}"],
  ["\\rate{2}\\agt 1", "\\rate{27}\\agt 1"],
  ["\\normalized[3]{2}", "\\normalized[3]{27}"],
  ["\\atpoint[2]{5}", "\\atpoint[2]{57}"],
  ["2+X_{\\Cdot}", "27+X_{\\Cdot}"],
  ["2+\\di Q", "27+\\di Q"],
  ["\\SI{2}{\\kelvin}", "\\SI{27}{\\kelvin}"],
] as const)("keeps the optional call and original definition for %s", async (formula, edited) => {
  await using f = _createFixture();
  f.cleanup.defer(() => _cleanupFixture0(f));
  await mount(
    f,
    String.raw`Before.
\[ T=${formula} \]
After.`,
    String.raw`\usepackage{revsymb}
\usepackage{siunitx}
\newcommand*{\Cdot}{{\raisebox{-0.25ex}{\scalebox{1.5}{$\cdot$}}}}
\def\di{{\mathchar'26\mkern-12mu d}}
\newcommand{\rate}[2][1]{\frac{#1}{#2}}
\newcommand{\normalized}[2][1]{\frac{#1}{\sqrt{#2}}}
\newcommand{\atpoint}[2][\right]{\ifx#1\right\left.#2\right\rvert\else#2#1\rvert\fi}
\newcommand{\eval}[2][\right]{\relax \ifx#1\right\relax \left.\fi#2#1\rvert}`,
  );
  const original = f.source;
  const host = readers(f)[0]!;
  const preview = host.querySelector(".scient-latex-math-preview")!;
  const target = formula.includes("{5}") ? "5" : "2";
  const digit = [...preview.shadowRoot!.querySelectorAll("*")].find(
    (element) => !element.children.length && element.textContent?.startsWith(target),
  )!;
  const { hit } = await denominator(f, digit);
  const range = document.createRange();
  range.setStart(digit.firstChild!, 0);
  range.setEnd(digit.firstChild!, 1);
  const rect = range.getBoundingClientRect();
  await batch([
    ...click(rect.left + rect.width * 0.8, rect.top + rect.height * 0.55),
    ...press("7", "Digit7", 55, { text: "7" }),
  ]);
  expect(hit()).toBe(true);
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(f.source).toBe(original.replace(formula, edited)));
  expect(await heldKeys(draftKey)).toEqual([]);
});

it("edits a diagram object without changing its arrow or label", async () => {
  await using f = _createFixture();
  f.cleanup.defer(() => _cleanupFixture0(f));
  await mount(
    f,
    String.raw`Before.
\[ \begin{tikzcd} A \ar[r, "f"] & 2 \end{tikzcd} \]
After.`,
  );
  const original = f.source;
  const preview = readers(f)[0]!.querySelector(".scient-latex-math-preview")!;
  const digit = [...preview.shadowRoot!.querySelectorAll("*")].find(
    (el) => !el.children.length && el.textContent?.includes("2") && el.tagName !== "STYLE",
  )!;
  expect(digit.textContent).toBe("2");
  const { hit } = await denominator(f, digit);
  const range = document.createRange();
  const at = digit.textContent!.indexOf("2");
  range.setStart(digit.firstChild!, at);
  range.setEnd(digit.firstChild!, at + 1);
  const rect = range.getBoundingClientRect();
  await batch([
    ...click(rect.left + rect.width * 0.8, rect.top + rect.height * 0.55),
    ...press("7", "Digit7", 55, { text: "7" }),
  ]);
  expect(hit()).toBe(true);
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(f.source).toBe(original.replace("& 2", "& 27")));
});

it("publishes a compact matrix denominator while the equation still has focus", async () => {
  await using f = _createFixture();
  f.cleanup.defer(() => _cleanupFixture0(f));
  await mount(
    f,
    String.raw`The update is
\begin{equation}\label{eq:update}
 \vect p_{t+1}=\vect p_t P,\qquad
 P=\begin{pmatrix}
 \tfrac12&\tfrac12&0\\[2pt]
 \tfrac14&\tfrac12&\tfrac14\\[2pt]
 0&\tfrac12&\tfrac12
 \end{pmatrix},\quad \vect p_0=(1,0,0).
\end{equation}
After.`,
    String.raw`\usepackage{bm}
\newcommand{\vect}[1]{\bm{#1}}`,
  );
  const original = f.source;
  const host = readers(f)[0]!;
  const preview = host.querySelector(".scient-latex-math-preview")!;
  const digit = [...preview.shadowRoot!.querySelectorAll("*")].find(
    (element) => !element.children.length && element.textContent === "2",
  )!;
  const { rect, hit } = await denominator(f, digit);
  await batch([
    ...click(rect.left + rect.width * 0.8, rect.top + rect.height * 0.55),
    ...press("3", "Digit3", 51, { text: "3" }),
  ]);
  expect(hit()).toBe(true);
  await advanceAdmissionClock(600);
  const field = host.querySelector<MathfieldElement>("math-field")!;
  expect(field.hasFocus()).toBe(true);
  expect(field.getValue()).toContain("{23}");
  const edited = original.replace("\\tfrac12", "\\tfrac{1}{23}");
  await vi.waitFor(() => expect(f.source).toBe(edited));
  expect(await heldKeys(draftKey)).toEqual([]);
  await userEvent.keyboard("d");
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(f.source).toBe(edited.replace("{23}", "{23d}")));
  expect(field.hasFocus()).toBe(true);
  expect(await heldKeys(draftKey)).toEqual([]);
});

it.each([
  "align",
  "align*",
  "subequations",
  "alignat",
  "eqnarray",
  "proof",
  "intertext",
  "comment",
])("edits the second row of %s in place", async (kind) => {
  await using f = _createFixture();
  f.cleanup.defer(() => _cleanupFixture0(f));
  const grouped = kind === "subequations";
  const env = grouped || ["intertext", "comment", "proof"].includes(kind) ? "align" : kind;
  const relation = env === "eqnarray" ? "&=&" : "&=";
  const between =
    kind === "intertext" ? "\\intertext{and}\n" : kind === "comment" ? "% keep\n" : "";
  const body =
    "\\begin{" +
    env +
    "}" +
    (env === "alignat" ? "{1}" : "") +
    "\n x " +
    relation +
    " 1 \\\\\n" +
    between +
    " y " +
    relation +
    " \\frac{1}{2}" +
    (kind === "align*" ? "" : kind === "proof" ? "\\qedhere" : "\\label{eq:second}") +
    "\n\\end{" +
    env +
    "}";
  const display = grouped
    ? "\\begin{subequations}\\label{eq:both}\n" + body + "\n\\end{subequations}"
    : body;
  await mount(f, "Before.\n" + display + "\nAfter.");
  const original = f.source;
  const host = readers(f)[0]!;
  const preview = host.querySelector(".scient-latex-math-preview")!;
  const digit = [...preview.shadowRoot!.querySelectorAll("*")].find(
    (element) => !element.children.length && element.textContent === "2",
  )!;
  const { rect, hit } = await denominator(f, digit);
  await batch([
    ...click(rect.left + 0.8 * rect.width, rect.top + 0.55 * rect.height),
    ...press("7", "Digit7", 55, { text: "7" }),
  ]);
  expect(hit()).toBe(true);
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(f.source).toBe(original.replace("{2}", "{27}")));
  expect(await heldKeys(draftKey)).toEqual([]);
});

it("keeps the second receiver when the previous formula repeats its sink focus", async () => {
  await using f = _createFixture();
  f.cleanup.defer(() => _cleanupFixture0(f));
  await mount(
    f,
    String.raw`First $\frac{1}{2}$.

Second $\frac{1}{2}$.`,
  );
  const original = f.source;
  const [previous, second] = readers(f);
  if (!previous || !second) throw new Error("Both fraction previews must be mounted");
  selectFormula(f, 0);
  await advanceAdmissionClock(600);
  await vi.waitFor(() =>
    expect(previous.querySelector<MathfieldElement>("math-field")?.hasFocus()).toBe(true),
  );
  const sink = previous
    .querySelector("math-field")!
    .shadowRoot!.querySelector<HTMLElement>(".ML__keyboard-sink")!;
  const preview = second.querySelector(".scient-latex-math-preview")!;
  const digit = [...preview.shadowRoot!.querySelectorAll("*")].find(
    (element) => !element.children.length && element.textContent === "2",
  )!;
  const { rect, hit } = await denominator(f, digit);
  readiness.hold = true;
  await batch([
    ...click(rect.left + 0.8 * rect.width, rect.top + 0.55 * rect.height),
    ...press("7", "Digit7", 55, { text: "7" }),
  ]);
  expect(hit()).toBe(true);
  const receiver = second.querySelector(".scient-latex-math-receiver");
  expect(receiver).toBeTruthy();
  expect(document.activeElement).toBe(receiver);
  // Deliver the old sink callback deterministically while admission is pending.
  sink.focus();
  expect(document.activeElement).toBe(receiver);
  await advanceAdmissionClock(120);
  const field = second.querySelector<MathfieldElement>("math-field")!;
  field.dataset.scientMathReady = "true";
  await advanceAdmissionClock(600);
  expect(field.hasFocus()).toBe(true);
  const at = original.lastIndexOf("{2}");
  expect(f.source).toBe(original.slice(0, at) + "{27}" + original.slice(at + 3));
  expect(readStoredRecovery(draftKey)).toBeNull();
});

/** The layout is settled and the browser has drawn every paragraph, so a click hits its text. */
async function rendered(f: _Fixture) {
  await vi.waitFor(async () => {
    await advanceAdmissionClock();
    // The clock is faked; an observer reports only after a frame of the browser.
    await new Promise<void>((frame) => {
      new IntersectionObserver((_, observer) => {
        observer.disconnect();
        frame();
      }).observe(f.host);
    });
    expect(pagedLayoutSettled(editor(f).view)).toBe(true);
    for (const line of f.host.querySelectorAll(".tiptap > p"))
      expect(line.firstElementChild?.checkVisibility({ contentVisibilityAuto: true })).not.toBe(
        false,
      );
  });
}

it("types each key into the formula clicked just before it, between two open formulas", async () => {
  await using f = _createFixture();
  f.cleanup.defer(() => _cleanupFixture0(f));
  await mount(f, "First $a+b$.\n\nSecond $c+d$.");
  const original = f.source;
  const hosts = readers(f);
  for (const index of [0, 1]) {
    selectFormula(f, index);
    await advanceAdmissionClock(600);
    await vi.waitFor(() =>
      expect(hosts[index]!.querySelector<MathfieldElement>("math-field")?.hasFocus()).toBe(true),
    );
  }
  const after = (index: number, letter: string) => {
    const root = hosts[index]!.querySelector("math-field")!.shadowRoot!;
    const glyph = [...root.querySelectorAll("*")].findLast(
      (element) => !element.children.length && element.textContent === letter,
    )!;
    const rect = glyph.getBoundingClientRect();
    return click(rect.left + 0.85 * rect.width, rect.top + 0.5 * rect.height);
  };
  await rendered(f);
  const pressed: number[] = [];
  f.host.addEventListener(
    "pointerdown",
    (event) => pressed.push(hosts.findIndex((host) => host.contains(event.target as Node))),
    true,
  );
  await batch([
    ...after(0, "b"),
    ...press("x", "KeyX", 88, { text: "x" }),
    ...after(1, "d"),
    ...press("y", "KeyY", 89, { text: "y" }),
  ]);
  expect(pressed).toEqual([0, 1]);
  await advanceAdmissionClock(600);
  await vi.waitFor(() =>
    expect(f.source).toBe(original.replace("a+b", "a+bx").replace("c+d", "c+dy")),
  );
  expect(await heldKeys(draftKey)).toEqual([]);
  // An open formula takes the height it is drawn with, so the text below it stays in place.
  await rendered(f);
  expect(f.host.querySelector(".scient-latex-pagination-gap")).toBeNull();
});

it("opens an equation where the click just before Alt+= put the caret", async () => {
  await using f = _createFixture();
  f.cleanup.defer(() => _cleanupFixture0(f));
  await mount(f, "First $a$ line.\n\nSecond $c+d$.");
  const original = f.source;
  editor(f).commands.focus("end");
  await advanceAdmissionClock(600);
  await rendered(f);
  const text = document.createRange();
  text.selectNodeContents(
    [...f.host.querySelector(".tiptap p")!.childNodes].findLast((node) => node instanceof Text)!,
  );
  const rect = text.getBoundingClientRect();
  await batch([
    ...click(rect.right - 1, rect.top + 0.5 * rect.height),
    ...press("=", "Equal", 187, { modifiers: 1 }),
    ...press("x", "KeyX", 88, { text: "x" }),
  ]);
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(f.source).not.toBe(original));
  expect(f.source.replace(/\\\(|\\\)/gu, "$")).toBe(original.replace("line.", "line.$x$"));
});

it.each([false, true])(
  "hands off a queued digit and retires its receipt (erase before publication %s)",
  async (erase) => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture0(fixture));
    await mount(fixture, "Before.\n\\[ T_n = \\frac{n(n+1)}{2}. \\]\nAfter.");
    const original = fixture.source;
    const preview = readers(fixture)[0]!.querySelector(".scient-latex-math-preview")!;
    const digit = [...(preview.shadowRoot ?? preview).querySelectorAll("*")].find(
      (element) => !element.children.length && element.textContent === "2",
    )!;
    const { rect, hit } = await denominator(fixture, digit);
    readiness.hold = true;
    await batch([
      ...click(rect.left + 0.8 * rect.width, rect.top + 0.55 * rect.height),
      ...press("7", "Digit7", 55, { text: "7" }),
    ]);
    expect(hit()).toBe(true);
    await advanceAdmissionClock(120);
    const host = readers(fixture)[0]!;
    const hint = host.querySelector<HTMLElement>(".scient-latex-math-admission-hint")!;
    expect(getComputedStyle(hint).pointerEvents).toBe("none");
    expect(fixture.source).toBe(original);
    const field = host.querySelector<MathfieldElement>("math-field")!;
    field.dataset.scientMathReady = "true";
    field.dispatchEvent(new CustomEvent("scient-latex-math-ready", { bubbles: true }));
    expect(field.hasFocus()).toBe(true);
    expect(field.getValue()).toContain("{27}");
    expect(hint.isConnected).toBe(false);
    if (erase) {
      await batch(press("Backspace", "Backspace", 8));
      expect(field.getValue()).toContain("{2}");
      field.blur();
    }
    await advanceAdmissionClock(600);
    await vi.waitFor(() =>
      expect(fixture.source).toBe(erase ? original : original.replace("{2}", "{27}")),
    );
    expect(await heldKeys(draftKey)).toEqual([]);
    expect(readStoredRecovery(draftKey)).toBeNull();
  },
);
it("orders pending plain paste, composition and a left arrow at the clicked denominator", async () => {
  await using fixture = _createFixture();
  fixture.cleanup.defer(() => _cleanupFixture0(fixture));
  // MathLive counts nearby taps across field instances. Keep this independent
  // gesture away from the previous test's coordinates even with fake clocks.
  await mount(fixture, "Introduction.\n\nBefore.\n\\[ T_n = \\frac{n(n+1)}{2}. \\]\nAfter.");
  const original = fixture.source;
  const preview = readers(fixture)[0]!.querySelector(".scient-latex-math-preview")!;
  const digit = [...(preview.shadowRoot ?? preview).querySelectorAll("*")].find(
    (element) => !element.children.length && element.textContent === "2",
  )!;
  const { rect, hit } = await denominator(fixture, digit);
  await batch(click(rect.left + 0.8 * rect.width, rect.top + 0.55 * rect.height));
  const input = document.activeElement!;
  expect(hit()).toBe(true);
  expect(input.matches(".scient-latex-math-receiver")).toBe(true);
  const data = new DataTransfer();
  data.setData("text/plain", "346");
  input.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
  );
  await userEvent.keyboard("{Backspace}");
  input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  input.dispatchEvent(
    new InputEvent("beforeinput", {
      data: "9",
      inputType: "insertCompositionText",
      bubbles: true,
      isComposing: true,
    }),
  );
  await advanceAdmissionClock(120);
  expect(fixture.source).toBe(original);
  input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "5" }));
  await userEvent.keyboard("{ArrowLeft}8");
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(fixture.source).toBe(original.replace("{2}", "{23485}")));
});

it("parks only committed receiver text on page exit before the field is ready", async () => {
  await using f = localFixture();
  await mount(f, "Before $\\frac{1}{2}$ after.");
  const original = f.source;
  const preview = readers(f)[0]!.querySelector(".scient-latex-math-preview")!;
  const digit = [...preview.shadowRoot!.querySelectorAll("*")].find(
    (e) => !e.childElementCount && e.textContent === "2",
  )!;
  const { rect, hit } = await denominator(f, digit);
  readiness.hold = true;
  await batch(click(rect.left + 0.8 * rect.width, rect.top + 0.55 * rect.height));
  expect(hit()).toBe(true);
  const receiver = document.activeElement!;
  expect(receiver.matches(".scient-latex-math-receiver")).toBe(true);
  const data = new DataTransfer();
  data.setData("text/plain", "346");
  receiver.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
  );
  await userEvent.keyboard("{Backspace}");
  receiver.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  receiver.dispatchEvent(
    new InputEvent("beforeinput", {
      data: "9",
      inputType: "insertCompositionText",
      bubbles: true,
      isComposing: true,
    }),
  );
  expect(readStoredRecovery(draftKey)).toBeFalsy();
  expect((await heldKeys(draftKey)).map((row) => row.text)).toEqual(["34"]);
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  const held = readStoredRecovery(draftKey);
  expect(held).toMatchObject({ source: null, text: "34" });
  readiness.hold = false;
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  await advanceAdmissionClock(600);
  expect(f.source).toBe(original);
  expect(readStoredRecovery(draftKey)).toEqual(held);
});

it.each(["moved", "occluded", "focus", "selection", "miss"])(
  "keeps unplaced %s input without publishing",
  async (why) => {
    await using f = _createFixture();
    f.cleanup.defer(() => _cleanupFixture0(f));
    await mount(f, "Start.\n\\[ T_n = \\frac{n(n+1)}{2}. \\]\nEnd.");
    const original = f.source;
    const host = readers(f)[0]!;
    const preview = host.querySelector(".scient-latex-math-preview")!;
    const digit = [...preview.shadowRoot!.querySelectorAll("*")].find(
      (e) => !e.childElementCount && e.textContent === "2",
    )!;
    const { rect, hit } = await denominator(f, digit);
    readiness.hold = true;
    if (why === "miss")
      f.host.addEventListener(
        "pointerdown",
        () => {
          (preview as HTMLElement).style.transform = "translateY(-18px)";
        },
        { capture: true, once: true },
      );
    await batch([
      ...click(rect.left + 0.8 * rect.width, rect.top + 0.55 * rect.height),
      ...press("7", "Digit7", 55, { text: "7" }),
    ]);
    expect(hit()).toBe(true);
    await vi.waitFor(() => expect(host.querySelector("math-field")).toBeTruthy());
    const field = host.querySelector<MathfieldElement>("math-field")!;
    if (why === "moved")
      field.style.setProperty("transform", "translateX(-100px) scale(1.12)", "important");
    if (why === "occluded") {
      const mask = document.createElement("div");
      mask.style.cssText = "position:fixed;inset:0;z-index:2147483647";
      document.body.append(mask);
      f.cleanup.defer(() => mask.remove());
      expect(document.elementFromPoint(rect.x, rect.y)).toBe(mask);
    }
    if (why === "selection") editor(f).commands.setTextSelection(2);
    const other = document.createElement("input");
    f.host.append(other);
    if (why === "focus") {
      other.focus();
      await userEvent.keyboard("q");
      expect(other.value).toBe("q");
    }
    field.dataset.scientMathReady = "true";
    await advanceAdmissionClock(600);
    expect(f.source).toBe(original);
    expect(readStoredRecovery(draftKey)).toMatchObject({ source: null, text: "7" });
    if (why === "focus") expect(document.activeElement).toBe(other);
  },
);
// SCIENT-FORK:END

it("types what was typed while the equation editor was prepared once it is ready", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  await mount(_fixture, "Before $x+y$ after.");
  const reading = readers(_fixture)[0]!;
  readiness.hold = true;
  // Selected without a click, as a formula just inserted from the Math menu is.
  selectFormula(_fixture, 0);
  await vi.waitFor(async () => expect(reading.querySelector("math-field")).toBeTruthy());
  expect(reading.dataset.mathEditorAdmission).toBe("pending");
  await userEvent.keyboard("qw{Backspace}z");
  await advanceAdmissionClock();
  expect(_fixture.source).not.toContain("qz");
  const field = reading.querySelector<MathfieldElement>("math-field")!;
  field.dataset.scientMathReady = "true";
  await vi.waitFor(async () => expect(field.hasFocus()).toBe(true));
  await vi.waitFor(async () => expect(field.getValue()).toContain("qz"));
  expect(field.getValue()).not.toContain("w");
  await vi.waitFor(async () => expect(_fixture.source).toContain("qz"));
});

it.each([
  ["an overfull alignat", String.raw`\begin{alignat}{1}x&=1&y&=2\end{alignat}`, ""],
  [
    "a locked formula in a theorem",
    String.raw`\begin{theorem}AB $\mathbbm{1}$ CD.\end{theorem}`,
    "\\usepackage{bbm}\n\\newtheorem{theorem}{Theorem}",
  ],
])("selecting %s never prepares an editor or captures input", async (_name, body, preamble) => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  await mount(_fixture, body, preamble);
  const reading = readers(_fixture)[0]!;
  selectFormula(_fixture, 0);
  await advanceAdmissionClock(4000);
  expect(reading.querySelector("math-field")).toBeNull();
  expect(reading.dataset.mathEditorAdmission).toBeUndefined();
  expect(_fixture.host.querySelector(".scient-latex-math-admission-hint")).toBeNull();
  const keydown = new KeyboardEvent("keydown", { key: "q", bubbles: true, cancelable: true });
  document.dispatchEvent(keydown);
  expect(keydown.defaultPrevented).toBe(false);
  // A click on the formula selects it as an object, still without an editor.
  await userEvent.click(reading.querySelector<HTMLElement>(".scient-latex-mathfield")!);
  await advanceAdmissionClock(4000);
  expect(reading.querySelector("math-field")).toBeNull();
  expect(_fixture.host.querySelector(".scient-latex-math-admission-hint")).toBeNull();
});

// SCIENT-FORK:START - the local-rendering tests exercise the private real-editor fixture.
import { refreshMathReadingContext } from "./mathReadingNodeView";

const heldInk = vi.hoisted(() => ({
  pending: undefined as ((markup: string | null, cached?: boolean) => void) | undefined,
}));
vi.mock("./mathReadingPreview", async (load) => {
  const reader = await load<typeof import("./mathReadingPreview")>();
  return {
    ...reader,
    mathReadingPreview: (...args: Parameters<typeof reader.mathReadingPreview>) => {
      if (args[0] !== "z_{876}") return reader.mathReadingPreview(...args);
      // An intentionally uncooperative result after the subscriber was cancelled.
      heldInk.pending = args[4];
      return () => {};
    },
  };
});
function localFixture() {
  const f = _createFixture();
  const previous = localStorage.getItem("scient.live");
  localStorage.setItem("scient.live", "on");
  f.cleanup.defer(() => {
    heldInk.pending = undefined;
    if (previous === null) localStorage.removeItem("scient.live");
    else localStorage.setItem("scient.live", previous);
  });
  f.cleanup.defer(() => _cleanupFixture0(f));
  return f;
}
function contentAt(f: _Fixture, index: number) {
  const preview = readers(f)[index]!.querySelector(".scient-latex-math-preview")!;
  return preview.shadowRoot!.querySelector<HTMLElement>("[data-math-preview-content]")!;
}

it.each([true, false])(
  "deletes the visible range before selectionchange, backward %s",
  async (backward) => {
    await using f = localFixture();
    await mount(f, "Leadpaste paragraph.\n\nTwin $x$.");
    const ed = editor(f);
    const text = ed.view.dom.querySelector("p")!.firstChild!;
    const pos = ed.view.posAtDOM(text, 0);
    const original = f.source;
    await act(() => {
      ed.view.focus();
      ed.commands.setTextSelection({ from: pos + 5, to: pos + 9 });
      document.getSelection()!.setBaseAndExtent(text, backward ? 9 : 4, text, backward ? 4 : 9);
      ed.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Backspace",
          keyCode: 8,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await vi.waitFor(() => expect(f.source).toBe(original.replace("Leadpaste", "Lead")));
    await act(() => {
      ed.commands.undo();
    });
    await vi.waitFor(() => expect(f.source).toBe(original));
    expect(ed.state.selection.anchor).toBe(pos + (backward ? 9 : 4));
    expect(ed.state.selection.head).toBe(pos + (backward ? 4 : 9));
  },
);

it.each(["off", "on"])(
  "routes the immediate twin digit and undoes exactly with compact math %s",
  async (mode) => {
    await using f = _createFixture();
    const previous = localStorage.getItem("scient.compactMath");
    localStorage.setItem("scient.compactMath", mode);
    f.cleanup.defer(() => {
      if (previous === null) localStorage.removeItem("scient.compactMath");
      else localStorage.setItem("scient.compactMath", previous);
    });
    f.cleanup.defer(() => _cleanupFixture0(f));
    await mount(f, String.raw`Lead $\frac{x}{2}$ and $\frac{x}{2}$ next to $x^2$ and $x$.`);
    const original = f.source;
    const first = contentAt(f, 0);
    const twin = contentAt(f, 1);
    for (const content of [first, twin, contentAt(f, 2)]) {
      expect(!!content.querySelector('[data-compact-ink="stack"]')).toBe(mode === "on");
    }
    expect(contentAt(f, 3).querySelector("[data-compact-ink]")).toBeNull();
    const digit = [...twin.querySelectorAll("span")].find(
      (node) => !node.children.length && node.textContent === "2",
    )!;
    const { rect, hit } = await denominator(f, digit);
    await batch([
      ...click(rect.left + 0.8 * rect.width, rect.top + 0.55 * rect.height),
      ...press("7", "Digit7", 55, { text: "7" }),
    ]);
    expect(hit()).toBe(true);
    await advanceAdmissionClock(600);
    await vi.waitFor(() => expect(f.source).toBe(original.replace("{2}$ next", "{27}$ next")));
    expect(await heldKeys(draftKey)).toEqual([]);
    expect(readStoredRecovery(draftKey)).toBeNull();
    await batch(press("Escape", "Escape", 27));
    await advanceAdmissionClock(300);
    await act(() => {
      editor(f).commands.undo();
    });
    await advanceAdmissionClock(300);
    await vi.waitFor(() => expect(f.source).toBe(original));
  },
);

it("keeps display ink, accessible labels and keyboard entry with compact math", async () => {
  await using f = _createFixture();
  const previous = localStorage.getItem("scient.compactMath");
  localStorage.setItem("scient.compactMath", "on");
  f.cleanup.defer(() => {
    if (previous === null) localStorage.removeItem("scient.compactMath");
    else localStorage.setItem("scient.compactMath", previous);
  });
  f.cleanup.defer(() => _cleanupFixture0(f));
  await mount(
    f,
    "Before $x^2$.\n\\[\\frac{x}{2}\\]\nAfter $\\testfrac$.",
    "\\newcommand{\\testfrac}{\\frac{x}{2}}",
  );
  const original = f.source;
  const ink = contentAt(f, 0);
  expect(ink.querySelector("[data-compact-ink]")).not.toBeNull();
  expect((ink.getRootNode() as ShadowRoot).host.getAttribute("aria-label")).toBe("x^2");
  for (const index of [1, 2]) {
    expect(contentAt(f, index).querySelector("[data-compact-ink]")).toBeNull();
    expect(contentAt(f, index).querySelector(".ML__frac-line")).not.toBeNull();
  }
  const reading = readers(f)[0]!;
  selectFormula(f, 0);
  await advanceAdmissionClock(600);
  await vi.waitFor(() =>
    expect(reading.querySelector<MathfieldElement>("math-field")?.hasFocus()).toBe(true),
  );
  await userEvent.keyboard("{ArrowLeft}{ArrowRight}{Escape}");
  await advanceAdmissionClock(300);
  expect(f.source).toBe(original);
});

it("keeps overlapping MathLive alignment boxes out of live fraction hit testing", async () => {
  await using f = localFixture();
  await mount(f, "First $\\frac{1}{2}$.\n\nSecond $\\frac{1}{2}$.");
  for (const index of [0, 1]) {
    const box = contentAt(f, index).querySelector(".ML__vlist > .ML__center")!;
    expect(getComputedStyle(box).pointerEvents).toBe("none");
    const ink = box.querySelector(":scope > :not(.ML__pstrut)")!;
    expect(getComputedStyle(ink).pointerEvents).toBe("auto");
  }
});

it("carries the clicked denominator through translation during admission", async () => {
  await using f = localFixture();
  await mount(f, "A.\n\nB.\n\nC.\n\nD.\n\\[T=\\frac{1}{2}.\\]\nAfter.");
  const digit = [...contentAt(f, 0).querySelectorAll("span")].find(
    (n) => !n.children.length && n.textContent === "2",
  )!;
  const box = digit.getBoundingClientRect();
  const original = f.source;
  await batch(click(box.left + box.width * 0.8, box.top + box.height / 2));
  expect(document.activeElement?.matches(".scient-latex-math-receiver")).toBe(true);
  f.host.style.transform = "translate(32px,-45px)";
  await userEvent.keyboard("7");
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(f.source).toBe(original.replace("{2}", "{27}")));
});

it("does not substitute a preamble preview for the same spelling under a body definition", async () => {
  await using f = localFixture();
  await mount(
    f,
    "Before $\\mytoken$.\n\n\\renewcommand{\\mytoken}{b}\n\nAfter $\\mytoken$.\n\nEnd $1$.",
    "\\newcommand{\\mytoken}{a}",
  );
  expect(contentAt(f, 0).textContent).toContain("a");
  expect(readers(f)).toHaveLength(2);
  expect(contentAt(f, 1).textContent).toContain("1");
  expect(JSON.stringify(editor(f).getJSON())).toContain(JSON.stringify("$\\mytoken$"));
  expect(f.source.match(/\$\\mytoken\$/gu)).toHaveLength(2);
});

it("keeps a staged composing receiver and the admitted field across unrelated refreshes", async () => {
  await using f = localFixture();
  await mount(f, "Lead.\n\nFirst $x$ and second $x$.");
  const ed = editor(f);
  readiness.hold = true;
  const first = contentAt(f, 0).firstChild;
  selectFormula(f, 1);
  const second = readers(f)[1]!;
  await vi.waitFor(() => expect(second.querySelector("math-field")).toBeTruthy());
  const field = second.querySelector<MathfieldElement>("math-field")!;
  const input = second.querySelector(".scient-latex-math-receiver")!;
  input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  refreshMathReadingContext(ed);
  expect(input.isConnected).toBe(true);
  expect(second.querySelector("math-field")).toBe(field);
  input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "7" }));
  field.dataset.scientMathReady = "true";
  await advanceAdmissionClock(600);
  await vi.waitFor(() => expect(f.source).toContain("second $x7$"));
  expect(f.source).toContain("First $x$");
  expect(field.hasFocus()).toBe(true);
  const selection = field.selection;
  refreshMathReadingContext(ed);
  expect(field.isConnected).toBe(true);
  expect(field.selection).toEqual(selection);
  expect(contentAt(f, 0).firstChild).toBe(first);
});

it("isolates passive twin styles, geometry and readiness across roots", async () => {
  await using f = localFixture();
  await mount(f, String.raw`Twin $\frac{1}{2}$ and twin $\frac{1}{2}$.`);
  const a = contentAt(f, 0);
  const b = contentAt(f, 1);
  const rootA = a.getRootNode() as ShadowRoot;
  const rootB = b.getRootNode() as ShadowRoot;
  const first = rootA.querySelector("style")!;
  const second = rootB.querySelector("style")!;
  expect(first.sheet).toBeTruthy();
  expect(first.sheet).not.toBe(second.sheet);
  expect(a.innerHTML).toBe(b.innerHTML);
  const shape = (element: Element) => {
    const { width, height } = element.getBoundingClientRect();
    return [width, height];
  };
  await document.fonts.ready;
  const before = shape(b);
  expect(before.every((value) => value > 0)).toBe(true);
  expect(shape(a)).toEqual(before);
  first.sheet!.insertRule(":host { color: rgb(1, 2, 3) }");
  expect(getComputedStyle(rootA.host).color).not.toBe(getComputedStyle(rootB.host).color);
  rootA.replaceChildren();
  expect(mathReadingPreviewReady(rootA.host)).toBe(false);
  expect(mathReadingPreviewReady(rootB.host)).toBe(true);
  expect(shape(b)).toEqual(before);
});

it("keeps the twin's ink through a preceding edit, equal and wider replacements, and late results", async () => {
  await using f = localFixture();
  await mount(
    f,
    String.raw`Lead.

First $\frac{1}{2}$ and second $\frac{1}{2}$.`,
  );
  const ed = editor(f),
    first = contentAt(f, 0),
    ink = first.firstChild,
    second = contentAt(f, 1);
  const old = second.getBoundingClientRect().width;
  ed.view.dispatch(ed.state.tr.insertText("z", 5, 5));
  await advanceAdmissionClock(400);
  await vi.waitFor(() => expect(f.source).toContain("Leadz."));
  const replace = (tex: string) => {
    const positions: number[] = [];
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === "latexInlineMath") positions.push(pos);
    });
    const pos = positions[1]!;
    ed.view.dispatch(
      ed.state.tr.setNodeMarkup(pos, undefined, { ...ed.state.doc.nodeAt(pos)!.attrs, tex }),
    );
  };
  for (const [tex, digits] of [
    ["\\frac{3}{2}", "32"],
    ["\\frac{3}{2789}", "32789"],
  ] as const) {
    replace(tex);
    await advanceAdmissionClock(500);
    await vi.waitFor(() =>
      expect(
        [...contentAt(f, 1).querySelectorAll("span")]
          .filter((n) => !n.children.length && /^\d+$/.test(n.textContent ?? ""))
          .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
          .map((n) => n.textContent)
          .join(""),
      ).toBe(digits),
    );
    expect(contentAt(f, 0).firstChild).toBe(ink);
    await vi.waitFor(() =>
      expect(f.source).toContain("First $\\frac{1}{2}$ and second $" + tex + "$"),
    );
    if (digits === "32") expect(second.getBoundingClientRect().width).toBeCloseTo(old, 0);
    else expect(second.getBoundingClientRect().width).toBeGreaterThan(old);
  }
  replace("z_{876}");
  await advanceAdmissionClock(250);
  expect(heldInk.pending).toBeDefined();
  expect(second.textContent).toBe("z_{876}");
  replace("\\frac{1}{2}");
  await advanceAdmissionClock(500);
  await vi.waitFor(() => expect(second.innerHTML).toBe(first.innerHTML));
  heldInk.pending!("<b>obsolete</b>", true);
  expect(second.innerHTML).toBe(first.innerHTML);
  expect(first.firstChild).toBe(ink);
  replace("z_{876}");
  await advanceAdmissionClock(250);
  const late = heldInk.pending!;
  await f.root0.unmount();
  expect(second.isConnected).toBe(false);
  late("<b>detached</b>", true);
  expect(second.textContent).not.toContain("detached");
});

it("refreshes a changed definition without replacing adjacent literal ink", async () => {
  await using f = localFixture();
  await mount(f, "First $\\localvar$ then $\\frac{1}{2}$.", "\\newcommand{\\localvar}{a}");
  const literal = contentAt(f, 1).firstChild;
  expect(contentAt(f, 0).textContent).toContain("a");
  await act(() => f.replace(f.source.replace("{a}", "{b}")));
  await advanceAdmissionClock(700);
  await vi.waitFor(() => expect(contentAt(f, 0).textContent).toContain("b"));
  expect(contentAt(f, 1).firstChild).toBe(literal);
  expect(f.source).toContain("$\\localvar$");
});

it("keeps the full PM document but mounts passive styles only on reveal", async () => {
  await using f = localFixture();
  const paragraphs = Array.from({ length: 240 }, (_, i) => "Item " + i + " $\\frac{1}{2}$.");
  await mount(f, paragraphs.join("\n\n"), "", true);
  const ed = editor(f);
  const before = ed.state.doc;
  const original = f.source;
  const owners = readers(f);
  expect(before.childCount).toBe(240);
  expect(owners).toHaveLength(240);
  const previews = owners.map((e) => e.querySelector(".scient-latex-math-preview")!);
  const count = () => previews.filter((e) => e.shadowRoot?.querySelector("style")).length;
  const distant = owners[217]!.closest("p")!;
  const owner = previews[217]!;
  viewportInk(distant, false);
  const expected = contentAt(f, 217).innerHTML;
  expect(expected).toContain("ML__");
  const prior = count();
  viewportInk(distant, true);
  expect(count()).toBe(prior - 1);
  expect(owner.getAttribute("aria-label")).toContain("frac");
  expect(owner.shadowRoot?.querySelector("style")).toBeNull();
  expect(mathReadingPreviewReady(owner)).toBe(true);
  viewportInk(distant, false);
  expect(contentAt(f, 217).innerHTML).toBe(expected);
  expect(previews[217]!.isConnected).toBe(true);
  expect(count()).toBe(prior);
  expect(ed.state.doc).toBe(before);
  expect(f.source).toBe(original);
});

it("renumbers a surviving display without reparsing its formula", async () => {
  await using f = localFixture();
  const eq = "\\begin{equation}x=1\\end{equation}";
  await mount(f, "Start.\n\n" + eq + "\n\nEnd.");
  const ink = contentAt(f, 0).firstChild;
  const ed = editor(f);
  const pos = ed.state.doc.child(0).nodeSize;
  const display = ed.state.doc.nodeAt(pos)!;
  expect(display.type.name).toBe("latexDisplayMath");
  ed.view.dispatch(ed.state.tr.insert(0, display.type.create({ ...display.attrs, tex: "y=7" })));
  await advanceAdmissionClock(600);
  await vi.waitFor(() =>
    expect(
      readers(f).map((e) => e.querySelector(".scient-latex-equation-numbers")?.textContent),
    ).toEqual(["(1)", "(2)"]),
  );
  expect(contentAt(f, 1).firstChild).toBe(ink);
});
// SCIENT-FORK:END

async function mount(_fixture: _Fixture, body: string, preamble = "", whole = false) {
  await page.viewport(1400, 900);
  _fixture.publishSource(
    `\\documentclass{article}\n\\usepackage{amsmath}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`,
  );
  clearVisualDraft(draftKey);
  _fixture.host = document.createElement("div");
  _fixture.host.style.cssText =
    "width:1200px;height:850px;position:relative;background:white;color:black";
  document.body.append(_fixture.host);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
  function Harness() {
    const [text, setText] = useState(_fixture.source);
    const owner = useLatexVisualTestOwner(text);
    useLayoutEffect(() => {
      _fixture.publishReplace((next) => {
        _fixture.publishSource(next);
        setText(next);
      });
    }, []);
    return (
      <LatexVisualEditor
        draftKey={draftKey}
        fileRevision="synthetic-r1"
        source={text}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const outcome = owner.edit(request, request.edit.source === _fixture.source);
          if (outcome.accepted) _fixture.replace(outcome.snapshot.source);
          return outcome;
        }}
      />
    );
  }
  await _fixture.root0.rerender(<Harness />);
  await vi.waitFor(() => expect(readMountedLatexVisualTestEditor(_fixture.host)).not.toBeNull());
  if (whole) {
    await vi.waitFor(
      () => expect(editor(_fixture).view.dom.hasAttribute("data-latex-loading")).toBe(false),
      {
        timeout: 15000,
      },
    );
  }
  await vi.waitFor(async () => expect(readers(_fixture).length).toBeGreaterThan(0));
  await vi.waitFor(
    async () =>
      expect(
        readers(_fixture).every((element) =>
          mathReadingPreviewReady(element.querySelector(".scient-latex-math-preview")!),
        ),
      ).toBe(true),
    { timeout: 10000 },
  );
  await document.fonts.ready;
  _fixture.clock ??= _fixture.stack.use(fakeTimers());
  await advanceAdmissionClock();
}

function _createFixture() {
  let _published_replace = undefined! as (source: string) => void;
  let _published_source = undefined! as string;

  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    get source() {
      return _published_source;
    },
    publishSource(next: typeof _published_source) {
      _published_source = next;
      return next;
    },
    get replace() {
      return _published_replace;
    },
    publishReplace(next: typeof _published_replace) {
      _published_replace = next;
      return next;
    },

    host: undefined! as HTMLDivElement,
    stack,
    clock: undefined as Disposable | undefined,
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
