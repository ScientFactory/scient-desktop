import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { render } from "../../../test/render";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { pagedLayoutSettled, latexPagedKey } from "./latexPagedGeometry";
import { mathReadingPreviewReady } from "./mathReadingPreview";
import { openingMathPending } from "./latexOpeningReady";
import { latexEquationReferencesKey } from "./latexEquationReferences";
import { batch, click, press } from "./latexCdpInput.testkit";

function openingPreview() {
  const host = document.createElement("span");
  host.className = "scient-latex-math-preview";
  const content = document.createElement("span");
  content.dataset.mathPreviewContent = "";
  host.attachShadow({ mode: "open" }).append(content);
  return { host, content };
}

it("advances through pending previews and rechecks earlier retries before opening", () => {
  const root = document.createElement("div");
  const first = openingPreview();
  const second = openingPreview();
  const last = openingPreview();
  root.append(first.host, second.host, last.host);
  const pending = openingMathPending(root);
  first.host.dataset.mathPreviewFallback = "";
  first.content.dataset.mathPreviewReady = "true";
  expect(pending()).toBe(true);
  const read = vi.spyOn(first.host.shadowRoot!, "querySelector");
  try {
    second.content.dataset.mathPreviewReady = "true";
    expect(pending()).toBe(true);
    expect(read).not.toHaveBeenCalled();
    delete first.content.dataset.mathPreviewReady;
    last.content.dataset.mathPreviewReady = "true";
    expect(pending()).toBe(true);
    expect(read).toHaveBeenCalled();
    first.content.dataset.mathPreviewReady = "true";
    expect(pending()).toBe(false);
  } finally {
    read.mockRestore();
  }
});

it("checks replacements and parked hosts even when the waiting position disappears", () => {
  const root = document.createElement("div");
  const parked = document.createElement("span");
  parked.className = "scient-latex-math-preview";
  parked.dataset.mathPreviewReady = "true";
  const staged = openingPreview();
  staged.host.dataset.mathEditorStaging = "";
  const waiting = openingPreview();
  root.append(parked, staged.host, waiting.host);
  const pending = openingMathPending(root);
  expect(pending()).toBe(true);
  waiting.host.remove();
  const replacement = openingPreview();
  staged.host.replaceWith(replacement.host);
  expect(pending()).toBe(true);
  replacement.content.dataset.mathPreviewReady = "true";
  expect(pending()).toBe(false);
  delete parked.dataset.mathPreviewReady;
  expect(pending()).toBe(true);
  parked.replaceWith(staged.host);
  expect(pending()).toBe(false);
  delete staged.host.dataset.mathEditorStaging;
  expect(pending()).toBe(true);
});

it("refreshes reference targets when only the project's completeness changes", async () => {
  const source =
    "\\documentclass{article}\n\\begin{document}\n" +
    "\\section{Start}\\label{sec:start}\n\nSee \\ref{sec:start}.\n\\end{document}";
  const onEdit = vi.fn();
  function Harness() {
    const owner = useLatexVisualTestOwner(source);
    const [missing, setMissing] = useState(false);
    return (
      <>
        <button type="button" data-toggle-include onClick={() => setMissing((v) => !v)}>
          Toggle chapter
        </button>
        <LatexVisualEditor
          stableOpening
          draftKey="opening-include"
          fileRevision="r1"
          source={source}
          sourceSnapshot={owner.snapshot}
          projectIncomplete={missing}
          disabled={false}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={onEdit}
        />
      </>
    );
  }
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  document.body.append(host);
  try {
    await using _screen = await render(<Harness />, { container: host, router: false });
    await expect.poll(() => !!readMountedLatexVisualTestEditor(host)).toBe(true);
    const editor = readMountedLatexVisualTestEditor(host)!;
    const number = () =>
      latexEquationReferencesKey.getState(editor.state)?.labels.get("sec:start")?.number;
    await expect.poll(number).toBe("1");
    const toggle = host.querySelector<HTMLButtonElement>("[data-toggle-include]")!;
    toggle.click();
    await expect.poll(number).toBeNull();
    toggle.click();
    await expect.poll(number).toBe("1");
    expect(readMountedLatexVisualTestEditor(host)).toBe(editor);
    expect(onEdit).not.toHaveBeenCalled();
  } finally {
    host.remove();
  }
});

