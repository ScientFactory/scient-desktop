import { fakeTimers } from "../../../../test/render";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { mathContext } from "./context";
import { matrixAt, matrixEdit, insertMatrix } from "./matrix";
import { MathInputController, type MathInputSnapshot } from "./controller";
import {
  importKeyboardPreferences,
  DEFAULT_KEYBOARD_PREFERENCES,
  reloadKeyboardPreferences,
  saveKeyboardPreferences,
} from "../../keyboard/preferences";

function fixture(source = "", format: MathInputSnapshot["format"] = "tex", platform = "Linux") {
  let state: MathInputSnapshot = {
    source,
    selection: { from: source.length, to: source.length },
    format,
    editable: true,
  };
  const edits: string[] = [];
  let reads = 0;
  const controller = new MathInputController(
    {
      read: () => {
        reads += 1;
        return state;
      },
      focus: () => {},
      apply(expected, edit) {
        if (expected.source !== state.source) return false;
        const next = state.source.slice(0, edit.from) + edit.insert + state.source.slice(edit.to);
        edits.push(next);
        state = { ...state, source: next, selection: edit.selection };
        return true;
      },
    },
    platform,
  );
  return {
    controller,
    state: () => state,
    set: (patch: Partial<MathInputSnapshot>) => {
      state = { ...state, ...patch };
    },
    edits,
    reads: () => reads,
  };
}
function key(key: string, modifiers: KeyboardEventInit = {}) {
  return new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
}

describe("shared math commands", () => {
  it.each(["markdown", "latex"] as const)("creates math from prose in %s", (format) => {
    const f = fixture("hello ", format);
    expect(f.controller.execute("math.symbol.alpha")).toBe(true);
    expect(f.state().source).toBe("hello \\(\\alpha \\)");
  });
  it("starts a blank equation with an empty group in Markdown only", () => {
    // Markdown cannot round-trip an empty equation; LaTeX delimiters can stay empty.
    const markdown = fixture("hello ", "markdown");
    expect(markdown.controller.execute("math.inline")).toBe(true);
    expect(markdown.state().source).toContain("{}");
    const latex = fixture("hello ", "latex");
    expect(latex.controller.execute("math.inline")).toBe(true);
    expect(latex.state().source).not.toContain("{}");
    expect(latex.state().source).not.toBe("hello ");
  });
  it("completes a fraction and preserves surrounding math delimiters", () => {
    const f = fixture("$\\frac$", "markdown");
    f.set({ selection: { from: 6, to: 6 } });
    expect(f.controller.handle(key("Tab"))).toBe(true);
    expect(f.state().source).toBe("$\\frac{}{}$");
  });
  it("does not hijack IME, AltGraph, read-only fields, or expired prefixes", () => {
    using _timers = fakeTimers();
    const f = fixture();
    expect(f.controller.handle(key("m", { altKey: true, isComposing: true }))).toBe(false);
    expect(f.controller.handle(key("m", { altKey: true }))).toBe(true);
    vi.advanceTimersByTime(2600);
    expect(f.controller.handle(key("f"))).toBe(false);
    f.set({ editable: false });
    expect(f.controller.execute("math.fraction")).toBe(false);
    expect(f.edits).toEqual([]);
  });

  it("keeps typed operators literal in both prose and equations", () => {
    const prose = fixture("a-", "markdown");
    expect(prose.controller.handle(key(">"))).toBe(false);
    const math = fixture("a-");
    expect(math.controller.handle(key(">"))).toBe(false);
    expect(math.edits).toEqual([]);
    expect(math.state().source).toBe("a-");
  });

  it("keeps text arguments and comments literal", () => {
    for (const source of ["\\text{a-", "x % a-", "\\text{nested {a}-"]) {
      expect(fixture(source).controller.handle(key(">"))).toBe(false);
      expect(fixture(source).controller.execute("math.symbol.alpha")).toBe(false);
    }
  });
  it("refuses stale palette selections and undeclared package dependencies", () => {
    const f = fixture("x");
    f.controller.open();
    f.set({ source: "y" });
    expect(f.controller.execute("math.symbol.alpha")).toBe(false);
    const latex = fixture("\\begin{document}Hello\\end{document}", "latex");
    latex.set({ selection: { from: 21, to: 21 } });
    expect(latex.controller.matrix("pmatrix", 2, 2)).toBe(false);
    expect(mSource(latex.controller.getSnapshot().notice)).toContain("amsmath");
    expect(latex.edits).toHaveLength(0);
  });
  it("validates custom commands and prevents bare typing shortcuts", () => {
    expect(
      importKeyboardPreferences('[{"keys":"alt+a","command":"math.symbol.alpha"}]').overrides[
        "math.symbol.alpha"
      ],
    ).toContain("alt+a");
    expect(() =>
      importKeyboardPreferences('[{"keys":"a","command":"math.symbol.alpha"}]'),
    ).toThrow();
    expect(() => importKeyboardPreferences('[{"keys":"alt+a","command":"shell.exec"}]')).toThrow();
    expect(() =>
      importKeyboardPreferences('[{"keys":"alt+nonsense+a","command":"math.symbol.alpha"}]'),
    ).toThrow();
    expect(() =>
      importKeyboardPreferences(
        '[{"keys":"alt+a","command":"math.symbol.alpha"},{"keys":"alt+a b","command":"math.symbol.beta"}]',
      ),
    ).toThrow();
  });
});

