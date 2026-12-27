import { render as _fixtureRender, type Screen, act, fakeTimers } from "../../../test/render";
import { useLayoutEffect, useState, type ReactNode } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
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
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { mathReadingPreviewReady } from "./mathReadingPreview";
import "./scient-latex.css";

const draftKey = "synthetic-math-field-narrow-edit";
const advanceAdmissionClock = async (ms = 32) => {
  await act(() => vi.advanceTimersByTimeAsync(ms));
};
const readers = (_fixture: _Fixture) => [
  ..._fixture.host.querySelectorAll<HTMLElement>("[data-math-reading-view]"),
];
const editor = (_fixture: _Fixture) =>
  (_fixture.host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;

async function _cleanupFixture0(_fixture: _Fixture) {
  readiness.hold = false;
  await _fixture.root0?.unmount();
  _fixture.host?.remove();
  clearVisualDraft(draftKey);
}

/** Opens the last formula's editor, or the first one's; its caret is at the end. */
async function openField(_fixture: _Fixture, first = false): Promise<MathfieldElement> {
  let position = -1;
  editor(_fixture).state.doc.descendants((node, at) => {
    if (node.type.name === "latexDisplayMath" && (position < 0 || !first)) position = at;
  });
  editor(_fixture).commands.setNodeSelection(position);
  let field: MathfieldElement | null = null;
  await vi.waitFor(
    async () => {
      await advanceAdmissionClock();
      field = _fixture.host.querySelector<MathfieldElement>("math-field");
      expect(field?.hasFocus()).toBe(true);
    },
    { timeout: 10000 },
  );
  field!.executeCommand("moveToMathfieldEnd");
  return field!;
}

/** Opens the only formula's editor and types `keys` at its end through MathLive itself. */
async function typeAtEnd(_fixture: _Fixture, keys: string) {
  await openField(_fixture);
  await userEvent.keyboard(keys);
  await advanceAdmissionClock(400);
}

/** Changes the only formula's last letter. */
const replaceLastLetter = (_fixture: _Fixture, letter: string) =>
  typeAtEnd(_fixture, `{Backspace}${letter}`);

describe("an edit in the mounted math field", () => {
  const left = (steps: number) => "{ArrowLeft}".repeat(steps);
  const MACROS = [
    "\\newcommand{\\sq}[1]{\\sqrt{#1}}",
    "\\newcommand{\\vect}[1]{\\mathbf{#1}}",
    "\\def\\foo#1{\\mathsf{#1}}",
  ].join("\n");
  const multline = (label: string) =>
    `\t\\begin{multline}${label}\r\n\ta + b \\\\\r\n\t + c\r\n\t\\end{multline}`;

  it.each([
    ["without a label", ""],
    ["with a label", "\\label{k}"],
  ])("changes only the edited letter of a CRLF multline %s", async (_name, label) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await mount(_fixture, `Before.\r\n\r\n${multline(label)}\r\n\r\nAfter.`);
    const original = _fixture.source;
    await replaceLastLetter(_fixture, "d");
    await vi.waitFor(async () => {
      await advanceAdmissionClock();
      expect(_fixture.source).not.toBe(original);
    });
    expect(_fixture.source).toBe(original.replace("+ c\r\n", "+ d\r\n"));
  });

  it("keeps the spacing of a $$ display inside a paragraph", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await mount(_fixture, "A $$a + b + c$$ B.");
    const original = _fixture.source;
    await replaceLastLetter(_fixture, "d");
    await vi.waitFor(async () => {
      await advanceAdmissionClock();
      expect(_fixture.source).not.toBe(original);
    });
    expect(_fixture.source).toBe(original.replace("a + b + c", "a + b + d"));
  });

  // Re-check BD9 and BD10: ordinary typing at the end saves, a repeated term or a braced
  // exponent before it notwithstanding.
  it.each([
    ["a + b", "+b", "a + b+b"],
    ["a + a", "+a", "a + a+a"],
    ["x^{2}", "+1", "x^{2}+1"],
    // A command typed in full stays itself, though the menu lists longer ones (\top, \leftarrow).
    ["x", "\\to 0", "x\\to0"],
    ["x", "\\le 0", "x\\le0"],
    // A key can wrap what is there in a new structure, or add a second script to it.
    ["a", "/2", "\\frac{a}{2}"],
    ["a + b", "/2", "a + \\frac{b}{2}"],
    ["a", "f(x)/2", "\\frac{af\\left(x\\right)}{2}"],
    ["\\int_0", "^1", "\\int_0^1"],
    ["\\sum_{i=1}", "^n", "\\sum_{i=1}^{n}"],
    ["x_1", "^2", "x_1^2"],
  ])("saves %s typed at the end with %s", async (formula, keys, saved) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await mount(_fixture, `Before.\n\n\\begin{equation}${formula}\\end{equation}\n\nAfter.`);
    const original = _fixture.source;
    await typeAtEnd(_fixture, keys);
    await vi.waitFor(async () => {
      await advanceAdmissionClock();
      expect(_fixture.source).not.toBe(original);
    });
    expect(_fixture.source).toBe(original.replace(`{equation}${formula}`, `{equation}${saved}`));
  });

  // Re-check R5, R11: MathLive reports an input a task later, after the keys that follow it.
  it.each([
    ["a + b", "{ArrowLeft}{ArrowLeft}+b{ArrowRight}{ArrowRight}", "a+b + b"],
    ["a + b", "+b{ArrowLeft}{ArrowLeft}", "a + b+b"],
    ["x^{2}", "{ArrowLeft}3", "x^{23}"],
    ["x_i", "{ArrowLeft}3", "x_{i3}"],
    ["\\frac{a}{b}", "{ArrowLeft}3", "\\frac{a}{b3}"],
    ["x^{2} + y", "{ArrowLeft}{ArrowLeft}{ArrowLeft}3", "x^{23} + y"],
    // Re-check R21 as written: quick keys among repeats, placed by the caret's structure.
    ["x + x", "{Backspace}{Backspace}", "x"],
    ["x + x", "{Backspace}", "x +"],
    ["x_{i + 1}", "{ArrowLeft}+1", "x_{i + 1+1}"],
    ["x^{n + 1}", "{ArrowLeft}+1", "x^{n + 1+1}"],
    ["\\frac{1}{1 + x}", "{ArrowLeft}+x", "\\frac{1}{1 + x+x}"],
    // The rule: each key acts where MathLive's caret is, in any argument, either direction.
    ["a + a + b", "{ArrowLeft}{ArrowLeft}{Backspace}{Backspace}", "a + b"],
    ["\\sqrt{a + a}", "{ArrowLeft}{Backspace}", "\\sqrt{a + }"],
    ["a + a + b", "{Home}{Delete}{Delete}", "a + b"],
    ["\\frac{a + a}{a}", "{ArrowLeft}{ArrowLeft}{ArrowLeft}+a", "\\frac{a + a+a}{a}"],
    ["\\int_0 f", "{ArrowLeft}^1", "\\int_0^1 f"],
    ["x_1 + y", "{ArrowLeft}{ArrowLeft}^2", "x_1^2 + y"],
    [
      "\\boldsymbol{\\Delta}^\\text{op}",
      "{ArrowLeft}{ArrowLeft}x",
      "\\boldsymbol{\\Delta}^\\text{opx}",
    ],
    // MathLive writes one-digit arguments without braces; the author's braces stay.
    [`\\frac{1}{2} mv^2`, `${left(6)}{Backspace}3`, `\\frac{1}{3} mv^2`],
    [`\\frac{1}{2} mv^2`, `${left(6)}3`, `\\frac{1}{23} mv^2`],
    [`\\frac{1}{2} mv^2`, `${left(4)}{Backspace}n`, `\\frac{1}{2} nv^2`],
    ["\\sqrt{2} m", "{Backspace}n", "\\sqrt{2} n"],
    // A macro call stays the author's, whatever is typed in it or beside it.
    ["\\sq{2}", `${left(2)}3`, "\\sq{23}"],
    ["E=\\sq{2} m", "{Backspace}n", "E=\\sq{2} n"],
    ["\\vect{v}", "_1", "\\vect{v}_1"],
    ["\\vect{v}", "{ArrowLeft}{ArrowRight}_1", "\\vect{v}_1"],
    ["\\foo{g}", "h", "\\foo{g}h"],
  ])("saves %s after the keys %s where they typed", async (formula, keys, saved) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await mount(
      _fixture,
      `Before.\n\n\\begin{equation}${formula}\\end{equation}\n\nAfter.`,
      MACROS,
    );
    const original = _fixture.source;
    await typeAtEnd(_fixture, keys);
    await vi.waitFor(async () => {
      await advanceAdmissionClock();
      expect(_fixture.source).not.toBe(original);
    });
    expect(_fixture.source).toBe(original.replace(formula, saved));
  });

  // Re-check R30: an input in a multi-line display is placed in its row and cell.
  it.each([
    ["multline", "a = b + c \\\\ + d + 1", "+1", "a = b + c \\\\ + d + 1+1"],
    ["multline", "a = b + c \\\\ + d + 1", "{Backspace}", "a = b + c \\\\ + d +"],
    // align and gather show as a block in the formula: the caret goes into its last cell.
    ["gather", "a + 1 \\\\ b + 1", "{ArrowLeft}+1", "a + 1 \\\\ b + 1+1"],
    ["align", "a &= b + b \\\\ c &= b + b", "{ArrowLeft}+b", "a &= b + b \\\\ c &= b + b+b"],
    [
      "equation",
      "f = \\begin{cases} 1 & y \\\\ 0 & y + y \\end{cases}",
      "{ArrowLeft}+y",
      "f = \\begin{cases} 1 & y \\\\ 0 & y + y+y \\end{cases}",
    ],
    [
      "equation",
      "\\begin{pmatrix} d & d \\\\ c & d + d \\end{pmatrix}",
      "{ArrowLeft}+d",
      "\\begin{pmatrix} d & d \\\\ c & d + d+d \\end{pmatrix}",
    ],
    // Deleting stops at a cell's edge: the cell, its row and the grid stay.
    [
      "align",
      "a &= b \\\\ c &= d",
      "{ArrowLeft}{Backspace}{Backspace}{Backspace}x",
      "a &= b \\\\ c &x",
    ],
    ["gather", "a \\\\ b", "{ArrowLeft}{Backspace}{Backspace}x", "a \\\\ x"],
    [
      "equation",
      "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
      "{ArrowLeft}{Delete}{Backspace}{Backspace}x",
      "\\begin{pmatrix} a & b \\\\ c & x \\end{pmatrix}",
    ],
  ])("saves keys in the last row of %s %s: %s", async (environment, formula, keys, saved) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const display = (body: string) => `\\begin{${environment}}${body}\\end{${environment}}`;
    // No error from MathLive's internals escapes an input handler.
    const errors: string[] = [];
    const uncaught = (event: ErrorEvent) => errors.push(event.message);
    window.addEventListener("error", uncaught);
    _fixture.cleanup.defer(() => window.removeEventListener("error", uncaught));
    await mount(_fixture, `Before.\n\n${display(formula)}\n\nAfter.`);
    const original = _fixture.source;
    await typeAtEnd(_fixture, keys);
    await vi.waitFor(async () => {
      await advanceAdmissionClock();
      expect(_fixture.source).not.toBe(original);
    });
    expect(_fixture.source).toBe(original.replace(display(formula), display(saved)));
    expect(errors.filter((message) => !message.includes("ResizeObserver"))).toEqual([]);
  });

  // Re-check R4: two edits before one publication change only their own tokens.
  it.each([
    [
      "a + b + c",
      (field: MathfieldElement) => field.executeCommand("moveToMathfieldStart"),
      "{Shift>}{ArrowRight}{/Shift}d",
      "d + b + e",
    ],
    ["x^{2} + c", () => {}, "{ArrowLeft}{ArrowLeft}{ArrowLeft}{Backspace}3", "x^{3} + e"],
  ] as const)(
    "changes %s in two places in one publication",
    async (formula, place, keys, saved) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
      await mount(_fixture, `Before.\n\n\\begin{equation}${formula}\\end{equation}\n\nAfter.`);
      const original = _fixture.source;
      const field = await openField(_fixture);
      place(field);
      await userEvent.keyboard(keys);
      // The first input is reported; publication waits for the second.
      await advanceAdmissionClock(50);
      field.executeCommand("moveToMathfieldEnd");
      await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}e");
      await vi.waitFor(async () => {
        await advanceAdmissionClock();
        expect(_fixture.source).not.toBe(original);
      });
      expect(_fixture.source).toBe(original.replace(formula, saved));
    },
  );

  it("starts new text after Escape from an equation that another equation follows", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await mount(_fixture, "Before.\n\n\\[a + b\\]\n\\[c + d\\]\n\nAfter.");
    await openField(_fixture, true);
    await userEvent.keyboard("{Escape}");
    await advanceAdmissionClock(300);
    await userEvent.keyboard("T");
    await vi.waitFor(async () => {
      await advanceAdmissionClock(100);
      expect(_fixture.source).toMatch(/\\\[a \+ b\\\]\s+T\s+\\\[c \+ d\\\]/u);
    });
  });

  it("changes an equation's label from its Label field, and Numbered off removes number and label", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    await mount(
      _fixture,
      "Before\\ref{eq:uno}.\n\n\\begin{equation}\\label{eq:a}c = d\\end{equation}\n\nAfter.",
    );
    const original = _fixture.source;
    await openField(_fixture);
    const label = _fixture.host.querySelector<HTMLTextAreaElement>(
      "[aria-label='Equation reference label']",
    )!;
    await userEvent.click(label);
    await act(() => label.select());
    await userEvent.keyboard("eq:uno");
    await act(() => label.blur());
    await vi.waitFor(async () => {
      await advanceAdmissionClock(100);
      expect(_fixture.source).toBe(original.replace("eq:a", "eq:uno"));
    });
    // Back in the equation, the field takes the keys again.
    await userEvent.click(page.getByText("After."));
    await userEvent.click(_fixture.host.querySelector(".scient-latex-visual-display-math")!);
    expect(document.activeElement?.tagName).toBe("MATH-FIELD");
    // The switch has no size without the app's utility styles, so press it in the page.
    const press = () =>
      act(() => _fixture.host.querySelector<HTMLElement>("[data-latex-number-toggle]")!.click());
    const labelled = _fixture.source;
    await press();
    await advanceAdmissionClock(600);
    await expect
      .element(page.getByText("The text refers to this equation. Remove those references first."))
      .toBeInTheDocument();
    expect(_fixture.source).toBe(labelled);
    // Nothing refers to it any more: its label goes with its number.
    const from = 1 + "Before".length;
    await act(() => editor(_fixture).commands.deleteRange({ from, to: from + 1 }));
    await press();
    await vi.waitFor(async () => {
      await advanceAdmissionClock(100);
      expect(_fixture.source).toMatch(/Before\.\n\n\\\[\s*c = d\s*\\\]\n\nAfter\./u);
    });
  });
});