it("opens a mid-sized document locally if its projection worker cannot start", async () => {
  const source =
    "\\documentclass{article}\\begin{document}" +
    "Local text. ".repeat(370) +
    "Last word.\\end{document}";
  const attempts = vi.fn();
  const NativeWorker = window.Worker;
  class TestWorker extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      if (String(url).includes("visualProcessing.worker")) {
        attempts();
        throw new Error("unavailable");
      }
      super(url, options);
    }
  }
  vi.stubGlobal("Worker", TestWorker);
  const onEdit = vi.fn();
  function Harness() {
    const owner = useLatexVisualTestOwner(source);
    return (
      <LatexVisualEditor
        stableOpening
        draftKey="worker-unavailable"
        fileRevision="1"
        source={source}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={onEdit}
      />
    );
  }
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  document.body.append(host);
  try {
    await using _screen = await render(<Harness />, { container: host, router: false });
    await expect
      .poll(() => host.querySelector(".scient-latex-visual-document")?.textContent, {
        timeout: 15000,
      })
      .toContain("Last word.");
    expect(attempts).toHaveBeenCalled();
    expect(host.textContent).not.toContain("Retry Visual");
    expect(onEdit).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    host.remove();
  }
});

it("opens once with complete pages and local ink, keeps focus outside until clicked and stays open through edits", async () => {
  const source =
    "\\documentclass{article}\n\\begin{document}\nLead paragraph.\n\n" +
    Array.from({ length: 36 }, (_, i) => "Value $\\frac{1}{" + (i + 1) + "}$ follows.\n\n").join(
      "",
    ) +
    "\\begin{tabular}{cc}\nAlpha & Beta \\\\\nGamma & Delta\n\\end{tabular}\n\\end{document}\n";
  let actual = source;
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  document.body.append(host);
  const states: boolean[] = [];
  const watch = new MutationObserver(() => {
    const area = host.querySelector<HTMLElement>(".scient-latex-visual-workspace");
    if (area && states.at(-1) !== area.inert) states.push(area.inert);
  });
  watch.observe(host, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["inert"],
  });
  const ready = vi.fn();
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    return (
      <>
        <textarea aria-label="Adjacent draft" autoFocus defaultValue="Unsent" />
        <LatexVisualEditor
          stableOpening
          draftKey="stable-opening"
          fileRevision="r1"
          source={value}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onOpenResult={ready}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(req) => {
            const out = owner.edit(req);
            if (out.accepted) {
              actual = out.snapshot.source;
              setValue(actual);
            }
            return out;
          }}
        />
      </>
    );
  }
  try {
    await using _screen = await render(<Harness />, { container: host, router: false });
    await expect.poll(() => states.at(-1), { timeout: 20000 }).toBe(false);
    expect(states).toEqual([true, false]);
    const editor = readMountedLatexVisualTestEditor(host)!;
    expect(latexPagedKey.getState(editor.state)?.plan?.pages).toBeGreaterThan(0);
    expect(pagedLayoutSettled(editor.view)).toBe(true);
    // A staging copy must not survive into the interactive document.
    expect(
      document.querySelector("body > .scient-latex-visual-document[inert][aria-hidden=true] > *"),
    ).toBeNull();
    const ink = [...editor.view.dom.querySelectorAll(".scient-latex-math-preview")];
    expect(ink.length).toBe(36);
    expect(ink.every((el) => mathReadingPreviewReady(el))).toBe(true);
    const draft = host.querySelector("textarea")!;
    expect(document.activeElement).toBe(draft);
    expect(ready).toHaveBeenCalledTimes(1);
    expect(actual).toBe(source);
    const denominator = [...ink[1]!.shadowRoot!.querySelectorAll("*")].find(
      (node) => !node.children.length && node.textContent === "2",
    )!;
    const box = denominator.getBoundingClientRect();
    expect(box.width).toBeGreaterThan(0);
    let hit = false;
    host.addEventListener(
      "pointerdown",
      (event) => {
        hit = ink[1]!
          .shadowRoot!.elementsFromPoint(event.clientX, event.clientY)
          .includes(denominator);
      },
      { capture: true, once: true },
    );
    await batch([
      ...click(box.left + box.width * 0.8, box.top + box.height * 0.55),
      ...press("7", "Digit7", 55, { text: "7" }),
    ]);
    const afterMath = source.replace("{2}", "{27}");
    expect(hit).toBe(true);
    await expect.poll(() => actual, { timeout: 8000 }).toBe(afterMath);
    expect(draft.value).toBe("Unsent");
    const p = editor.view.dom.querySelector("p")!;
    await userEvent.click(p);
    await userEvent.keyboard("{End}x");
    const afterProse = afterMath.replace("Lead paragraph.", "Lead paragraph.x");
    await expect.poll(() => actual).toBe(afterProse);
    const cell = host.querySelector<HTMLElement>(".scient-latex-inline-field-content")!;
    expect(cell.textContent).toBe("Alpha");
    await userEvent.click(cell);
    await userEvent.keyboard("{End}y");
    await expect.poll(() => actual).toBe(afterProse.replace("Alpha", "Alphay"));
    expect(draft.value).toBe("Unsent");
    expect(states).toEqual([true, false]);
  } finally {
    watch.disconnect();
    host.remove();
  }
});