describe("source context", () => {
  it.each([
    "`$x$`",
    "```tex\n$x$\n```",
    "    $x$",
    "<code>$x$</code>",
    "<!-- $x$ -->",
    "[link]($x$)",
  ])("leaves Markdown code opaque: %s", (source) => {
    const from = source.indexOf("x");
    expect(mathContext(source, { from, to: from }, "markdown")).toBeNull();
  });
  it.each(["% $x$", "\\verb|$x$|", "\\begin{verbatim}$x$\\end{verbatim}"])(
    "leaves TeX literal regions opaque: %s",
    (source) => {
      const from = source.indexOf("x");
      expect(mathContext(source, { from, to: from }, "latex")).toBeNull();
    },
  );

  it("refuses unmatched delimiters and cross-equation selections", () => {
    expect(mathContext("$x", { from: 2, to: 2 }, "markdown")).toBeNull();
    expect(mathContext("$x$ text $y$", { from: 1, to: 10 }, "markdown")).toBeNull();
  });
});

describe("matrix transactions", () => {
  it("uses display context when Enter creates a matrix's first row separator", () => {
    const matrix = String.raw`\begin{bmatrix}a&b\end{bmatrix}`;
    for (const format of ["markdown", "latex", "tex"] as const) {
      for (const display of [false, true]) {
        const source = format === "tex" ? matrix : display ? `\\[${matrix}\\]` : `\\(${matrix}\\)`;
        const f = fixture(source, format);
        const from = source.indexOf("a&b");
        f.set({ selection: { from, to: from } });
        if (format === "tex") f.set({ display });
        const event = key("Enter");
        expect(f.controller.owns(event)).toBe(true);
        expect(f.edits).toHaveLength(0);
        expect(f.controller.handle(event)).toBe(true);
        expect(f.state().source.includes("[0.12em]")).toBe(display);
        expect(matrixAt(f.state().source, f.state().selection.from)?.rows).toHaveLength(2);
      }
    }
  });
  it.each(["markdown", "latex"] as const)(
    "spaces new display matrices but not inline matrices in %s",
    (format) => {
      for (const [source, display] of [
        ["prose ", true],
        [String.raw`\[x\]`, true],
        [String.raw`\(x\)`, false],
      ] as const) {
        const f = fixture(source, format);
        f.set({ latexPackages: ["amsmath"] });
        if (source.includes("x"))
          f.set({ selection: { from: source.indexOf("x"), to: source.indexOf("x") } });
        expect(f.controller.matrix("bmatrix", 2, 2)).toBe(true);
        expect(f.state().source.includes("[0.12em]")).toBe(display);
        expect(f.controller.execute("math.matrix.addRow")).toBe(true);
        expect(f.state().source.includes("[0.12em]")).toBe(display);
      }
    },
  );
  it("navigates and adds rows from text cells without expanding their ordinary text", () => {
    const source = "\\begin{cases}x & \\text{if x}\\\\y & \\text{otherwise}\\end{cases}";
    const f = fixture(source);
    const caret = source.indexOf("if x") + 2;
    f.set({ selection: { from: caret, to: caret } });
    expect(f.controller.execute("math.matrix.unknown")).toBe(false);
    expect(f.controller.handle(key("Tab"))).toBe(true);
    expect(f.state().selection.from).toBeGreaterThan(caret);
    f.set({ selection: { from: caret, to: caret } });
    expect(f.controller.execute("math.matrix.addRow")).toBe(true);
    expect(f.state().source).toContain("\\text{if x}");
  });
  it("never treats nested matrix delimiters as outer cells", () => {
    const source =
      "\\begin{pmatrix}a & \\begin{matrix}x&y\\\\z&w\\end{matrix}\\\\c&d\\end{pmatrix}";
    expect(matrixAt(source, source.indexOf("a &"))?.rows.map((row) => row.length)).toEqual([2, 2]);
    expect(matrixAt(source, source.indexOf("x&y"))?.environment).toBe("matrix");
  });
  it("refuses destructive changes to malformed, ruled or annotated matrices", () => {
    for (const body of ["x&y\\\\z", "x&y\\\\[2pt]z&w", "x&y% comment\n\\\\z&w", "\\hline x&y"]) {
      const source = `\\begin{matrix}${body}\\end{matrix}`;
      expect(matrixEdit(source, { from: 14, to: 14 }, "addRow")).toBeNull();
    }
  });

  it("bounds dimensions and keeps cases two-column", () => {
    expect(insertMatrix({ from: 0, to: 0 }, "pmatrix", 0, 3)).toBeNull();
    expect(insertMatrix({ from: 0, to: 0 }, "cases", 2, 3)).toBeNull();
  });
});

