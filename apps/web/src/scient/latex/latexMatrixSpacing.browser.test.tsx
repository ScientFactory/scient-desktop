import { render as _fixtureRender, type Screen } from "../../../test/render";
import { observeLatexSelectionPresentation } from "./latexSelectionPresentation.testkit";
import { createRef, type ReactNode } from "react";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";
import type { MathfieldElement } from "mathlive";
import { insertMatrix } from "../math/input/matrix";
import { LatexMathField, type LatexMathFieldHandle } from "./LatexMathField";
import "./scient-latex.css";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

let published = "";

async function _cleanupFixture0(_fixture: _Fixture) {
  await _fixture.root0?.unmount();
  _fixture.host?.remove();
  _fixture.host = undefined;
  _fixture.root0 = undefined;
}

async function mount(_fixture: _Fixture, value: string, display = true) {
  await page.viewport(1400, 900);
  published = value;
  _fixture.host = document.createElement("div");
  _fixture.host.className = "scient-latex-visual-workspace";
  _fixture.host.style.cssText =
    "width:1200px;height:850px;padding:40px;background:white;color:black;";
  document.body.append(_fixture.host);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
  _fixture.selectionPresentation = _fixture.stack.use(
    observeLatexSelectionPresentation(_fixture.host),
  );
  await _fixture.root0.rerender(
    <LatexMathField
      ref={_fixture.handle}
      value={value}
      display={display}
      disabled={false}
      onChange={(value) => {
        published = value;
        return { accepted: true, value };
      }}
      onFocus={() => {}}
      onExit={() => {}}
      onExtendOutside={() => false}
      onUndo={() => false}
      onRemoveEmpty={() => {}}
      onShortcut={() => false}
      onShortcutHint={() => {}}
      formatCopiedMath={(value) => value}
      parsePastedMath={(value) => value}
    />,
  );
  await expect.poll(() => _fixture.handle.current).toBeTruthy();
  _fixture.handle.current!.focus();
  await expect.poll(() => _fixture.host?.querySelector("math-field")).toBeTruthy();
  const math = _fixture.host.querySelector<MathfieldElement>("math-field")!;
  await expect.poll(() => math.getValue()).toBeTruthy();
  await userEvent.click(math);
  await _fixture.selectionPresentation!.wait();
  return math;
}

interface Atom {
  type?: string;
  value?: string;
  environmentName?: string;
  rowCount: number;
  colCount: number;
  rowGaps: { dimension: number; unit?: string }[];
  getCell(row: number, column: number): Atom[];
}
function model(math: MathfieldElement) {
  return (
    math as unknown as { _mathfield: { model: { atoms: Atom[]; offsetOf(atom: Atom): number } } }
  )._mathfield.model;
}
function matrix(math: MathfieldElement, environment = "bmatrix") {
  const array = model(math).atoms.find(
    (atom) => atom.type === "array" && atom.environmentName === environment,
  );
  expect(array).toBeTruthy();
  return array!;
}
function cell(math: MathfieldElement, row = 0, column = 0, environment = "bmatrix") {
  math.position = model(math).offsetOf(matrix(math, environment).getCell(row, column).at(-1)!);
}
function spaced(math: MathfieldElement, rows: number, environment = "bmatrix") {
  expect(matrix(math, environment).rowCount).toBe(rows);
  expect(matrix(math, environment).rowGaps.slice(0, rows - 1)).toEqual(
    Array.from({ length: rows - 1 }, () => ({ dimension: 0.12, unit: "em" })),
  );
}

// Every display matrix takes the same row-gap path; math/input/matrixSpacing.test.ts runs
// each environment's source. Here: the bare matrix, as MathLive names it.
it.each(["matrix"] as const)(
  "%s retains explicit spacing across native row commands, undo/redo and a source reload",
  async (environment) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const math = await mount(
      _fixture,
      insertMatrix({ from: 0, to: 0 }, environment, 3, 3, true)!.insert,
    );
    spaced(math, 3, environment);
    cell(math, 1, 1, environment);
    expect(math.executeCommand("addRowAfter")).toBe(true);
    spaced(math, 4, environment);
    // The host owns history; record the completed native mutation here to
    // verify MathLive's JSON snapshot preserves gaps on restore.
    (math as unknown as { _mathfield: { snapshot(): void } })._mathfield.snapshot();
    expect(math.executeCommand("undo")).toBe(true);
    spaced(math, 3, environment);
    expect(math.executeCommand("redo")).toBe(true);
    spaced(math, 4, environment);
    cell(math, 0, 0, environment);
    math.executeCommand("addRowBefore");
    spaced(math, 5, environment);
    cell(math, 2, 0, environment);
    math.executeCommand("removeRow");
    spaced(math, 4, environment);
    cell(math, 0, 0, environment);
    math.executeCommand("addColumnAfter");
    expect(matrix(math, environment).colCount).toBe(4);
    spaced(math, 4, environment);
    math.executeCommand("removeColumn");
    expect(matrix(math, environment).colCount).toBe(3);
    spaced(math, 4, environment);
    await _fixture.selectionPresentation!.wait();
    expect(_fixture.handle.current!.flush()).toBe(true);
    await expect.poll(() => published).toBe(math.getValue("latex-without-placeholders"));
    math.setValue(published);
    spaced(math, 4, environment);
    cell(math, 3, 0, environment);
    math.executeCommand("addRowAfter");
    spaced(math, 5, environment);
  },
);

it("does not modify compact, inline, or author-defined matrices on mount or when adding a row", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const math = await mount(_fixture, String.raw`\begin{bmatrix}a&b\\c&d\end{bmatrix}`);
  const original = math.getValue();
  await _fixture.selectionPresentation!.wait();
  expect(math.getValue()).toBe(original);
  cell(math);
  math.executeCommand("addRowAfter");
  expect(math.getValue()).not.toContain("[0.12");
  for (const gap of ["2pt", "0em", "-0.12em", "0.3em"]) {
    math.setValue(`\\begin{bmatrix}a&b\\\\[${gap}]c&d\\end{bmatrix}`);
    const before = matrix(math).rowGaps.map((gap) => ({ ...gap }));
    cell(math);
    math.executeCommand("addRowAfter");
    expect(matrix(math).rowGaps).toEqual(before);
  }
  for (const environment of ["smallmatrix", "cases", "aligned"]) {
    math.setValue(`\\begin{${environment}}a&b\\\\c&d\\end{${environment}}`);
    cell(math, 0, 0, environment);
    math.executeCommand("addRowAfter");
    expect(math.getValue()).not.toContain("[0.12");
  }
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  const handle = createRef<LatexMathFieldHandle>();
  return {
    handle,
    host: undefined! as HTMLDivElement | undefined,
    stack,
    selectionPresentation: undefined as
      | ReturnType<typeof observeLatexSelectionPresentation>
      | undefined,
    cleanup,
    root0: undefined! as Screen | undefined,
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
