/**
 * Text > Formatting in LaTeX Visual, with real pointer and keyboard input: the submenu stays open
 * across several styles, and Escape gives the editor back its focus and selection.
 */
import { render as _fixtureRender } from "../../../test/render";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";
import type { Editor } from "@tiptap/core";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "~/index.css";
import "./scient-latex.css";

const draftKey = "synthetic-formatting-menu";
let source = "";

async function mount(_fixture: _Fixture, body = "Hello world.") {
  await page.viewport(1400, 900);
  source = `\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n${body}\n\\end{document}`;
  clearVisualDraft(draftKey);
  const host = document.createElement("div");
  host.style.cssText = "width:1200px;height:850px;position:relative;background:white;color:black;";
  document.body.append(host);
  _fixture.cleanup.defer(() => {
    host.remove();
    clearVisualDraft(draftKey);
  });
  const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
  function Harness() {
    const [text, setText] = useState(source);
    const owner = useLatexVisualTestOwner(text);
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
          const outcome = owner.edit(request, request.edit.source === source);
          if (!outcome.accepted) return outcome;
          source = outcome.snapshot.source;
          setText(source);
          return outcome;
        }}
      />
    );
  }
  await root.rerender(<Harness />);
  const prose = await vi.waitFor(() => {
    const element = host.querySelector<HTMLElement & { editor?: Editor }>(".ProseMirror");
    expect(element?.editor).toBeDefined();
    return element!;
  });
  return { host, prose, editor: prose.editor! };
}

it("keeps Text > Formatting open across several styles, then Escape gives the editor back its selection", async () => {
  await using _fixture = _createFixture();
  const { host, prose, editor } = await mount(_fixture);
  await userEvent.dblClick(page.elementLocator(prose).getByText("Hello world."), {
    position: { x: 8, y: 6 },
  });
  await vi.waitFor(() =>
    expect(
      editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to),
    ).toBe("Hello"),
  );
  const selected = [editor.state.selection.from, editor.state.selection.to];

  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.getByRole("menuitem", { name: "Formatting", exact: true }).click();
  const item = (label: string) =>
    page.getByRole("menuitemcheckbox", { name: new RegExp(`^${label}`, "u") });
  const stillOpen = async (label: string) => {
    expect(prose.matches(":focus-within")).toBe(false);
    await expect.element(item(label)).toBeVisible();
  };

  await item("Bold").click();
  await expect.poll(() => source).toContain("\\textbf{Hello}");
  await stillOpen("Bold");
  await expect.element(item("Bold")).toHaveAttribute("aria-checked", "true");

  await item("Underline").click();
  await expect
    .poll(() => source)
    .toMatch(/\\uline\{\\textbf\{Hello\}\}|\\textbf\{\\uline\{Hello\}\}/u);
  await stillOpen("Underline");
  await expect.element(item("Underline")).toHaveAttribute("aria-checked", "true");

  // Keyboard: from Underline, the arrow moves to Strikethrough and Enter applies it.
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.poll(() => source).toContain("\\sout");
  await stillOpen("Strikethrough");

  // Escape closes the submenu, then the Text menu; the editor gets focus and its selection.
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => prose.matches(":focus-within")).toBe(true);
  expect(host.ownerDocument.querySelector('[role="menuitemcheckbox"]')).toBeNull();
  expect([editor.state.selection.from, editor.state.selection.to]).toEqual(selected);
});

it("closes Text > Formatting after a style inside a formula, which keeps focus", async () => {
  await using _fixture = _createFixture();
  const { host } = await mount(_fixture, "Before \\(x+y\\) after.");
  await expect.poll(() => host.querySelector(".scient-latex-mathfield")).toBeTruthy();
  await userEvent.click(host.querySelector<HTMLElement>(".scient-latex-mathfield")!);
  await expect.poll(() => host.querySelector("math-field")).toBeTruthy();
  const math = host.querySelector<HTMLElement>("math-field")!;
  await userEvent.click(math);
  await expect.poll(() => math.matches(":focus-within")).toBe(true);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  const before = source;

  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.getByRole("menuitem", { name: "Formatting", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: /^Bold/u }).click();
  await expect.poll(() => source).not.toBe(before);
  await expect.poll(() => document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
  await expect.poll(() => math.matches(":focus-within")).toBe(true);
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    stack,
    cleanup,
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