// SCIENT-FORK:START ? use the mounted owner and admission clock above.
describe("live math history", () => {
  async function start(fixture: _Fixture) {
    fixture.cleanup.defer(() => _cleanupFixture0(fixture));
    await mount(fixture, "Twin $\\frac{1}{2}$.\n\n\\[\\frac{1}{2}\\]\n\nAfter.");
  }

  // The shipped editor does not do this: only a removed experiment did.
  it.fails.each(["immediate", "published", "backward", "forward"])(
    "restores the same denominator before the next key (%s)",
    async (mode) => {
      await using fixture = _createFixture();
      await start(fixture);
      const original = fixture.source;
      const field = await openField(fixture);
      await userEvent.keyboard("{ArrowLeft}");
      if (mode === "backward") await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
      if (mode === "forward") await userEvent.keyboard("{ArrowLeft}{Shift>}{ArrowRight}{/Shift}");
      const selection = structuredClone(field.selection);
      const selected = !field.selectionIsCollapsed;
      expect(selected).toBe(mode === "backward" || mode === "forward");
      const expected = (key: string) =>
        original.replace("\\frac{1}{2}\\]", "\\frac{1}{" + (selected ? "" : "2") + key + "}\\]");
      await userEvent.keyboard("7");
      if (mode !== "immediate") {
        await advanceAdmissionClock(600);
        expect(fixture.source).toBe(expected("7"));
      }
      await userEvent.keyboard("{Control>}z{/Control}");
      expect(fixture.source).toBe(original);
      expect(field.selection).toEqual(selection);
      expect(document.activeElement).toBe(field);
      await userEvent.keyboard("8");
      await advanceAdmissionClock(600);
      expect(fixture.source).toBe(expected("8"));
    },
  );

  // The shipped editor does not do this: only a removed experiment did.
  it.fails("enters inline math from the near edge in both directions", async () => {
    await using fixture = _createFixture();
    await start(fixture);
    const initial = fixture.source;
    const owner = editor(fixture);
    const pos = 1 + "Twin ".length;
    for (const forward of [true, false, true]) {
      owner.commands.setTextSelection(forward ? pos : pos + 1);
      owner.view.focus();
      await userEvent.keyboard(forward ? "{ArrowRight}" : "{ArrowLeft}");
      await vi.waitFor(async () => {
        await advanceAdmissionClock(80);
        const math = fixture.host.querySelector<MathfieldElement>("math-field");
        expect(document.activeElement).toBe(math);
        expect(math?.position).toBe(forward ? 0 : math!.lastOffset);
      });
      await userEvent.keyboard("{Escape}");
      await advanceAdmissionClock(200);
    }
    expect(fixture.source).toBe(initial);
  });

  it("hands the keyboard to the mounted field in the pointer task", async () => {
    await using fixture = _createFixture();
    await start(fixture);
    const field = await openField(fixture);
    await userEvent.keyboard("{Escape}");
    await advanceAdmissionClock(300);
    editor(fixture).view.focus();
    expect(document.activeElement).not.toBe(field);
    const box = field.getBoundingClientRect();
    const event = {
      isPrimary: true,
      button: 0,
      pointerId: 8,
      pointerType: "mouse",
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
      bubbles: true,
      composed: true,
      cancelable: true,
    };
    field.dispatchEvent(new PointerEvent("pointerdown", event));
    expect(document.activeElement).toBe(field);
    field.dispatchEvent(new PointerEvent("pointerup", event));
  });

  it("admits a Retry after a controlled readiness timeout without touching source", async () => {
    await using fixture = _createFixture();
    await start(fixture);
    const original = fixture.source;
    readiness.hold = true;
    editor(fixture).commands.setNodeSelection(1 + "Twin ".length);
    await advanceAdmissionClock(4000);
    const retry = [...fixture.host.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    expect(fixture.source).toBe(original);
    readiness.hold = false;
    retry!.click();
    await vi.waitFor(async () => {
      await advanceAdmissionClock(100);
      expect(document.activeElement?.tagName).toBe("MATH-FIELD");
    });
    expect(fixture.source).toBe(original);
  });
});
// SCIENT-FORK:END

async function mount(_fixture: _Fixture, body: string, preamble = "") {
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
