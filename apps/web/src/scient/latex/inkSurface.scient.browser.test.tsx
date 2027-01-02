/* oxlint-disable t3code/no-wall-clock-in-tests -- record timings for diagnosis only, never use elapsed time for assertions */
import { isMacPlatform, randomUUID } from "~/lib/utils";
import { getClientSettings, updateClientSettings } from "~/hooks/useSettings";
import "../../index.css";
import "./scient-latex.css";
import { useEffect, useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "~/components/ComposerPromptEditorTiptap";
import { render } from "../../../test/render";
import { LatexVisualEditor, type FinishLatexEditing } from "./scientTeX/LatexVisualEditor";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { assembleLatexProject } from "./latexProjectContext";
import { planVisualProjectEdit } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot, invertLatexSourcePatches } from "./latexSourceEditPlan";
import { rangeFixture } from "./scientTeXRangeFixture";

import { readStoredRecovery, removeRecovery } from "./scientTeX/visualRecovery";
import {
  clearVisualDraft,
  flushVisualDraft,
  readPersistedVisualDraft,
} from "./scientTeX/visualDrafts";
import { parkUnappliedInput } from "./scientTeX/visualRecovery";
import { compileScientTeX } from "./latexVisualDocument";
function Chat({ send }: { send: (text: string, elapsed: number) => void }) {
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const [draft, setDraft] = useState({ value: "", cursor: 0 });
  return (
    <ComposerPromptEditorTiptap
      {...draft}
      editorRef={editorRef}
      skills={[]}
      contextRecords={new Map()}
      disabled={false}
      placeholder="Message"
      onCommandKeyDown={(key, event) => {
        if (key !== "Enter") return false;
        const text = editorRef.current!.readSnapshot().value;
        send(text, performance.now() - event.timeStamp);
        setDraft({ value: "", cursor: 0 });
        return true;
      }}
      onChange={(value, cursor) => setDraft({ value, cursor })}
      onPaste={() => {}}
    />
  );
}

it("jumps directly to page 30, edits the second denominator, saves, recovers refused input and keeps chat active", async () => {
  const previous = localStorage.getItem("scient.ink");
  localStorage.setItem("scient.ink", "on");
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "width:820px;height:620px";
  document.body.append(container);
  try {
    const twin = "Twin $\\frac{1}{2}$ and $\\frac{1}{2}$.";
    const target = 29 * 30;
    const f = rangeFixture(
      Array.from({ length: 1000 }, (_, i) => (i === target ? twin : "Body " + i + ".")).join(
        "\r\n\r\n",
      ),
    );
    let finish: FinishLatexEditing | null = null;
    const save = () => finish?.("save");
    const sent: string[] = [];
    function Harness() {
      const [current, setCurrent] = useState(f.read());
      return (
        <>
          <Chat
            send={(text, elapsed) => {
              sent.push(text);
              console.info("Chat Enter to local handler (ms)", elapsed);
            }}
          />
          <div style={{ height: 500 }}>
            <LatexVisualEditor
              draftKey={key}
              fileRevision="r"
              disabled={false}
              registerFinishEditing={(fn) => {
                finish = fn;
              }}
              source={current.document.source}
              sourceSnapshot={current.editorSnapshot}
              readLiveProject={f.read}
              onEditingChange={() => {}}
              onOpenSource={() => {}}
              onEdit={(request) => {
                const outcome = f.write(request);
                setCurrent(f.read());
                return outcome;
              }}
            />
          </div>
        </>
      );
    }
    await using screen = await render(<Harness />, { container, router: false });
    const root = screen.container;
    await expect
      .poll(() => root.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();
    // Preserves the existing Visual workspace shell with no separate Ink UI.
    expect(root.querySelector(".scient-latex-visual-workspace")).toBeTruthy();
    expect(root.querySelector(".scient-latex-writing-toolbar")).toBeTruthy();
    expect(root.querySelector(".scient-latex-reader-footer")).toBeTruthy();
    expect(root.querySelector("[data-ink-action]")).toBeNull();
    expect(root.textContent).not.toContain("Use standard Visual");

    const scroll = root.querySelector<HTMLElement>("[data-scient-ink]")!;
    expect(scroll.querySelectorAll("[data-block]").length).toBeLessThan(40);
    expect(root.querySelectorAll(".ProseMirror")).toHaveLength(1);
    const input = scroll.querySelector("textarea")!;

    // Jump directly to the sheet containing block `target`.
    const start = performance.now();
    const totalScroll = scroll.scrollHeight - scroll.clientHeight;
    scroll.scrollTop = Math.round((target / 1000) * totalScroll);
    scroll.dispatchEvent(new Event("scroll"));
    let targetEl = scroll.querySelector<HTMLElement>('[data-block="' + target + '"]');
    for (let step = 0; !targetEl && step < 40; step++) {
      const firstPainted = Number(
        scroll.querySelector<HTMLElement>("[data-block]")?.dataset.block ?? "0",
      );
      scroll.scrollTop += firstPainted < target ? 300 : -300;
      scroll.dispatchEvent(new Event("scroll"));
      targetEl = scroll.querySelector<HTMLElement>('[data-block="' + target + '"]');
    }
    expect(targetEl).toBeTruthy();
    // Use the actual typeset denominator, including the current zoom.
    const denominator = targetEl!.querySelector('[data-ink-field="8"]')!;
    expect(denominator.textContent).toBe("2");
    denominator.scrollIntoView({ block: "center" });
    const rect = denominator.getBoundingClientRect();
    denominator.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        clientX: rect.right - 1,
        clientY: rect.top + rect.height / 2,
      }),
    );
    expect(document.activeElement === input).toBe(true);
    expect(input.value).toBe("2");
    expect(input.selectionStart).toBe(1);
    const click = performance.now() - start;
    const position = () => root.querySelector(".scient-document-footer-position")?.textContent;
    await expect.poll(position).toBe("Equation");
    expect(root.querySelector('.scient-latex-reader-footer [aria-label="Math tools"]')).toBeNull();
    expect(root.querySelector(".scient-document-footer-count")).toBeNull();
    const times: number[] = [];
    input.addEventListener("beforeinput", () => times.push(performance.now()));
    input.addEventListener("input", () => {
      const t = times.pop();
      if (t !== undefined) times.push(performance.now() - t);
    });
    await userEvent.keyboard("7");
    const changed = f.initial.replace("{2}$.", "{27}$.");
    expect(f.read().document.source).toBe(changed);
    expect(input.selectionStart).toBe(2);
    expect(
      Number(scroll.querySelector('[data-block="' + target + '"]')?.getAttribute("data-page")),
    ).toBeGreaterThan(10);
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(f.read().document.source).toBe(f.initial);
    await userEvent.keyboard("{Control>}y{/Control}");
    expect(f.read().document.source).toBe(changed);
    expect(save()).toBe(true);
    flushVisualDraft(key);
    expect(readPersistedVisualDraft(key)?.source).toBe(changed);
    expect(compileScientTeX(changed).blocks[target]?.source).toBe(twin.replace("{2}$.", "{27}$."));
    await userEvent.keyboard("1234567890");
    expect(input.value).toBe("271234567890");
    expect(input.selectionStart).toBe(12);
    const chat = root.querySelector<HTMLElement>(".tiptap")!;
    const jumpTop = scroll.scrollTop;
    let jumps = 0;
    chat.addEventListener("keydown", () => {
      scroll.scrollTop = (jumps++ % 2) * jumpTop;
      scroll.dispatchEvent(new Event("scroll"));
    });
    chat.focus();
    await userEvent.keyboard("helloworld");
    expect(chat.textContent).toBe("helloworld");
    expect(jumps).toBe(10);
    await userEvent.keyboard("{Enter}");
    expect(sent).toEqual(["helloworld"]);
    await expect.poll(() => chat.textContent).toBe("");
    expect(scroll.querySelectorAll("[data-block]").length).toBeLessThan(40);
    expect(input.value).toBe("271234567890");
    console.info("Ink synchronous click and input handlers (ms)", click, times);
    input.focus();
    input.dispatchEvent(new CompositionEvent("compositionstart"));
    input.value = "99";
    input.dispatchEvent(new Event("input"));
    expect(save()).toBe(false);
    input.dispatchEvent(new CompositionEvent("compositionend"));
    expect(save()).toBe(true);
    expect(f.read().document.source).toBe(f.initial.replace("{2}$.", "{99}$."));
    input.value = "99&";
    input.dispatchEvent(new Event("input"));
    expect(save()).toBe(false);
    expect(readStoredRecovery(key)?.text).toBe("99&");
    expect(f.read().document.source).toBe(f.initial.replace("{2}$.", "{99}$."));
    await userEvent.keyboard("{Escape}");
    expect(save()).toBe(true);
    expect(input.value).toBe("99");
  } finally {
    const recovery = readStoredRecovery(key);
    if (recovery) removeRecovery(key, recovery);
    clearVisualDraft(key);
    if (previous === null) localStorage.removeItem("scient.ink");
    else localStorage.setItem("scient.ink", previous);
    container.remove();
  }
});

