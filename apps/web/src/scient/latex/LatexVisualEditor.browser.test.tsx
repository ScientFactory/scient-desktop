import { updateClientSettings } from "../../hooks/useSettings";
import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { useEffect, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";

import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import {
  createLatexVisualTestOwner,
  readMountedLatexVisualTestEditor,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { isMacKeyboard } from "../keyboard/keys";
import "./scient-latex.css";

describe("visual LaTeX page layout", () => {
  // The whole document is loaded and editable.
  const readingViewReady = (_fixture: _Fixture) =>
    expect
      .poll(
        () => {
          const editor = readMountedLatexVisualTestEditor(_fixture.container);
          return !!editor && editor.view.dom.dataset.latexLoading === undefined;
        },
        { timeout: 5_000 },
      )
      .toBe(true);
  const undoKeyboard = () =>
    userEvent.keyboard(isMacKeyboard() ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}");
  it("offers an accepted checkpoint before an outside update when recovery storage is occupied", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const key = "browser-statement-test";
    const slot = `scient:latex-visual-draft:source:${key}`;
    const tex = (body: string) =>
      `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const theirs = JSON.stringify({ source: tex("Another view"), baseRevision: "r1" });
    let current = tex("Old base");
    let revision = "r1";
    const owner = createLatexVisualTestOwner(current);
    let show: (source: string, revision: string) => void;
    function SourceHarness() {
      const [shown, update] = useState({ source: current, revision });
      useEffect(() => {
        show = (source, revision) => update({ source, revision });
      }, []);
      return (
        <LatexVisualEditor
          source={shown.source}
          sourceSnapshot={owner.observe(shown.source)}
          fileRevision={shown.revision}
          draftKey={key}
          disabled={false}
          singleFileDocument
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => {
            const outcome = owner.edit(request, current === request.edit.source);
            if (!outcome.accepted) return outcome;
            current = outcome.snapshot.source;
            update({ source: current, revision: shown.revision });
            return outcome;
          }}
        />
      );
    }
    const render = () => _fixture.root0.rerender(<SourceHarness />);
    await render();
    await expect
      .poll(() => _fixture.container.querySelector(".scient-latex-visual-document"))
      .toBeTruthy();
    const editor = (
      _fixture.container.querySelector(".scient-latex-visual-document") as HTMLElement & {
        editor: Editor;
      }
    ).editor;
    const original = Storage.prototype.setItem;
    const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      name,
      value,
    ) {
      if (name === `scient:latex-visual-draft:recovered:${key}`) throw new Error("quota");
      original.call(this, name, value);
    });
    try {
      localStorage.setItem(slot, theirs);
      await act(async () => {
        editor.commands.setTextSelection(3);
        editor.commands.setNode("heading", { level: 1 });
      });
      expect(current).toContain("\\section{Old base}");
      const checkpoint = current;
      current = tex("Old base\n\nAgent paragraph.");
      revision = "r2";
      await act(() => show(current, revision));
      await expect.poll(() => editor.isEditable).toBe(false);
      expect(_fixture.container.querySelector(".ProseMirror")?.textContent).toContain(
        "Agent paragraph.",
      );
      expect(localStorage.getItem(slot)).toBe(theirs);
      await page.getByRole("button", { name: "Compare", exact: true }).click();
      expect(_fixture.container.querySelector('pre[data-side="recovered"]')?.textContent).toContain(
        "\\section{Old base}",
      );
      expect(_fixture.container.querySelector('pre[data-side="current"]')?.textContent).toContain(
        "Agent paragraph.",
      );
      await page.getByRole("button", { name: "Use recovered", exact: true }).click();
      await expect.poll(() => current).toBe(checkpoint);
      expect(localStorage.getItem(slot)).toBe(theirs);
    } finally {
      quota.mockRestore();
    }
  });

  it("retains a composing title and its focus when document preparation is refused", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let current = String.raw`\documentclass{article}
\newtheorem{theorem}{Theorem}
\begin{document}
\begin{theorem}[Original title]
Body.
\end{theorem}
\end{document}`;
    const finishing = { current: null as (() => boolean) | null };
    const writes = vi.fn();
    function Harness() {
      const [source, setSource] = useState(current);
      const owner = useLatexVisualTestOwner(source);
      return (
        <LatexVisualEditor
          source={source}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          draftKey="browser-statement-test"
          fileRevision="r1"
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          registerFinishEditing={(next) => {
            finishing.current = next;
          }}
          onEdit={(request) => {
            const outcome = owner.edit(request, current === request.edit.source);
            if (!outcome.accepted) return outcome;
            writes(request.edit.source, outcome.snapshot.source);
            current = outcome.snapshot.source;
            setSource(current);
            return outcome;
          }}
        />
      );
    }
    await _fixture.root0.rerender(<Harness />);
    await expect
      .poll(() => _fixture.container.querySelector(".scient-latex-statement-title-text"))
      .toBeTruthy();
    await readingViewReady(_fixture);
    const editor = (
      _fixture.container.querySelector(".scient-latex-visual-document") as HTMLElement & {
        editor: Editor;
      }
    ).editor;
    let position = -1;
    editor.state.doc.descendants((node, offset) => {
      if (node.type.name === "latexScientific") position = offset;
    });
    expect(position).toBeGreaterThanOrEqual(0);
    editor.commands.setNodeSelection(position);
    await page.getByRole("button", { name: "Edit statement title", exact: true }).click();
    const field = () =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Scientific statement title"]',
      );
    await expect.poll(field).toBeTruthy();
    const composing = field()!;
    composing.focus();
    composing.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true, composed: true }),
    );
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      composing,
      "Composed title",
    );
    composing.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertCompositionText",
        isComposing: true,
      }),
    );
    expect(finishing.current?.()).toBe(false);
    expect(field()).toBe(composing);
    expect(document.activeElement).toBe(composing);
    expect(writes).not.toHaveBeenCalled();
    composing.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true, composed: true }),
    );
    await expect.poll(() => current).toContain("[Composed title]");
    expect(finishing.current?.()).toBe(true);
  });

  async function _setupFixture0(_fixture: _Fixture) {
    clearVisualDraft("browser-statement-test");
    await page.viewport(1400, 900);
    _fixture.container = document.createElement("div");
    Object.assign(_fixture.container.style, { width: "1200px", height: "900px" });
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }

  async function _cleanupFixture1(_fixture: _Fixture) {
    await _fixture.root0.unmount();
    _fixture.container.remove();
    clearVisualDraft("browser-statement-test");
  }

  it("saves and undoes a compound prose edit without rewriting protected commands", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original =
      "\\documentclass{article}\n\\begin{document}\n" +
      String.raw`Before \protect\textit{italic} and \protect \ref{sec:one} after.` +
      "\n\\end{document}";
    let current = original;
    function Harness() {
      const [source, setSource] = useState(current);
      const owner = useLatexVisualTestOwner(source);
      return (
        <LatexVisualEditor
          draftKey="browser-statement-test"
          fileRevision="r1"
          source={source}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => {
            const outcome = owner.edit(request, request.edit.source === current);
            if (!outcome.accepted) return outcome;
            current = outcome.snapshot.source;
            setSource(current);
            return outcome;
          }}
        />
      );
    }
    await _fixture.root0.rerender(<Harness />);
    const editor = () =>
      (
        _fixture.container.querySelector(".scient-latex-visual-document") as
          | (HTMLElement & { editor?: Editor })
          | null
      )?.editor;
    await expect.poll(editor).toBeTruthy();
    await readingViewReady(_fixture);
    expect(_fixture.container.querySelector(".scient-latex-visual-raw")).toBeNull();
    const live = editor()!;
    let italicFrom = -1;
    let afterFrom = -1;
    live.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "italic") italicFrom = pos;
      if (node.isText && node.text === " after.") afterFrom = pos;
    });
    expect(italicFrom).toBeGreaterThan(0);
    expect(afterFrom).toBeGreaterThan(italicFrom);
    live.view.dispatch(
      live.state.tr
        .insertText(" ending.", afterFrom, afterFrom + 7)
        .insertText("changed", italicFrom, italicFrom + 6),
    );
    const changed = original.replace("{italic}", "{changed}").replace(" after.", " ending.");
    await expect.poll(() => current).toBe(changed);
    live.view.focus();
    await undoKeyboard();
    await expect.poll(() => current).toBe(original);
    expect(editor()).toBe(live);
    expect(_fixture.container.querySelector(".scient-latex-visual-raw")).toBeNull();
  });

  it("opens a new footnote's text field, so typing goes into the note", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await updateClientSettings({ formattingRowVisible: true });
    // The review's probe: the next keystroke replaced the empty note.
    const original =
      "\\documentclass{article}\n\\begin{document}\nDelta paragraph mentions Equation.\n\\end{document}";
    const saved = await mountSource(_fixture, original);
    const live = readMountedLatexVisualTestEditor(_fixture.container)!;
    live.commands.setTextSelection(1 + "Delta paragraph mentions".length);
    live.view.focus();
    await userEvent.click(page.getByRole("button", { name: "Insert", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "References" }));
    await userEvent.click(page.getByRole("menuitem", { name: /^Footnote/u }));
    await expect
      .poll(() => document.activeElement?.closest("[data-footnote-editor]") != null)
      .toBe(true);
    await userEvent.keyboard("New note.");
    await expect.poll(saved).toBe(original.replace("mentions", "mentions\\footnote{New note.}"));
  });

  it("lifts quoted prose with Backspace as Paragraph does, keeping its bytes", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: Backspace at Alpha made no write.
    const body = "Before.\n\\begin{quote}\nAlpha \\textit{B}\n\\end{quote}\nAfter.";
    const original = `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;
    const saved = await mountSource(_fixture, original);
    const live = readMountedLatexVisualTestEditor(_fixture.container)!;
    live.commands.setTextSelection(1 + "Before.".length + 1 + 2);
    live.view.focus();
    await userEvent.keyboard("{Backspace}");
    await expect.poll(saved).toBe(original.replace(body, "Before.\n\nAlpha \\textit{B}\n\nAfter."));
  });

  it("lifts a one-item list beside prose with Backspace or Shift-Tab", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: both keys made no write without blank lines around the list.
    for (const [environment, key] of [
      ["itemize", "{Backspace}"],
      ["enumerate", "{Shift>}{Tab}{/Shift}"],
    ] as const) {
      const body = `Before.\n\\begin{${environment}}\n\\item Alpha\n\\end{${environment}}\nAfter.`;
      const original = `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;
      const saved = await mountSource(_fixture, original);
      const live = readMountedLatexVisualTestEditor(_fixture.container)!;
      let alpha = 0;
      live.state.doc.descendants((node, position) => {
        if (node.text === "Alpha") alpha = position;
      });
      live.commands.setTextSelection(alpha);
      live.view.focus();
      await userEvent.keyboard(key);
      await expect.poll(saved).toBe(original.replace(body, "Before.\n\nAlpha\n\nAfter."));
    }
  });

  it("lifts a middle numbered item with Shift-Tab and keeps the next number, in one undo", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: Shift-Tab at Alpha restarted C at 1.
    const body = "Intro.\n\n\\begin{enumerate}\n\\item A\n\\item Alpha\n\\item C\n\\end{enumerate}";
    const original = `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;
    const saved = await mountSource(_fixture, original);
    const live = readMountedLatexVisualTestEditor(_fixture.container)!;
    let alpha = 0;
    live.state.doc.descendants((node, position) => {
      if (node.text === "Alpha") alpha = position;
    });
    live.commands.setTextSelection(alpha + 2);
    live.view.focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect
      .poll(saved)
      .toBe(
        original
          .replace("\\begin{document}", "\\usepackage{enumitem}\n\\begin{document}")
          .replace(
            body,
            "Intro.\n\n\\begin{enumerate}\n\\item A\n\\end{enumerate}\n\nAlpha\n\n\\begin{enumerate}[start=3]\n\\item C\n\\end{enumerate}",
          ),
      );
    await undoKeyboard();
    await expect.poll(saved).toBe(original);
  });

  /** Mounts the editor on `original`; returns the saved source as it changes. */
  async function mountSource(_fixture: _Fixture, original: string) {
    let current = original;
    function Harness() {
      const [source, setSource] = useState(current);
      const owner = useLatexVisualTestOwner(source);
      return (
        <LatexVisualEditor
          draftKey="browser-keyboard-test"
          fileRevision="r1"
          source={source}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => {
            const outcome = owner.edit(request, request.edit.source === current);
            if (!outcome.accepted) return outcome;
            current = outcome.snapshot.source;
            setSource(current);
            return outcome;
          }}
        />
      );
    }
    await _fixture.root0.rerender(<Harness />);
    await readingViewReady(_fixture);
    return () => current;
  }

  it("edits the exact source of a scientific block with unsupported commands", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const onOpenResult = vi.fn();
    const raw =
      "\\begin{theorem}\nFor $u_0 \\in L^2(\\Omega)$, $t \\ge 0$.\n\\custom{Keep}\n\\end{theorem}";
    let current = "\\documentclass{article}\n\\begin{document}\n" + raw + "\n\\end{document}";
    function Harness() {
      const [text, setText] = useState(current);
      const owner = useLatexVisualTestOwner(text);
      return (
        <LatexVisualEditor
          draftKey="browser-statement-test"
          fileRevision="r1"
          source={text}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onOpenResult={onOpenResult}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => {
            const outcome = owner.edit(request, request.edit.source === current);
            if (!outcome.accepted) return outcome;
            current = outcome.snapshot.source;
            setText(current);
            return outcome;
          }}
        />
      );
    }
    await _fixture.root0.rerender(<Harness />);
    await expect
      .poll(() => onOpenResult.mock.calls[0]?.[0])
      .toEqual({
        outcome: "source-only-content",
      });
    await page.getByRole("button", { name: "Edit this block’s LaTeX", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Block LaTeX source", exact: true })
      .fill(raw.replace("t \\ge 0", "t > 0"));
    await page.getByRole("button", { name: "Apply LaTeX", exact: true }).click();
    await expect.poll(() => current).toContain("$t > 0$");
    expect(current).toContain("$u_0 \\in L^2(\\Omega)$");
  });

  it("moves out of a figure's maths caption on Tab", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: after Tab, a typed Q landed in the caption.
    let current =
      "\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nBefore.\n\n\\begin{figure}\\includegraphics{f}\\caption{Rate $x$ end.}\\end{figure}\n\nAfter.\n\\end{document}";
    function Harness() {
      const [text, setText] = useState(current);
      const owner = useLatexVisualTestOwner(text);
      return (
        <LatexVisualEditor
          draftKey="browser-caption-tab-test"
          fileRevision="r1"
          source={text}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onOpenResult={() => {}}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => {
            const outcome = owner.edit(request, request.edit.source === current);
            if (!outcome.accepted) return outcome;
            current = outcome.snapshot.source;
            setText(current);
            return outcome;
          }}
        />
      );
    }
    await _fixture.root0.rerender(<Harness />);
    const caption = () =>
      _fixture.container.querySelector<HTMLElement>(
        ".scient-latex-figure-preview figcaption [contenteditable='true']",
      );
    await expect.poll(caption).toBeTruthy();
    caption()!.focus();
    await expect.poll(() => caption()!.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => caption()?.contains(document.activeElement) ?? false).toBe(false);
    await userEvent.keyboard("Q");
    await expect.poll(() => current).toContain("Q");
    expect(current).toContain("\\caption{Rate $x$ end.}");
  });

  it("removes an emptied maths caption and its label on a further Backspace", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: the emptied caption kept \\caption[short]{} and \\label{a}.
    let current =
      "\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\begin{figure}\\includegraphics{f}\\caption[short]{Rate $x$ end.}\\label{a}\\end{figure}\n\nAfter.\n\\end{document}";
    function Harness() {
      const [text, setText] = useState(current);
      const owner = useLatexVisualTestOwner(text);
      return (
        <LatexVisualEditor
          draftKey="browser-caption-remove-test"
          fileRevision="r1"
          source={text}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onOpenResult={() => {}}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => {
            const outcome = owner.edit(request, request.edit.source === current);
            if (!outcome.accepted) return outcome;
            current = outcome.snapshot.source;
            setText(current);
            return outcome;
          }}
        />
      );
    }
    await _fixture.root0.rerender(<Harness />);
    const caption = () =>
      _fixture.container.querySelector<HTMLElement>(
        ".scient-latex-figure-preview figcaption [contenteditable='true']",
      );
    await expect.poll(caption).toBeTruthy();
    // Put the caret after the caption's last letter, then erase it all.
    caption()!.focus();
    await expect.poll(() => document.activeElement).toBe(caption());
    const last = caption()!.querySelector("p")!.lastChild!;
    const range = document.createRange();
    range.setStart(last, last.textContent!.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    await userEvent.keyboard("{Backspace}".repeat(11));
    await expect.poll(() => current).toMatch(/\\caption\[short\]\{\s*\}\\label\{a\}/u);
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => current).not.toContain("\\caption");
    expect(current).not.toContain("\\label{a}");
    expect(current).toContain("\\begin{figure}\\includegraphics{f}\\end{figure}\n\nAfter.");
  });

  it("shows a source box as left-to-right monospace with its reason in the tooltip", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const raw =
      "\\begin{theorem}\nA long line of words that would be justified.\n\\custom{Keep}\n\\end{theorem}";
    const text = "\\documentclass{article}\n\\begin{document}\n" + raw + "\n\\end{document}";
    function Harness() {
      const owner = useLatexVisualTestOwner(text);
      return (
        <LatexVisualEditor
          draftKey="browser-raw-look-test"
          fileRevision="r1"
          source={text}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onOpenResult={() => {}}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => owner.edit(request, false)}
        />
      );
    }
    await _fixture.root0.rerender(<Harness />);
    const box = () => _fixture.container.querySelector<HTMLElement>(".scient-latex-visual-raw");
    await expect.poll(box).toBeTruthy();
    const pre = box()!.querySelector("pre")!;
    const style = getComputedStyle(pre);
    expect([style.textAlign, style.direction, style.fontSize, style.textIndent]).toEqual([
      "left",
      "ltr",
      "12px",
      "0px",
    ]);
    expect(pre.getAttribute("aria-description")).toBeTruthy();
    expect(box()!.querySelectorAll(":scope > p")).toHaveLength(0);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    container: undefined! as HTMLDivElement,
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