describe("keys that cannot act", () => {
  function withPreferences(patch: Partial<typeof DEFAULT_KEYBOARD_PREFERENCES>) {
    saveKeyboardPreferences({ ...DEFAULT_KEYBOARD_PREFERENCES, ...patch });
    return {
      [Symbol.dispose]() {
        localStorage.clear();
        reloadKeyboardPreferences();
      },
    };
  }

  const matrix = String.raw`\begin{bmatrix}a&b\end{bmatrix}`;
  const places = [
    ["prose", "שלום $x+y$ hello ", "markdown", 17],
    ["equation", "שלום $x+y$ hello ", "markdown", 7],
    ["matrix", matrix, "tex", matrix.indexOf("a&b")],
  ] as const;
  function at([, source, format, caret]: readonly [
    string,
    string,
    MathInputSnapshot["format"],
    number,
  ]) {
    const f = fixture(source, format);
    f.set({ selection: { from: caret, to: caret } });
    return f;
  }
  it.each(places)("does not read the editor for typing in %s", (...place) => {
    const f = at(place);
    for (const event of [
      key("a", { code: "KeyA" }),
      key("ש", { code: "KeyA" }),
      key("A", { code: "KeyA", shiftKey: true }),
      key("1", { code: "Digit1" }),
      key("\\", { code: "Backslash" }),
      key("Backspace"),
      key("ArrowLeft"),
      key("Shift", { shiftKey: true }),
      key("Tab", { altKey: true }),
      key("Enter", { ctrlKey: true }),
      key("x", { code: "KeyX", ctrlKey: true }),
      key("m", { code: "KeyM", altKey: true, isComposing: true }),
    ]) {
      expect(f.controller.owns(event), event.key).toBe(false);
      expect(f.controller.handle(event), event.key).toBe(false);
    }
    expect(f.reads()).toBe(0);
    expect(f.edits).toEqual([]);
  });

  it("keeps prefixes, their timeout and cancellation, on any layout", () => {
    using _timers = fakeTimers();
    const f = at(places[1]);
    // A Hebrew layout reports the physical key in a sequence.
    expect(f.controller.owns(key("צ", { code: "KeyM", altKey: true }))).toBe(true);
    expect(f.controller.handle(key("צ", { code: "KeyM", altKey: true }))).toBe(true);
    // While a prefix waits, every key reaches the sequence.
    expect(f.controller.owns(key("כ", { code: "KeyF" }))).toBe(true);
    expect(f.controller.handle(key("כ", { code: "KeyF" }))).toBe(true);
    expect(f.state().source).toContain("\\frac{}{}");

    expect(f.controller.handle(key("m", { code: "KeyM", altKey: true }))).toBe(true);
    expect(f.controller.getSnapshot().sequenceHint).toContain("Escape cancels");
    expect(f.controller.handle(key("Escape"))).toBe(true);
    expect(f.controller.getSnapshot().sequenceHint).toBe("");

    expect(f.controller.handle(key("m", { code: "KeyM", altKey: true }))).toBe(true);
    vi.advanceTimersByTime(2600);
    const reads = f.reads();
    expect(f.controller.owns(key("f", { code: "KeyF" }))).toBe(false);
    expect(f.controller.handle(key("f", { code: "KeyF" }))).toBe(false);
    expect(f.reads()).toBe(reads);
    expect(f.edits).toHaveLength(1);
  });

  it("acts on custom shortcuts and still refuses read-only text", () => {
    using _preferences = withPreferences({ overrides: { "math.symbol.alpha": ["alt+a"] } });
    const f = at(places[1]);
    expect(f.controller.owns(key("a", { code: "KeyA", altKey: true }))).toBe(true);
    expect(f.controller.handle(key("a", { code: "KeyA", altKey: true }))).toBe(true);
    expect(f.state().source).toContain("\\alpha");
    f.set({ editable: false });
    expect(f.controller.owns(key("a", { code: "KeyA", altKey: true }))).toBe(false);
    expect(f.controller.handle(key("a", { code: "KeyA", altKey: true }))).toBe(false);
    expect(f.edits).toHaveLength(1);
  });
});