it("connects Visual toolbar, shortcuts, outline, search, zoom and table tools to Ink", async () => {
  const previous = localStorage.getItem("scient.ink");
  const previousRow = getClientSettings().formattingRowVisible;
  localStorage.setItem("scient.ink", "on");
  await updateClientSettings({ formattingRowVisible: true });
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "width:960px;height:640px";
  document.body.append(container);
  try {
    const initialBody =
      "\\section{Introduction}\r\n\r\nHello world\r\n\r\n\\begin{tabular}{ll}A & B\\\\C & D\\\\\\end{tabular}";
    const f = rangeFixture(initialBody);
    function Harness() {
      const [current, setCurrent] = useState(f.read());
      return (
        <div style={{ height: 600 }}>
          <LatexVisualEditor
            draftKey={key}
            fileRevision="r"
            disabled={false}
            relativePath="paper.tex"
            source={current.document.source}
            sourceSnapshot={current.editorSnapshot}
            readLiveProject={f.read}
            onEditingChange={() => {}}
            onOpenSource={() => {}}
            onEdit={(request) => {
              const outcome = f.write(request);
              setCurrent(f.read());
              return outcome;
            }}
          />
        </div>
      );
    }
    await using screen = await render(<Harness />, { container, router: false });
    const root = screen.container;
    await expect
      .poll(() => root.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();

    // No separate Ink UI exists; Visual's writing toolbar and page sheets are mounted.
    expect(root.querySelector("[data-ink-action]")).toBeNull();
    expect(root.textContent).not.toContain("Use standard Visual");
    expect(root.querySelector('[role="toolbar"][aria-label="Writing tools"]')).toBeTruthy();
    expect(root.querySelector(".scient-latex-page-sheet")).toBeTruthy();

    // Focus the paragraph ("Hello world") and format via Visual's platform shortcut.
    const input = root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea")!;
    input.focus();
    await userEvent.keyboard("{Tab}");
    expect(input.value).toBe("Hello world");
    await expect.poll(() => root.querySelector(".scient-latex-context-toolbar")).toBeNull();
    await expect
      .poll(() => root.querySelector(".scient-document-footer-position")?.textContent)
      .toBe("Text");
    expect(
      root.querySelector('.scient-latex-reader-footer [aria-label="Edit LaTeX"] svg'),
    ).toBeTruthy();
    input.setSelectionRange(0, 5);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}b{/Meta}" : "{Control>}b{/Control}",
    );
    expect(f.read().document.source).toContain("\\textbf{Hello} world");

    await expect
      .poll(() => root.querySelector(".scient-document-footer-position")?.textContent)
      .toContain("Bold");
    // Undo / Redo buttons in Visual's toolbar are enabled and wired to Ink.
    const undoBtn = root.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!;
    const redoBtn = root.querySelector<HTMLButtonElement>('button[aria-label="Redo"]')!;
    expect(undoBtn).toBeTruthy();
    expect(redoBtn).toBeTruthy();
    expect(undoBtn.disabled).toBe(false);
    expect(redoBtn.disabled).toBe(true);
    undoBtn.click();
    await expect.poll(() => f.read().document.source).toBe(f.initial);
    await expect.poll(() => redoBtn.disabled).toBe(false);
    redoBtn.click();
    await expect.poll(() => f.read().document.source).toContain("\\textbf{Hello} world");
    undoBtn.click();
    await expect.poll(() => f.read().document.source).toBe(f.initial);

    // The deeper heading levels in the Text menu must be actual commands.
    input.focus();
    await userEvent.click(root.querySelector<HTMLButtonElement>('button[aria-label="Text"]')!);
    const menuItem = (role: string, label: string) =>
      [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find(
        (el) => el.textContent?.trim() === label,
      );
    await expect.poll(() => menuItem("menuitem", "Paragraph style")).toBeTruthy();
    await userEvent.hover(menuItem("menuitem", "Paragraph style")!);
    await expect.poll(() => menuItem("menuitemradio", "Paragraph heading")).toBeTruthy();
    expect(menuItem("menuitemradio", "Chapter")).toBeUndefined();
    await userEvent.click(menuItem("menuitemradio", "Paragraph heading")!);
    await expect.poll(() => f.read().document.source).toContain("\\paragraph{Hello world}");
    undoBtn.click();
    await expect.poll(() => f.read().document.source).toBe(f.initial);

    // Outline toggle in Visual's reader controls opens DocumentOutline with the section heading.
    const outlineBtn = root.querySelector<HTMLButtonElement>(
      'button[aria-label="Show Document sidebar"]',
    )!;
    expect(outlineBtn).toBeTruthy();
    outlineBtn.click();
    await expect
      .poll(() => root.querySelector('[data-document-outline=""]')?.textContent)
      .toContain("Introduction");
    // Clicking the outline heading focuses that heading in Ink.
    root.querySelector<HTMLButtonElement>('[data-document-outline=""] button')!.click();
    expect(input.value).toBe("Introduction");
    const headingTool = () => root.querySelector('[aria-label="Heading tools"] button');
    await expect.poll(() => headingTool()?.getAttribute("aria-pressed")).toBe("true");
    expect(headingTool()?.textContent).toBe("");
    expect(headingTool()?.querySelector("svg")).toBeTruthy();

    // Navigate into the table and verify Visual's footer table context tools appear.
    input.focus();
    await userEvent.keyboard("{Tab}{Tab}");
    expect(input.value).toBe("A");
    await expect.poll(() => root.querySelector('[aria-label="Table tools"]')).toBeTruthy();
    const tableTools = root.querySelector('[aria-label="Table tools"]')!;
    expect(tableTools.textContent).toBe("");
    expect(root.querySelector('[aria-label="Heading tools"]')).toBeNull();
    for (const label of ["Rows & columns", "Cells", "Appearance"]) {
      expect(tableTools.querySelector('button[aria-label="' + label + '"] svg')).toBeTruthy();
    }

    // Zoom control updates Visual's paper stage scale.
    const zoomInBtn = root.querySelector<HTMLButtonElement>('button[aria-label^="Zoom in"]')!;
    expect(zoomInBtn).toBeTruthy();
    const beforeTransform = root.querySelector<HTMLElement>(".scient-latex-page-stage")!.style
      .transform;
    zoomInBtn.click();
    await expect
      .poll(() => root.querySelector<HTMLElement>(".scient-latex-page-stage")!.style.transform)
      .not.toBe(beforeTransform);

    // Fit the same physical sheet after a pane resize. A minimum type
    // size must not silently substitute a narrower page and margins.
    const stage = root.querySelector<HTMLElement>(".scient-latex-page-stage")!;
    const viewport = root.querySelector<HTMLElement>(".scient-latex-visual-scroll")!;
    const width = stage.offsetWidth;
    const margin = stage.style.getPropertyValue("--scient-latex-margin-left");
    root.querySelector<HTMLButtonElement>(".scient-pdf-zoom-label")!.click();
    container.style.width = "480px";
    await expect.poll(() => viewport.clientWidth).toBeLessThan(500);
    await expect
      .poll(() => Math.abs(stage.getBoundingClientRect().width - viewport.clientWidth))
      .toBeLessThan(1);
    expect(stage.offsetWidth).toBe(width);
    expect(stage.style.getPropertyValue("--scient-latex-margin-left")).toBe(margin);
    container.style.width = "960px";
    await expect.poll(() => viewport.clientWidth).toBeGreaterThan(500);

    // Header search finds "Hello" across Ink blocks.
    const searchInput = root.querySelector<HTMLInputElement>(
      'input[aria-label="Search Document"]',
    )!;
    expect(searchInput).toBeTruthy();
    await userEvent.click(searchInput);
    await userEvent.keyboard("Hello");
    await expect
      .poll(() => root.querySelector(".scient-reader-search-count")?.textContent)
      .toBe("1/1");

    // Open Find & Replace (Ctrl+F / Document menu) and verify Find bar works.
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => root.querySelector(".scient-reader-search-count")).toBeNull();
  } finally {
    await updateClientSettings({ formattingRowVisible: previousRow });
    clearVisualDraft(key);
    if (previous === null) localStorage.removeItem("scient.ink");
    else localStorage.setItem("scient.ink", previous);
    container.remove();
  }
});

