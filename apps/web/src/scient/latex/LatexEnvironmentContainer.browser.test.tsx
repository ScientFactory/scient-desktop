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

async function mountEditor(fixture: ReturnType<typeof createFixture>, original: string) {
  clearVisualDraft(DRAFT);
  await page.viewport(1400, 900);
  fixture.container = document.createElement("div");
  Object.assign(fixture.container.style, { width: "1200px", height: "900px" });
  document.body.append(fixture.container);
  fixture.root = fixture.stack.use(
    await _fixtureRender(null, { container: fixture.container, router: false }),
  );
  const state = { current: original };
  function Harness() {
    const [source, setSource] = useState(state.current);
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
          const outcome = owner.edit(request, request.edit.source === state.current);
          if (!outcome.accepted) return outcome;
          state.current = outcome.snapshot.source;
          setSource(state.current);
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
  const find = (text: string) => {
    let at = -1;
    editor()!.state.doc.descendants((node, position) => {
      if (node.isText && node.text?.includes(text)) at = position + node.text.indexOf(text);
    });
    return at;
  };
  return { editor: () => editor()!, find, source: () => state.current };
}

describe("generic environment container edges", () => {
  it("refuses Backspace and typing over a selection that crosses the opening line", async () => {
    await using fixture = createFixture();
    fixture.cleanup.defer(async () => {
      await fixture.root.unmount();
      fixture.container.remove();
      clearVisualDraft(DRAFT);
    });
    const original =
      "\\documentclass{article}\n\\begin{document}\nBefore.\n\n\\begin{exercise}[Hard]\nFirst line.\n\\end{exercise}\n\nAfter.\n\\end{document}\n";
    const mounted = await mountEditor(fixture, original);
    const live = mounted.editor();
    live.view.focus();
    const select = () =>
      live.view.dispatch(
        live.state.tr.setSelection(
          TextSelection.create(
            live.state.doc,
            mounted.find("Before.") + 3,
            mounted.find("First line.") + "First".length,
          ),
        ),
      );
    select();
    await userEvent.keyboard("{Backspace}");
    select();
    await userEvent.keyboard("X");
    // Both wrapper lines and the text on either side stay; nothing was saved.
    await expect.poll(() => live.state.doc.textContent).toContain("Before.");
    expect(mounted.source()).toBe(original);
    expect(live.state.doc.textContent).toContain("First line.");
    expect(fixture.container.querySelector(".scient-latex-environment-label")).toBeTruthy();
  });
});

describe("generic environment container clipboard", () => {
  it("copies a selected box as its exact source, refuses to cut it and cuts text inside it", async () => {
    await using fixture = createFixture();
    fixture.cleanup.defer(async () => {
      await fixture.root.unmount();
      fixture.container.remove();
      clearVisualDraft(DRAFT);
    });
    const box = "\\begin{exercise}[Hard]\nFirst line.\n\\end{exercise}";
    const original = `\\documentclass{article}\n\\begin{document}\nBefore.\n\n${box}\n\nAfter.\n\\end{document}\n`;
    const mounted = await mountEditor(fixture, original);
    const live = mounted.editor();
    live.view.focus();
    let container = -1;
    live.state.doc.descendants((node, position) => {
      if (node.type.name === "latexScientific") container = position;
    });
    const send = (type: "copy" | "cut") => {
      live.view.dispatch(
        live.state.tr.setSelection(NodeSelection.create(live.state.doc, container)),
      );
      const data = new DataTransfer();
      live.view.dom.dispatchEvent(
        new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }),
      );
      return data;
    };

    expect(send("copy").getData("text/plain")).toBe(box);

    send("cut");
    await expect
      .poll(() => fixture.container.textContent)
      .toContain("This edit is unavailable in Visual.");
    expect(live.state.doc.textContent).toContain("First line.");
    expect(mounted.source()).toBe(original);
    expect(fixture.container.querySelector(".scient-latex-environment-label")).toBeTruthy();

    // The review's probe: text wholly inside the box cuts like any text.
    let text = -1;
    live.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "First line.") text = position;
    });
    live.view.dispatch(
      live.state.tr.setSelection(TextSelection.create(live.state.doc, text, text + 3)),
    );
    const data = new DataTransfer();
    live.view.dom.dispatchEvent(
      new ClipboardEvent("cut", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    expect(data.getData("text/plain")).toBe("Fir");
    await expect.poll(() => mounted.source()).toBe(original.replace("First line.", "st line."));
  });
});

describe("nested environment container clipboard", () => {
  it("copies a selected inner box as its exact source", async () => {
    await using fixture = createFixture();
    fixture.cleanup.defer(async () => {
      await fixture.root.unmount();
      fixture.container.remove();
      clearVisualDraft(DRAFT);
    });
    // The review's probe: the copy lost the box and the macro, giving `Some  text.`.
    const inner = "\\begin{widget}\nSome \\sample{x} text.\n\\end{widget}";
    const original = `\\documentclass{article}\n\\newcommand{\\sample}[1]{Red: #1}\n\\begin{document}\n\\begin{widget}\nOutside.\n\n${inner}\n\\end{widget}\n\\end{document}\n`;
    const mounted = await mountEditor(fixture, original);
    const live = mounted.editor();
    live.view.focus();
    let box = -1;
    live.state.doc.descendants((node, position) => {
      if (node.type.name === "latexScientific") box = position;
    });
    live.view.dispatch(live.state.tr.setSelection(NodeSelection.create(live.state.doc, box)));
    const data = new DataTransfer();
    live.view.dom.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    expect(data.getData("text/plain")).toBe(inner);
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
