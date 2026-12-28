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
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { mathReadingPreviewReady } from "./mathReadingPreview";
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
  editor(_fixture).view.focus();
  editor(_fixture).commands.setTextSelection({ from: 1, to: 5 });
  await advanceAdmissionClock();
  const highlight = () => _fixture.host.querySelector(".scient-latex-range-selection");
  expect(highlight()).toBeTruthy();
  readiness.hold = true;
  await userEvent.click(reading.querySelector<HTMLElement>(".scient-latex-mathfield")!);
  await vi.waitFor(async () => expect(reading.querySelector("math-field")).toBeTruthy());
  expect(document.activeElement).toBe(reading.querySelector("[data-node-view-wrapper]"));
  expect((document.activeElement as HTMLElement).isContentEditable).toBe(false);
  await advanceAdmissionClock();
  expect(highlight()).toBeNull();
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
  await userEvent.keyboard("{Escape}");
  await advanceAdmissionClock();
  expect(reading.dataset.mathEditorAdmission).toBeUndefined();
  expect(highlight()).toBeTruthy();
  editor(_fixture).commands.setTextSelection(2);
  await advanceAdmissionClock();
  expect(reading.querySelector("math-field")).toBeNull();
});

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
  ["a locked alignat", String.raw`\begin{alignat}{2}x&=1&y&=2\end{alignat}`, ""],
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