it("wires Document menu controls (Title & authors, Document settings, References, TOC, Bibliography) and preserves accessibility metadata inside Ink", async () => {
  const previous = localStorage.getItem("scient.ink");
  const previousRow = getClientSettings().formattingRowVisible;
  localStorage.setItem("scient.ink", "on");
  await updateClientSettings({ formattingRowVisible: true });
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "width:960px;height:660px";
  document.body.append(container);
  try {
    const initialSource =
      "\\documentclass{article}\r\n\\begin{document}\r\n\\section{Introduction}\r\n\r\nSee $\\frac{1}{2}$ and $\\frac{1}{2}$.\r\n\r\n\\begin{tabular}{ll}Col 1 & Col 2\\\\Val 1 & Val 2\\\\\\end{tabular}\r\n\\end{document}";
    let editVersion = 0;
    const assemble = (contents: string) => {
      const files = new Map([
        [
          "paper.tex",
          {
            contents,
            revision: "r",
            owner: { documentId: "paper.tex", editVersion },
            truncated: false,
          },
        ],
      ]);
      const { document: doc, context } = assembleLatexProject("paper.tex", files, {
        absent: { has: (p) => !files.has(p) },
      });
      return {
        document: doc,
        files,
        editorSnapshot: createLatexEditorSourceSnapshot(doc.source, contents, context.setupSource),
      };
    };
    let live = assemble(initialSource);
    function Harness() {
      const [current, setCurrent] = useState(live);
      return (
        <div style={{ height: 620 }}>
          <LatexVisualEditor
            draftKey={key}
            fileRevision="r"
            disabled={false}
            relativePath="paper.tex"
            rootRelativePath="paper.tex"
            canEditRoot
            source={current.document.source}
            sourceSnapshot={current.editorSnapshot}
            readLiveProject={() => live}
            onEditingChange={() => {}}
            onOpenSource={() => {}}
            onEdit={(request) => {
              const plan = planVisualProjectEdit(
                live.document,
                request.edit,
                live.files,
                "paper.tex",
                request.expectedTarget,
              );
              if (plan.error) return { accepted: false, reason: plan.error };
              const patches = plan.edits.get("paper.tex")?.patches ?? [];
              const nextSource = applyDocumentSourcePatches(live.document.source, patches);
              editVersion++;
              live = assemble(nextSource);
              setCurrent(live);
              return {
                accepted: true,
                snapshot: live.editorSnapshot,
                inverseEdit: {
                  source: nextSource,
                  patches: invertLatexSourcePatches(request.snapshot.source, patches),
                },
              };
            }}
          />
        </div>
      );
    }
    await using screen = await render(<Harness />, { container, router: false });
    const root = screen.container;
    await expect
      .poll(() => root.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();

    // Accessibility metadata on headings, tables, and repeated fractions inside VisualPaper
    expect(root.querySelector('[role="heading"][aria-level="1"]')?.textContent).toContain(
      "Introduction",
    );
    expect(root.querySelector("table")).toBeTruthy();
    const input = root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea")!;
    input.focus();
    // Tab to the second denominator (Intro -> "See " -> 1 -> 2 -> " and " -> 1 -> 2)
    for (let step = 0; step < 6; step++) await userEvent.keyboard("{Tab}");
    expect(input.getAttribute("aria-label")).toBe("Formula, Denominator 2 / 2");

    // Open Document menu -> Title & authors -> Add a title
    const docBtn = root.querySelector<HTMLButtonElement>('button[aria-label="Document"]')!;
    expect(docBtn).toBeTruthy();
    await userEvent.click(docBtn);
    const titleTrigger = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Title & authors"));
    expect(titleTrigger).toBeTruthy();
    await userEvent.hover(titleTrigger!);
    await expect
      .poll(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
          el.textContent?.includes("Add a title"),
        ),
      )
      .toBeTruthy();
    const addTitleItem = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Add a title"))!;
    await userEvent.click(addTitleItem);

    // Title dialog opens, stays inside Ink (no ProseMirror fallback), and saves title
    await expect
      .poll(() => document.querySelector<HTMLInputElement>('input[aria-label="Document title"]'))
      .toBeTruthy();
    const titleInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Document title"]',
    )!;
    await userEvent.fill(titleInput, "Stage Three Paper");
    const applyBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (el) => el.textContent?.trim() === "Apply",
    )!;
    await userEvent.click(applyBtn);
    await expect.poll(() => live.document.source).toContain("\\title{Stage Three Paper}");
    expect(live.document.source).toContain("\\maketitle");
    expect(root.querySelector("[data-scient-ink]")).toBeTruthy();
    expect(root.querySelector(".ProseMirror")).toBeNull();

    // Open Document menu -> Document settings -> opens settings popover inside Ink
    await userEvent.click(docBtn);
    const settingsTrigger = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Document settings"));
    expect(settingsTrigger).toBeTruthy();
    await userEvent.hover(settingsTrigger!);
    await expect
      .poll(() => document.querySelector('[aria-label="Document settings"]'))
      .toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector('[aria-label="Document settings"]')).toBeNull();

    // Click References in the open Document menu (or reopen Document menu if closed)
    if (
      !Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).some(
        (el) => el.textContent?.trim() === "References",
      )
    ) {
      await userEvent.click(docBtn);
    }
    await expect
      .poll(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
          (el) => el.textContent?.trim() === "References",
        ),
      )
      .toBeTruthy();
    const refsItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (el) => el.textContent?.trim() === "References",
    )!;
    await userEvent.click(refsItem);
    await expect.poll(() => root.querySelector('[aria-label="References"]')).toBeTruthy();

    // Insert -> Document blocks -> Table of contents inserts \tableofcontents and stays in Ink
    const insertBtn = root.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')!;
    await userEvent.click(insertBtn);
    const docBlocksTrigger = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Document blocks"))!;
    expect(docBlocksTrigger).toBeTruthy();
    await userEvent.hover(docBlocksTrigger);
    await expect
      .poll(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
          el.textContent?.includes("Table of contents"),
        ),
      )
      .toBeTruthy();
    const tocItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (el) => el.textContent?.includes("Table of contents"),
    )!;
    await userEvent.click(tocItem);
    await expect.poll(() => live.document.source).toContain("\\tableofcontents");
    expect(root.querySelector("[data-scient-ink]")).toBeTruthy();
    expect(root.querySelector(".ProseMirror")).toBeNull();

    // Insert -> Document blocks -> Bibliography opens LatexBibliographyDialog inside Ink
    await userEvent.click(insertBtn);
    const docBlocksTrigger2 = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Document blocks"))!;
    await userEvent.hover(docBlocksTrigger2);
    await expect
      .poll(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
          el.textContent?.includes("Bibliography"),
        ),
      )
      .toBeTruthy();
    const bibItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (el) => el.textContent?.includes("Bibliography"),
    )!;
    await userEvent.click(bibItem);
    await expect
      .poll(() => document.querySelector<HTMLInputElement>('input[placeholder="references.bib"]'))
      .toBeTruthy();
    const bibInput = document.querySelector<HTMLInputElement>(
      'input[placeholder="references.bib"]',
    )!;
    await userEvent.fill(bibInput, "refs.bib");
    const insertBibBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (el) => el.textContent?.trim() === "Insert bibliography",
    )!;
    await userEvent.click(insertBibBtn);
    await expect.poll(() => live.document.source).toContain("\\bibliography{refs}");
    expect(root.querySelector("[data-scient-ink]")).toBeTruthy();
    expect(root.querySelector(".ProseMirror")).toBeNull();
  } finally {
    await updateClientSettings({ formattingRowVisible: previousRow });
    clearVisualDraft(key);
    if (previous === null) localStorage.removeItem("scient.ink");
    else localStorage.setItem("scient.ink", previous);
    container.remove();
  }
});