it("keeps a settled page plan for a short edit and reflows a changed line count", async () => {
  const initial =
    "\\documentclass{article}\n\\begin{document}\nShort lead.\n\n" +
    "\\newpage\n\nSecond page.\n\nThird paragraph.\n\\end{document}\n";
  let saved = initial;
  function Harness() {
    const [source, setSource] = useState(initial);
    const owner = useLatexVisualTestOwner(source);
    return (
      <LatexVisualEditor
        stableOpening
        draftKey="stable-opening-local-flow"
        fileRevision="r1"
        source={source}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(req) => {
          const out = owner.edit(req);
          if (out.accepted) {
            saved = out.snapshot.source;
            setSource(saved);
          }
          return out;
        }}
      />
    );
  }
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  document.body.append(host);
  try {
    await using _screen = await render(<Harness />, { container: host, router: false });
    await expect
      .poll(() => host.querySelector<HTMLElement>(".scient-latex-visual-workspace")?.inert, {
        timeout: 15000,
      })
      .toBe(false);
    const editor = readMountedLatexVisualTestEditor(host)!;
    const layout = () => latexPagedKey.getState(editor.state)!;
    const before = layout();
    expect(before.plan?.pages).toBe(2);
    const laidOut = vi.fn();
    editor.view.dom.addEventListener("scient-latex-layout", laidOut, { once: true });
    editor.view.dispatch(editor.state.tr.insertText("x", 3));
    await expect.poll(() => saved).toBe(initial.replace("Short", "Shxort"));
    await vi.waitFor(() => expect(laidOut).toHaveBeenCalled());
    await expect.poll(() => pagedLayoutSettled(editor.view)).toBe(true);
    // A converged pass keeps the transaction-mapped presentation without republishing it.
    expect(layout().revision).toBe(before.revision);
    expect(layout().plan).toBe(before.plan);
    expect(layout().geometry.at(-1)?.from).toBe(before.geometry.at(-1)!.from + 1);
    editor.view.dispatch(editor.state.tr.insertText("more words ".repeat(80), 3));
    await expect.poll(() => layout().geometry.length).toBeGreaterThan(before.geometry.length);
    await expect.poll(() => pagedLayoutSettled(editor.view)).toBe(true);
    expect(layout().plan).not.toBe(before.plan);
  } finally {
    host.remove();
  }
});

