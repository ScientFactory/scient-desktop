import { render as _fixtureRender, type Screen } from "../../../test/render";
import { useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const DRAFT = "browser-environment-container-test";

describe("generic environment container keys", () => {
  it("keeps Enter inside the body, keeps the wrapper on Backspace and deletes the whole container", async () => {
    await using fixture = createFixture();
    fixture.cleanup.defer(async () => {
      await fixture.root.unmount();
      fixture.container.remove();
      clearVisualDraft(DRAFT);
    });
    clearVisualDraft(DRAFT);
    await page.viewport(1400, 900);
    fixture.container = document.createElement("div");
    Object.assign(fixture.container.style, { width: "1200px", height: "900px" });
    document.body.append(fixture.container);
    fixture.root = fixture.stack.use(
      await _fixtureRender(null, { container: fixture.container, router: false }),
    );

    const original =
      "\\documentclass{article}\n\\begin{document}\nBefore.\n\n\\begin{exercise}[Hard]\nFirst line.\n\\end{exercise}\n\nAfter.\n\\end{document}\n";
    let current = original;
    function Harness() {
      const [source, setSource] = useState(current);
      const owner = useLatexVisualTestOwner(source);
      return (
        <LatexVisualEditor
          draftKey={DRAFT}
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
    await fixture.root.rerender(<Harness />);
    const editor = () => readMountedLatexVisualTestEditor(fixture.container) as Editor | null;
    await expect
      .poll(() => !!editor() && editor()!.view.dom.dataset.latexLoading === undefined, {
        timeout: 5_000,
      })
      .toBe(true);
    const label = () =>
      fixture.container.querySelector<HTMLElement>(".scient-latex-environment-label");
    await expect.poll(label).toBeTruthy();
    expect(label()!.textContent).toBe("exercise[Hard]");
    expect(fixture.container.querySelector(".scient-latex-visual-raw")).toBeNull();

    const find = (text: string) => {
      let at = -1;
      editor()!.state.doc.descendants((node, position) => {
        if (node.isText && node.text?.includes(text)) at = position + node.text.indexOf(text);
      });
      return at;
    };
    const live = editor()!;
    live.view.focus();

    // Enter at the end of the last child adds a paragraph inside the body.
    const end = find("First line.") + "First line.".length;
    live.view.dispatch(live.state.tr.setSelection(TextSelection.create(live.state.doc, end)));
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("Second");
    await expect
      .poll(() => current)
      .toBe(original.replace("First line.\n", "First line.\n\nSecond\n"));

    // Backspace at the start of the body changes nothing: the wrapper lines stay.
    const start = find("First line.");
    live.view.dispatch(live.state.tr.setSelection(TextSelection.create(live.state.doc, start)));
    await userEvent.keyboard("{Backspace}");
    await userEvent.keyboard("Ok ");
    await expect.poll(() => current).toContain("\\begin{exercise}[Hard]\nOk First line.");
    expect(current).toContain("\\end{exercise}\n\nAfter.");

    // Selecting the container and deleting it removes the whole environment.
    let container = -1;
    live.state.doc.descendants((node, position) => {
      if (node.type.name === "latexScientific") container = position;
    });
    live.view.dispatch(live.state.tr.setSelection(NodeSelection.create(live.state.doc, container)));
    await userEvent.keyboard("{Delete}");
    await expect
      .poll(() => current)
      .toBe("\\documentclass{article}\n\\begin{document}\nBefore.\n\nAfter.\n\\end{document}\n");
  });
});

function createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    container: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