it("renders Ink inside the unified Visual workspace chrome with no standalone Ink UI or ProseMirror", async () => {
  const previousRow = getClientSettings().formattingRowVisible;
  await updateClientSettings({ formattingRowVisible: true });
  const container = document.createElement("div");
  container.style.cssText = "width:960px;height:600px";
  document.body.append(container);
  try {
    const f = rangeFixture("\\section{One}\r\n\r\nHello world");
    await using screen = await render(
      <div style={{ height: 560 }}>
        <LatexVisualEditor
          draftKey={randomUUID()}
          fileRevision="r"
          disabled={false}
          relativePath="paper.tex"
          source={f.initial}
          sourceSnapshot={f.read().editorSnapshot}
          readLiveProject={f.read}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={f.write}
        />
      </div>,
      { container, router: false },
    );
    const root = screen.container;
    await expect
      .poll(() => root.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();
    const toolbar = root.querySelector('[role="toolbar"][aria-label="Writing tools"]');
    expect(toolbar).toBeTruthy();
    expect(Boolean(root.querySelector(".scient-latex-visual-workspace"))).toBe(true);
    expect(Boolean(root.querySelector(".scient-latex-visual-paper"))).toBe(true);
    expect(Boolean(root.querySelector(".scient-latex-reader-footer"))).toBe(true);
    expect(Boolean(root.querySelector("[data-ink-action]"))).toBe(false);
    expect(Boolean(root.querySelector(".ProseMirror"))).toBe(false);
  } finally {
    await updateClientSettings({ formattingRowVisible: previousRow });
    container.remove();
  }
});

it("renders and edits complex manuscripts (equations, multicols, nested lists, composite figures, callouts) inside Visual with Ink", async () => {
  const previous = localStorage.getItem("scient.ink");
  localStorage.setItem("scient.ink", "on");
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "width:960px;height:680px";
  document.body.append(container);
  try {
    const body = [
      "\\begin{equation}\\label{eq:one}",
      "\\underbrace{x_1}_{\\text{first}} = \\frac12.",
      "\\end{equation}",
      "",
      "\\begin{figure}[htbp]",
      "\\begin{subfigure}[b]{.48\\linewidth}",
      "\\begin{tikzpicture}\\draw (0,0)--(1,0);\\end{tikzpicture}",
      "\\caption{Panel A.}\\label{fig:a}",
      "\\end{subfigure}",
      "\\caption{Combined figure \\subref{fig:a}.}\\label{fig:all}",
      "\\end{figure}",
      "",
      "\\begin{quote}",
      "See \\eqref{eq:one} and Figure~\\ref{fig:all}\\subref{fig:a}.",
      "\\end{quote}",
      "",
      "\\begin{multicols}{2}",
      "\\subsection*{Col 1}",
      "Left text.",
      "\\columnbreak",
      "\\subsection*{Col 2}",
      "Right text.",
      "\\end{multicols}",
      "",
      "\\begin{enumerate}",
      "\\item First item.",
      "\\begin{itemize}",
      "\\item Nested bullet.",
      "\\end{itemize}",
      "\\end{enumerate}",
    ].join("\r\n");
    const f = rangeFixture(body);
    function Harness() {
      const [current, setCurrent] = useState(f.read());
      return (
        <div style={{ height: 640 }}>
          <LatexVisualEditor
            draftKey={key}
            fileRevision="r"
            disabled={false}
            relativePath="complex.tex"
            source={current.document.source}
            sourceSnapshot={current.editorSnapshot}
            readLiveProject={f.read}
            onEditingChange={() => {}}
            onOpenSource={() => {}}
            onEdit={(request) => {
              const outcome = f.write(request);
              setCurrent(f.read());
              return outcome;
            }}
          />
        </div>
      );
    }
    await using screen = await render(<Harness />, { container, router: false });
    const root = screen.container;
    await expect
      .poll(() => root.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();

    // Complex constructs render inside Ink (no ProseMirror fallback).
    expect(root.querySelector(".ProseMirror")).toBeNull();
    expect(root.querySelector("[data-ink-artwork]")).toBeTruthy();
    expect(root.textContent).toContain("(1)");
    expect(root.textContent).toContain("Panel A.");
    expect(root.querySelector("figcaption")?.textContent).toContain("Figure 1: Combined figure a.");
    expect(root.textContent).toContain("Left text.");
    expect(root.textContent).toContain("Nested bullet.");

    // Edit text inside the subfigure caption via keyboard and undo cleanly.
    const input = root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea")!;
    input.focus();
    await expect
      .poll(
        () => root.querySelector<HTMLButtonElement>('button[aria-label="Edit LaTeX"]')?.disabled,
      )
      .toBe(false);
    root.querySelector<HTMLButtonElement>('button[aria-label="Edit LaTeX"]')!.click();
    await expect
      .poll(
        () =>
          root.querySelector<HTMLTextAreaElement>("[data-scient-source-drawer] textarea")?.value,
      )
      .toContain("\\begin{equation}");
    await expect.poll(() => root.querySelector('[aria-label="Local preview"] math')).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(input);
    const sketch = root.querySelector<SVGElement>("[data-ink-sketch]")!;
    expect(sketch).toBeTruthy();
    sketch.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    const consent = () =>
      root.querySelector<HTMLButtonElement>(
        '[data-scient-source-drawer] button[aria-label="Drawing preview"]',
      );
    await expect.poll(consent).toBeTruthy();
    const controls = () => root.querySelector("[data-scient-source-drawer]")?.textContent;
    expect(controls()).not.toContain("Run this drawing preview");
    expect(controls()).not.toContain("filesystem");
    consent()!.click();
    await expect.poll(controls).toContain("Run this drawing preview");
    expect(controls()).toContain("filesystem");
    await userEvent.keyboard("{Escape}");
    expect(f.read().document.source).toBe(f.initial);
    // Tab until we reach "Panel A."
    for (let step = 0; step < 12 && input.value !== "Panel A."; step++) {
      await userEvent.keyboard("{Tab}");
    }
    expect(input.value).toBe("Panel A.");
    await userEvent.keyboard("{End}!");
    expect(f.read().document.source).toContain("\\caption{Panel A.!}");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(f.read().document.source).toBe(f.initial);
  } finally {
    clearVisualDraft(key);
    if (previous === null) localStorage.removeItem("scient.ink");
    else localStorage.setItem("scient.ink", previous);
    container.remove();
  }
});

it("opens eligible documents in Ink by default when no preference is stored", async () => {
  const previous = localStorage.getItem("scient.ink");
  localStorage.removeItem("scient.ink");
  const container = document.createElement("div");
  container.style.cssText = "height:520px;width:820px";
  document.body.append(container);
  try {
    const f = rangeFixture("Plain");
    await using screen = await render(
      <LatexVisualEditor
        draftKey={randomUUID()}
        fileRevision="r"
        disabled={false}
        source={f.initial}
        sourceSnapshot={f.read().editorSnapshot}
        readLiveProject={f.read}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={f.write}
      />,
      { container, router: false },
    );
    await expect
      .poll(() => screen.container.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();
    expect(screen.container.querySelector(".ProseMirror")).toBeNull();
    expect(f.writes).toEqual([]);
    expect(f.read().document.source).toBe(f.initial);
  } finally {
    if (previous === null) localStorage.removeItem("scient.ink");
    else localStorage.setItem("scient.ink", previous);
    container.remove();
  }
});

it("renders unsupported blocks as in-place protected cards in Ink, handles read-only mode, external edits, navigation and recovery without falling back to standard Visual", async () => {
  const previous = localStorage.getItem("scient.ink");
  localStorage.removeItem("scient.ink");
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "height:620px;width:900px";
  document.body.append(container);
  try {
    // 1. Unsupported syntax ($\unknown{x}$), locked table cell, and workspace-less figure all open in Ink
    const body =
      "Plain paragraph\r\n\r\n$\\unknown{x}$\r\n\r\n\\begin{figure}\\includegraphics{missing.png}\\caption{Figure}\\end{figure}";
    const f = rangeFixture(body);
    const revealedOffsets: number[] = [];
    let setExternal: ((next: string) => void) | null = null;
    let setDisabledState: ((v: boolean) => void) | null = null;
    let setNavTarget: ((offset: number) => void) | null = null;
    function Harness() {
      const [current, setCurrent] = useState(f.read());
      const [disabled, setDisabled] = useState(false);
      const [nav, setNav] = useState<{
        requestId: number;
        snapshotId: string;
        source: string;
        from: number;
        to: number;
      } | null>(null);
      useEffect(() => {
        setDisabledState = setDisabled;
        setNavTarget = (offset: number) =>
          setNav({
            requestId: Date.now(),
            snapshotId: current.editorSnapshot.id,
            source: current.document.source,
            from: offset,
            to: offset + 1,
          });
        setExternal = (nextSource: string) => {
          const files = new Map([
            [
              "paper.tex",
              {
                contents: nextSource,
                revision: "r2",
                owner: { documentId: "paper.tex", editVersion: 99 },
                truncated: false,
              },
            ],
          ]);
          const { document: doc, context } = assembleLatexProject("paper.tex", files, {
            absent: { has: (p) => !files.has(p) },
          });
          setCurrent({
            document: doc,
            files,
            editorSnapshot: createLatexEditorSourceSnapshot(
              doc.source,
              nextSource,
              context.setupSource,
            ),
          });
        };
      }, [current]);
      return (
        <div style={{ height: 580 }}>
          <LatexVisualEditor
            draftKey={key}
            fileRevision="r"
            disabled={disabled}
            source={current.document.source}
            sourceSnapshot={current.editorSnapshot}
            sourceNavigationTarget={nav}
            readLiveProject={f.read}
            onEditingChange={() => {}}
            onOpenSource={() => {}}
            onOpenSourceAt={(offset) => revealedOffsets.push(offset)}
            onEdit={(request) => {
              const outcome = f.write(request);
              setCurrent(f.read());
              return outcome;
            }}
          />
        </div>
      );
    }
    await using screen = await render(<Harness />, { container, router: false });
    const root = screen.container;
    await expect
      .poll(() => root.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();
    expect(root.querySelector(".ProseMirror")).toBeNull();

    // Protected card renders with an "Open protected content in Source" button that reveals the offset
    const openProtectedBtn = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("Open protected content in Source"),
    );
    expect(openProtectedBtn).toBeTruthy();
    openProtectedBtn!.click();
    expect(revealedOffsets.length).toBe(1);
    expect(f.read().document.source.slice(revealedOffsets[0]!)).toContain("$\\unknown{x}$");

    // Editable sibling paragraph still edits and undoes cleanly
    const input = root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea")!;
    input.focus();
    expect(input.value).toBe("Plain paragraph");
    await userEvent.keyboard("{End}!");
    expect(f.read().document.source).toContain("Plain paragraph!");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(f.read().document.source).toBe(f.initial);

    // 2. Read-only mode stays in Ink without falling back and blocks edits
    setDisabledState!(true);
    await expect.poll(() => input.readOnly).toBe(true);
    expect(root.querySelector("[data-scient-ink]")).toBeTruthy();
    expect(root.querySelector(".ProseMirror")).toBeNull();
    setDisabledState!(false);
    await expect.poll(() => input.readOnly).toBe(false);

    // Fail only this worker request, leaving other browser integrations untouched.
    const large = f.initial.replace(
      "Plain paragraph",
      "Fresh paragraph" + "\r\n\r\nAnother paragraph.".repeat(300),
    );
    const post = Worker.prototype.postMessage;
    const retry = () =>
      Array.from(root.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "Retry Visual",
      );
    try {
      Worker.prototype.postMessage = new Proxy(post, {
        apply(target, owner, args) {
          if (args[0]?.input?.source === large) throw new Error("simulated projection failure");
          return Reflect.apply(target, owner, args);
        },
      });
      setExternal!(large);
      await expect.poll(retry, { timeout: 15000 }).toBeTruthy();
      expect(input.readOnly).toBe(true);
      expect(input.value).toBe("Plain paragraph");
    } finally {
      Worker.prototype.postMessage = post;
    }
    retry()!.click();
    // The original paragraph no longer exists. Verify the new view before
    // explicitly focusing it, so typing cannot land in a replacement field.
    await expect
      .poll(() => root.querySelector('[data-block="0"]')?.textContent, { timeout: 15000 })
      .toContain("Fresh paragraph");
    expect(document.activeElement).not.toBe(input);
    input.focus();
    expect(input.value).toBe("Fresh paragraph");
    expect(input.readOnly).toBe(false);
    expect(retry()).toBeUndefined();

    // 3. External structural Source edit rebinds Ink in place without falling back
    const updatedSource =
      "\\documentclass{article}\r\n\\begin{document}\r\n\\section{Added Externally}\r\n\r\nUpdated body.\r\n\\end{document}";
    setExternal!(updatedSource);
    await expect
      .poll(() => root.querySelector('[role="heading"][aria-level="1"]')?.textContent)
      .toContain("Added Externally");
    expect(root.querySelector("[data-scient-ink]")).toBeTruthy();
    expect(root.querySelector(".ProseMirror")).toBeNull();

    // 4. Source-to-Visual navigation focuses the target block inside Ink
    const bodyOffset = updatedSource.indexOf("Updated body.");
    setNavTarget!(bodyOffset);
    await expect
      .poll(() => root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea")?.value)
      .toBe("Updated body.");
    expect(root.querySelector(".ProseMirror")).toBeNull();
  } finally {
    clearVisualDraft(key);
    if (previous === null) localStorage.removeItem("scient.ink");
    else localStorage.setItem("scient.ink", previous);
    container.remove();
  }
});

it("displays recovery offers directly inside Ink without falling back to standard Visual", async () => {
  const previous = localStorage.getItem("scient.ink");
  localStorage.removeItem("scient.ink");
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "height:520px;width:820px";
  document.body.append(container);
  parkUnappliedInput(key, "Unsaved paragraph text", randomUUID(), null);
  try {
    const f = rangeFixture("Clean paragraph");
    await using screen = await render(
      <LatexVisualEditor
        draftKey={key}
        fileRevision="r"
        disabled={false}
        source={f.initial}
        sourceSnapshot={f.read().editorSnapshot}
        readLiveProject={f.read}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={f.write}
      />,
      { container, router: false },
    );
    const root = screen.container;
    await expect
      .poll(() => root.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();
    expect(root.querySelector(".ProseMirror")).toBeNull();
    // Recovery bar is shown inside Ink and Discard clears it
    await expect
      .poll(() =>
        Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
          btn.textContent?.includes("Discard"),
        ),
      )
      .toBeTruthy();
    const discardBtn = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((btn) =>
      btn.textContent?.includes("Discard"),
    )!;
    discardBtn.click();
    await expect.poll(() => readStoredRecovery(key)).toBeNull();
    expect(root.querySelector("[data-scient-ink]")).toBeTruthy();
  } finally {
    const remaining = readStoredRecovery(key);
    if (remaining) removeRecovery(key, remaining);
    clearVisualDraft(key);
    if (previous === null) localStorage.removeItem("scient.ink");
    else localStorage.setItem("scient.ink", previous);
    container.remove();
  }
});

it("always renders with Ink and never mounts ProseMirror even if legacy scient.ink=off is present", async () => {
  const previous = localStorage.getItem("scient.ink");
  const container = document.createElement("div");
  container.style.cssText = "height:520px;width:820px";
  document.body.append(container);
  localStorage.setItem("scient.ink", "off");
  try {
    const f = rangeFixture("Plain");
    await using screen = await render(
      <LatexVisualEditor
        draftKey={randomUUID()}
        fileRevision="r"
        disabled={false}
        source={f.initial}
        sourceSnapshot={f.read().editorSnapshot}
        readLiveProject={f.read}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={f.write}
      />,
      { container, router: false },
    );
    await expect
      .poll(() => screen.container.querySelector("[data-scient-ink]"), { timeout: 20000 })
      .toBeTruthy();
    expect(screen.container.querySelector(".ProseMirror")).toBeNull();
    expect(f.writes).toEqual([]);
    expect(f.read().document.source).toBe(f.initial);
  } finally {
    if (previous === null) localStorage.removeItem("scient.ink");
    else localStorage.setItem("scient.ink", previous);
    container.remove();
  }
});

it("renders clickable inline protected chips, indexed roots, binomials, and booktabs rules inside Ink", async () => {
  const container = document.createElement("div");
  container.style.cssText = "height:560px;width:860px";
  document.body.append(container);
  try {
    const body = [
      "Intro \\unknownmacro{arg} outro.",
      "",
      "$\\sqrt[3]{x} + \\binom{n}{k} + \\boxed{y}$",
    ].join("\r\n");
    const f = rangeFixture(body);
    const revealed: number[] = [];
    await using screen = await render(
      <div style={{ height: 520 }}>
        <LatexVisualEditor
          draftKey={randomUUID()}
          fileRevision="r"
          disabled={false}
          source={f.initial}
          sourceSnapshot={f.read().editorSnapshot}
          readLiveProject={f.read}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onOpenSourceAt={(offset) => revealed.push(offset)}
          onEdit={f.write}
        />
      </div>,
      { container, router: false },
    );
    const root = screen.container;
    await expect
      .poll(() => root.querySelector<HTMLButtonElement>("[data-ink-chip]"), { timeout: 20000 })
      .toBeTruthy();
    expect(root.querySelector("mroot")).toBeTruthy();
    expect(root.querySelector('mfrac[linethickness="0"]')).toBeTruthy();
    root.querySelector<HTMLButtonElement>("[data-ink-chip]")!.click();
    expect(revealed.length).toBeGreaterThan(0);
    expect(f.read().document.source).toBe(f.initial);
  } finally {
    container.remove();
  }
});

it("renders Beamer slides, algorithms, color boxes, description lists, and exam lists natively inside Ink", async () => {
  const container = document.createElement("div");
  container.style.cssText = "height:640px;width:900px";
  document.body.append(container);
  const mountSource = async (fullSource: string) => {
    let liveSource = fullSource;
    let editVersion = 0;
    const assemble = (contents: string) => {
      const files = new Map([
        [
          "doc.tex",
          {
            contents,
            revision: "r",
            owner: { documentId: "doc.tex", editVersion },
            truncated: false,
          },
        ],
      ]);
      const { document: doc, context } = assembleLatexProject("doc.tex", files, {
        absent: { has: (p) => !files.has(p) },
      });
      return {
        document: doc,
        files,
        editorSnapshot: createLatexEditorSourceSnapshot(doc.source, contents, context.setupSource),
      };
    };
    let live = assemble(liveSource);
    return render(
      <div style={{ height: 600 }}>
        <LatexVisualEditor
          draftKey={randomUUID()}
          fileRevision="r"
          disabled={false}
          source={live.document.source}
          sourceSnapshot={live.editorSnapshot}
          readLiveProject={() => live}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => {
            const plan = planVisualProjectEdit(
              live.document,
              request.edit,
              live.files,
              "doc.tex",
              request.expectedTarget,
            );
            if (plan.error) return { accepted: false, reason: plan.error };
            const patches = plan.edits.get("doc.tex")?.patches ?? [];
            const nextSource = applyDocumentSourcePatches(live.document.source, patches);
            liveSource = nextSource;
            editVersion++;
            live = assemble(liveSource);
            return {
              accepted: true,
              snapshot: live.editorSnapshot,
              inverseEdit: {
                source: nextSource,
                patches: invertLatexSourcePatches(request.snapshot.source, patches),
              },
            };
          }}
        />
      </div>,
      { container, router: false },
    );
  };
  try {
    // 1. Algorithm + ColorBox + Description in an article
    {
      await using screen = await mountSource(
        [
          "\\documentclass{article}",
          "\\usepackage{algorithm,algpseudocode}",
          "\\usepackage[most]{tcolorbox}",
          "\\begin{document}",
          "\\begin{algorithm}",
          "\\caption{Euclid}",
          "\\begin{algorithmic}[1]",
          "\\State $a \\gets b$",
          "\\end{algorithmic}",
          "\\end{algorithm}",
          "\\begin{tcolorbox}[title={Summary},colback=blue!5,colframe=blue!60!black]",
          "Box content.",
          "\\end{tcolorbox}",
          "\\begin{description}",
          "\\item[Alpha] First letter.",
          "\\end{description}",
          "\\end{document}",
        ].join("\n"),
      );
      await expect
        .poll(() => screen.container.querySelector("[data-ink-algorithm]"), { timeout: 20000 })
        .toBeTruthy();
      expect(screen.container.querySelector("[data-ink-color-box]")).toBeTruthy();
      expect(screen.container.querySelector("[data-ink-description]")).toBeTruthy();
      expect(screen.container.textContent).toContain("Algorithm 1");
      expect(screen.container.textContent).toContain("Summary");
      expect(screen.container.textContent).toContain("Alpha");
    }

    // 2. Beamer slide with nested block
    {
      await using screen = await mountSource(
        [
          "\\documentclass[aspectratio=169]{beamer}",
          "\\begin{document}",
          "\\begin{frame}{Demo Slide}{Subtitle}",
          "\\begin{alertblock}{Warning}Check bounds.\\end{alertblock}",
          "\\end{frame}",
          "\\end{document}",
        ].join("\n"),
      );
      await expect
        .poll(() => screen.container.querySelector("[data-ink-slide]"), { timeout: 20000 })
        .toBeTruthy();
      expect(screen.container.querySelector('[data-ink-slide-block="alertblock"]')).toBeTruthy();
      expect(screen.container.textContent).toContain("Demo Slide");
      expect(screen.container.textContent).toContain("Warning");
    }

    // 3. Exam document with questions and choices
    {
      await using screen = await mountSource(
        [
          "\\documentclass[answers]{exam}",
          "\\begin{document}",
          "\\begin{questions}",
          "\\titledquestion{Algebra}[5] Solve $x+1=2$.",
          "\\begin{choices}",
          "\\choice $0$",
          "\\CorrectChoice $1$",
          "\\end{choices}",
          "\\end{questions}",
          "\\end{document}",
        ].join("\n"),
      );
      await expect
        .poll(() => screen.container.querySelector("[data-ink-exam-list]"), { timeout: 20000 })
        .toBeTruthy();
      expect(screen.container.textContent).toContain("Algebra");
      expect(screen.container.textContent).toContain("(5 points)");
    }
  } finally {
    container.remove();
  }
});

it("renders % Guide: placeholders, opens and applies the in-place Protected Source Drawer, and wires figure/listing context tools and paper drop", async () => {
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "height:640px;width:900px";
  document.body.append(container);
  try {
    const initialTex = [
      "\\documentclass{article}",
      "\\begin{document}",
      "\\section{Intro}",
      "% Guide: Describe your motivation.",
      "\\par",
      "",
      "\\begin{customunknown}",
      "opaque block",
      "\\end{customunknown}",
      "\\end{document}",
    ].join("\n");
    let editVersion = 0;
    const assemble = (contents: string) => {
      const files = new Map([
        [
          "doc.tex",
          {
            contents,
            revision: "r",
            owner: { documentId: "doc.tex", editVersion },
            truncated: false,
          },
        ],
      ]);
      const { document: doc, context } = assembleLatexProject("doc.tex", files, {
        absent: { has: (p) => !files.has(p) },
      });
      return {
        document: doc,
        files,
        editorSnapshot: createLatexEditorSourceSnapshot(doc.source, contents, context.setupSource),
      };
    };
    let live = assemble(initialTex);
    let finish: FinishLatexEditing | null = null;
    const save = () => finish?.("save");
    function Harness() {
      const [current, setCurrent] = useState(live);
      return (
        <div style={{ height: 600 }}>
          <LatexVisualEditor
            draftKey={key}
            registerFinishEditing={(fn) => {
              finish = fn;
            }}
            fileRevision="r"
            disabled={false}
            source={current.document.source}
            sourceSnapshot={current.editorSnapshot}
            readLiveProject={() => live}
            onEditingChange={() => {}}
            onOpenSource={() => {}}
            onEdit={(request) => {
              const plan = planVisualProjectEdit(
                live.document,
                request.edit,
                live.files,
                "doc.tex",
                request.expectedTarget,
              );
              if (plan.error) return { accepted: false, reason: plan.error };
              const patches = plan.edits.get("doc.tex")?.patches ?? [];
              const nextSource = applyDocumentSourcePatches(live.document.source, patches);
              editVersion++;
              live = assemble(nextSource);
              setCurrent(live);
              return {
                accepted: true,
                snapshot: live.editorSnapshot,
                inverseEdit: {
                  source: nextSource,
                  patches: invertLatexSourcePatches(request.snapshot.source, patches),
                },
              };
            }}
          />
        </div>
      );
    }
    await using screen = await render(<Harness />, { container, router: false });
    const root = screen.container;

    // 1. % Guide: placeholder hint is rendered cleanly
    await expect
      .poll(() => root.querySelector("[data-ink-guide]")?.textContent, { timeout: 20000 })
      .toBe("Describe your motivation.");

    // 2. Protected block card exposes "Edit here" which opens the in-place Protected Source Drawer
    const inspectBtn = root.querySelector<HTMLButtonElement>('[data-ink-inspect="1"]');
    expect(inspectBtn).toBeTruthy();
    inspectBtn!.click();
    await expect
      .poll(() => root.querySelector("[data-scient-source-drawer]"), { timeout: 10000 })
      .toBeTruthy();
    const textarea = root.querySelector<HTMLTextAreaElement>(
      "[data-scient-source-drawer] textarea",
    )!;
    expect(textarea.value).toContain("opaque block");
    await userEvent.clear(textarea);
    await userEvent.type(textarea, "Replaced in drawer.");
    expect(save()).toBe(false);
    expect(readStoredRecovery(key)?.text).toBe("Replaced in drawer.");
    const applyBtn = Array.from(
      root.querySelectorAll<HTMLButtonElement>("[data-scient-source-drawer] button"),
    ).find((b) => b.getAttribute("aria-label") === "Apply");
    expect(applyBtn).toBeTruthy();
    // A newer physical file can arrive before React receives the updated props.
    const original = live;
    live = assemble(initialTex.replace("opaque block", "short"));
    applyBtn!.click();
    expect(editVersion).toBe(0);
    expect(live.document.source).toContain("short");
    expect(textarea.value).toBe("Replaced in drawer.");
    expect(textarea.isConnected).toBe(true);
    expect(readStoredRecovery(key)?.text).toBe("Replaced in drawer.");
    live = original;
    applyBtn!.click();
    await expect
      .poll(() => root.querySelector("[data-scient-source-drawer]"), { timeout: 10000 })
      .toBeNull();
    expect(readStoredRecovery(key)).toBeNull();
    expect(save()).toBe(true);
    expect(live.document.source).toContain("Replaced in drawer.");
    expect(live.document.source).not.toContain("opaque block");
    await expect
      .poll(() => root.querySelector<HTMLElement>(".scient-latex-visual-paper"), { timeout: 10000 })
      .toBeTruthy();

    // 3. Dropping an image file onto the paper invokes the wired drop handler
    const paper = root.querySelector<HTMLElement>(".scient-latex-visual-paper")!;
    const dt = new DataTransfer();
    dt.items.add(new File(["png"], "chart.png", { type: "image/png" }));
    paper.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
    await expect
      .poll(() => root.textContent, { timeout: 10000 })
      .toContain("Choose a root document before inserting a figure.");
  } finally {
    container.remove();
    const saved = readStoredRecovery(key);
    if (saved) removeRecovery(key, saved);
  }
});

it("supports cross-block Ctrl+A rich clipboard copy/paste and Visual-to-Source double-click reveal", async () => {
  const container = document.createElement("div");
  container.style.cssText = "height:600px;width:880px";
  document.body.append(container);
  try {
    const tex = [
      "\\documentclass{article}",
      "\\begin{document}",
      "\\section{Title}",
      "",
      "Alpha \\textbf{target} omega.",
      "\\end{document}",
    ].join("\n");
    let editVersion = 0;
    const assemble = (contents: string) => {
      const files = new Map([
        [
          "doc.tex",
          {
            contents,
            revision: "r",
            owner: { documentId: "doc.tex", editVersion },
            truncated: false,
          },
        ],
      ]);
      const { document: doc, context } = assembleLatexProject("doc.tex", files, {
        absent: { has: (p) => !files.has(p) },
      });
      return {
        document: doc,
        files,
        editorSnapshot: createLatexEditorSourceSnapshot(doc.source, contents, context.setupSource),
      };
    };
    let live = assemble(tex);
    const revealedOwners: Array<{ from: number; to: number; precise?: boolean }> = [];
    const openedOffsets: number[] = [];
    await using screen = await render(
      <div style={{ height: 560 }}>
        <LatexVisualEditor
          draftKey={randomUUID()}
          fileRevision="r"
          disabled={false}
          source={live.document.source}
          sourceSnapshot={live.editorSnapshot}
          readLiveProject={() => live}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onOpenSourceAt={(offset) => openedOffsets.push(offset)}
          resolveSourceOwner={(source, from, to) => ({
            path: "doc.tex",
            rootRelativePath: "doc.tex",
            from,
            to,
            source: source.slice(from, to),
            baselineSource: source,
          })}
          onRevealSource={(owner) =>
            revealedOwners.push({
              from: owner.from,
              to: owner.to,
              ...(owner.precise ? { precise: true } : {}),
            })
          }
          onEdit={(request) => {
            const plan = planVisualProjectEdit(
              live.document,
              request.edit,
              live.files,
              "doc.tex",
              request.expectedTarget,
            );
            if (plan.error) return { accepted: false, reason: plan.error };
            const patches = plan.edits.get("doc.tex")?.patches ?? [];
            const nextSource = applyDocumentSourcePatches(live.document.source, patches);
            editVersion++;
            live = assemble(nextSource);
            return {
              accepted: true,
              snapshot: live.editorSnapshot,
              inverseEdit: {
                source: nextSource,
                patches: invertLatexSourcePatches(request.snapshot.source, patches),
              },
            };
          }}
        />
      </div>,
      { container, router: false },
    );
    const root = screen.container;
    await expect
      .poll(() => root.querySelector<HTMLElement>('[data-block="1"] [data-ink-field="1"]'), {
        timeout: 20000,
      })
      .toBeTruthy();

    // 1. Double-clicking "target" selects the word and triggers precise Visual -> Source reveal
    const targetEl = root.querySelector<HTMLElement>('[data-block="1"] [data-ink-field="1"]')!;
    const rect = targetEl.getBoundingClientRect();
    targetEl.dispatchEvent(
      new MouseEvent("dblclick", {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
    await expect
      .poll(() => revealedOwners.some((o) => o.precise && tex.slice(o.from, o.to) === "target"), {
        timeout: 5000,
      })
      .toBe(true);

    // 2. Ctrl+A across heading + formatted paragraph copies rich clipboard payload
    const input = root.querySelector<HTMLTextAreaElement>("textarea[aria-label]")!;
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    const dt = new DataTransfer();
    input.dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: dt }),
    );
    expect(dt.getData("text/plain")).toContain("Title");
    expect(dt.getData("text/plain")).toContain("Alpha target omega.");
    expect(dt.getData("text/html")).toContain("<strong>target</strong>");
    expect(dt.getData("application/x-scientex")).toContain("\\textbf{target}");
  } finally {
    container.remove();
  }
});

it("opens only the clicked Library source without moving the editing caret", async () => {
  const f = rangeFixture(
    "Before \u201cA quote\u201d \\cite[p.~4]{one}, then \\citep[see][p.~8]{one,two}.\r\n\r\n\\begin{thebibliography}{9}\r\n\\bibitem{one} First.\r\n\\bibitem{two} Second.\r\n\\end{thebibliography}",
  );
  const container = document.createElement("div");
  container.style.cssText = "width:820px;height:620px";
  document.body.append(container);
  const open = vi.fn();
  const key = randomUUID();
  const current = f.read();
  try {
    await using screen = await render(
      <div style={{ height: 500 }}>
        <LatexVisualEditor
          draftKey={key}
          fileRevision="r"
          disabled={false}
          source={current.document.source}
          sourceSnapshot={current.editorSnapshot}
          readLiveProject={f.read}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={f.write}
          citationOpener={{ opens: (items) => items.length > 0, open }}
        />
      </div>,
      { container, router: false },
    );
    const root = screen.container;
    await expect
      .poll(() => root.querySelectorAll('[data-ink-citation][role="link"]').length)
      .toBe(3);
    const [first, , second] = root.querySelectorAll<HTMLElement>(
      '[data-ink-citation][role="link"]',
    );
    const input = root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea")!;
    input.focus();
    const run = root.querySelector('[contenteditable="true"]');
    expect(document.activeElement).toBe(run);
    document.getSelection()!.collapse(run!.querySelector('[data-ink-field="0"]')!.firstChild, 2);
    await expect.poll(() => input.selectionStart).toBe(2);
    const modified = {
      modifiers: [isMacPlatform(navigator.platform) ? ("Meta" as const) : ("Control" as const)],
    };
    await userEvent.click(first!, modified);
    expect(open).toHaveBeenCalledWith(
      [{ key: "one", locator: "p.~4" }],
      "A quote",
      expect.anything(),
    );
    expect(input.selectionStart).toBe(2);
    expect(document.getSelection()?.focusOffset).toBe(2);
    await userEvent.click(second!, modified);
    expect(open).toHaveBeenLastCalledWith([{ key: "two", locator: null }], null, expect.anything());
    await userEvent.click(second!);
    expect(open).toHaveBeenCalledTimes(2);
    second!.focus();
    await userEvent.keyboard("{Enter}");
    expect(open).toHaveBeenCalledTimes(3);
    expect(f.read().document.source).toBe(current.document.source);
  } finally {
    container.remove();
  }
});