it("batches a second concealed measurement when the layout configuration changes", async () => {
  const pages = 30;
  const source =
    "\\documentclass{article}\n\\begin{document}\n" +
    Array.from(
      { length: pages },
      (_, i) =>
        "Sample page " +
        i +
        ". " +
        "An observer updates the estimate. ".repeat(8) +
        "The state $x_{" +
        i +
        "}$ is recorded on this sheet.",
    ).join("\n\n\\newpage\n\n") +
    "\n\\end{document}";
  const onEdit = vi.fn();
  function Harness() {
    const owner = useLatexVisualTestOwner(source);
    return (
      <LatexVisualEditor
        stableOpening
        draftKey="concealed-remeasurement"
        fileRevision="r1"
        source={source}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={onEdit}
      />
    );
  }
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:950px;height:700px";
  document.body.append(host);
  let publications = 0;
  let clones = 0;
  const copies = new MutationObserver((records) => {
    for (const record of records) {
      if (
        record.target instanceof Element &&
        record.target.matches(".scient-latex-visual-document[inert][aria-hidden=true]")
      )
        clones += record.addedNodes.length;
    }
  });
  const ranges = () => {
    const editor = readMountedLatexVisualTestEditor(host);
    return (
      editor &&
      latexPagedKey.getState(editor.state)?.geometry?.map(({ from, to, page }) => [from, to, page])
    );
  };
  let first: ReturnType<typeof ranges>;
  host.addEventListener("scient-latex-layout", (event) => {
    if (!(event.target instanceof HTMLElement) || !event.target.closest("[data-latex-staging]"))
      return;
    // A provisional pass can precede the inline formulas. Compare the same
    // rendered content on both sides of the configuration invalidation.
    const editor = readMountedLatexVisualTestEditor(host);
    if (!editor || !pagedLayoutSettled(editor.view) || document.fonts.status === "loading") return;
    const ink = [...editor.view.dom.querySelectorAll(".scient-latex-math-preview")];
    if (ink.length !== pages || !ink.every(mathReadingPreviewReady)) return;
    if (++publications !== 1) return;
    first = ranges();
    copies.observe(document.body, { childList: true, subtree: true });
    event.target.dispatchEvent(new CustomEvent("scient-latex-layout-config"));
  });
  try {
    await using _screen = await render(<Harness />, { container: host, router: false });
    await expect
      .poll(() => host.querySelector<HTMLElement>(".scient-latex-visual-workspace")?.inert, {
        timeout: 20000,
      })
      .toBe(false);
    expect(publications).toBeGreaterThanOrEqual(2);
    expect(host.querySelectorAll(".scient-latex-page-sheet")).toHaveLength(pages);
    expect(first?.length).toBeGreaterThan(pages);
    expect(ranges()).toEqual(first);
    expect(onEdit).not.toHaveBeenCalled();
    expect(clones).toBe(0);
  } finally {
    copies.disconnect();
    host.remove();
  }
});

it("resumes a hidden opening and refreshes equal-width running marks", async () => {
  const initial =
    "\\documentclass{article}\n\\usepackage{fancyhdr}\n\\pagestyle{fancy}\n\\fancyhead[L]{\\rightmark}\n\\begin{document}\n\\section{East}\n\nBody.\n\\newpage\n\nAnother page.\n\\end{document}";
  let saved = initial;
  function Harness() {
    const [source, setSource] = useState(initial);
    const owner = useLatexVisualTestOwner(source);
    return (
      <LatexVisualEditor
        stableOpening
        draftKey="hidden-opening-mark"
        fileRevision="r1"
        source={source}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(req) => {
          const out = owner.edit(req);
          if (out.accepted) {
            saved = out.snapshot.source;
            setSource(saved);
          }
          return out;
        }}
      />
    );
  }
  const host = document.createElement("div");
  host.style.cssText = "display:none;flex-direction:column;width:900px;height:700px";
  document.body.append(host);
  try {
    await using _screen = await render(<Harness />, { container: host, router: false });
    await expect.poll(() => !!readMountedLatexVisualTestEditor(host)).toBe(true);
    await expect
      .poll(() => host.querySelector<HTMLElement>(".scient-latex-visual-workspace")?.inert)
      .toBe(true);
    host.style.display = "flex";
    const header = () =>
      Array.from(
        host.querySelectorAll(".scient-latex-running-header"),
        (node) => node.textContent,
      ).join("");
    await expect.poll(header, { timeout: 15000 }).toContain("East");
    const editor = readMountedLatexVisualTestEditor(host)!;
    editor.view.dispatch(editor.state.tr.insertText("West", 1, 5));
    await expect.poll(() => saved).toContain("{West}");
    await expect.poll(header).toContain("West");
    expect(header()).not.toContain("East");
  } finally {
    host.remove();
  }
});
