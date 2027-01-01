import { mSource } from "gt-react";
import { page, userEvent } from "vitest/browser";
import "../../../index.css";
import "../scient-markdown-editor.css";

import { act, render } from "../../../../test/render";

import { reconcileMarkdown } from "@scientfactory/scient-markdown";
import { createPortal } from "react-dom";
import { undo } from "prosemirror-history";
import { TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";
import { PortalContainerContext } from "~/components/ui/portal-container";
import { OwnerWindowContext } from "~/lib/ownerWindow";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import { ScientMarkdownControls } from "./ScientMarkdownControls";

/**
 * A document panel of the given size at the window's right edge, its document area scrolling,
 * with the formatting row hidden: where the reviewer opened the keyboard's popups.
 */
async function mountDocumentPane(
  resources: AsyncDisposableStack,
  size: { readonly width: number; readonly height: number },
  source: string,
  { expanded = false } = {},
) {
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 900);
  resources.defer(() => page.viewport(previousViewport.width, previousViewport.height));
  const pane = document.createElement("div");
  pane.className = "scient-markdown-rich-pane";
  Object.assign(pane.style, {
    position: "fixed",
    top: "0",
    right: "0",
    width: `${size.width}px`,
    display: "flex",
    flexDirection: "column",
  });
  const controlsHost = document.createElement("div");
  const area = document.createElement("div");
  area.className = "scient-markdown-document-shell";
  Object.assign(area.style, { flex: "none", height: `${size.height}px` });
  const editorHost = document.createElement("div");
  area.append(editorHost);
  pane.append(controlsHost, area);
  document.body.append(pane);
  resources.defer(() => pane.remove());
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "r0",
    mode: "write",
    ariaLabel: "Document",
  });
  resources.defer(() => controller.destroy());
  const view = controller.mount(editorHost);
  resources.use(
    await render(
      <ScientMarkdownControls
        controller={controller}
        expanded={expanded}
        onExpandedChange={() => undefined}
      />,
      { router: false, container: controlsHost },
    ),
  );
  /** Puts the caret at `at` and scrolls its line to the middle of the area. */
  const caretAt = (at: number) =>
    act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
      view.focus();
      const { top, bottom } = view.coordsAtPos(at);
      const box = area.getBoundingClientRect();
      area.scrollTop += (top + bottom) / 2 - (box.top + box.bottom) / 2;
    });
  return { pane, area, controller, view, caretAt };
}

/** Applies an edit from outside, as an agent's, through the editor's incremental update. */
async function applyAgentEdit(
  controller: ScientMarkdownEditorView,
  edit: (source: string) => string,
  { whole = false } = {},
) {
  const local = controller.session.session.draftSource;
  const source = edit(local);
  // `whole`: one patch over the whole document, as a writer that sends the full text does.
  const merged = whole
    ? { source, patches: [{ start: 0, end: local.length, replacement: source }] }
    : reconcileMarkdown(local, local, source);
  expect(merged).not.toBeNull();
  const update = {
    ...merged!,
    previousSource: local,
    editVersion: controller.session.session.editVersion + 1,
  };
  const prepared = controller.session.prepareSourceUpdate(update);
  const outcome = prepared.kind === "pending" ? await prepared.ready : prepared;
  expect(outcome.kind).toBe("ready");
  if (outcome.kind !== "ready") return;
  await act(() =>
    expect(controller.applyPreparedSourceUpdate(outcome, { patches: update.patches })).toBe(true),
  );
}

const popupOf = (selector: string) =>
  document.body.querySelector(selector)?.closest<HTMLElement>("[data-slot='popover-popup']");

const manyParagraphs = (text: string) =>
  Array.from({ length: 16 }, (_, index) => `${text} ${index + 1}.`).join("\n\n");

describe("keyboard popups with the formatting row hidden", () => {
  // With text selected, Cmd+K opened from the selection toolbar: over the selected lines and
  // past the panel's left edge. Cmd+K and the toolbar's Link both open above or below the
  // whole selection, inside the document area.
  it("opens the link editor beside selected lines, inside a narrow panel", async () => {
    await using resources = new AsyncDisposableStack();
    const { area, controller, view } = await mountDocumentPane(
      resources,
      { width: 280, height: 580 },
      `Intro\n\n${"A long paragraph of plain notes that wraps in a narrow panel. ".repeat(4)}\n`,
    );
    const paragraph = view.state.doc.child(1);
    const start = view.state.doc.child(0).nodeSize + 1;
    const from = start + 10;
    const to = start + Math.floor(paragraph.content.size / 3);
    await act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
      view.focus();
    });
    expect(view.coordsAtPos(to).top).toBeGreaterThan(view.coordsAtPos(from).bottom - 1);
    const besideSelection = () =>
      vi.waitFor(() => {
        const box = popupOf("input[aria-label='Link destination']")!.getBoundingClientRect();
        const bounds = area.getBoundingClientRect();
        const selected = controller.caretRect()!;
        expect(box.width).toBeGreaterThan(0);
        expect(box.left).toBeGreaterThanOrEqual(bounds.left - 0.5);
        expect(box.right).toBeLessThanOrEqual(bounds.right + 0.5);
        expect(box.top).toBeGreaterThanOrEqual(bounds.top - 0.5);
        expect(box.bottom).toBeLessThanOrEqual(bounds.bottom + 0.5);
        expect(box.top >= selected.bottom - 0.5 || box.bottom <= selected.top + 0.5).toBe(true);
      });
    const cancel = async () => {
      await act(() =>
        Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
          .find((button) => button.textContent === "Cancel")
          ?.click(),
      );
      await vi.waitFor(() => expect(popupOf("input[aria-label='Link destination']")).toBeFalsy());
    };

    await act(() => controller.requestLinkEdit());
    await besideSelection();
    await cancel();

    const link = await vi.waitFor(() => {
      const button = document.body.querySelector<HTMLButtonElement>(
        ".scient-markdown-selection-toolbar button[aria-label='Add or edit link']",
      );
      expect(button?.checkVisibility({ visibilityProperty: true })).toBe(true);
      return button!;
    });
    await act(() => link.click());
    await besideSelection();
    await cancel();
  });

  const caretTools = (controller: ScientMarkdownEditorView) => [
    {
      field: "input[aria-label='Link destination']",
      open: () => controller.requestLinkEdit(),
    },
    {
      field: "input[aria-label='Find a math symbol or command']",
      open: () => controller.mathInput.execute("math.palette"),
    },
  ];
  /** The field has focus, and its popup is drawn whole inside the document area and window. */
  const shownWithFocus = (field: string, area: HTMLElement) =>
    vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(field)!;
      expect(document.activeElement).toBe(input);
      const box = popupOf(field)!.getBoundingClientRect();
      const bounds = area.getBoundingClientRect();
      expect(box.height).toBeGreaterThan(0);
      expect(box.top).toBeGreaterThanOrEqual(Math.max(bounds.top, 0) - 0.5);
      expect(box.bottom).toBeLessThanOrEqual(Math.min(bounds.bottom, window.innerHeight) + 0.5);
      expect(box.left).toBeGreaterThanOrEqual(bounds.left - 0.5);
      expect(box.right).toBeLessThanOrEqual(bounds.right + 0.5);
      const positioner = popupOf(field)!.closest<HTMLElement>("[data-slot='popover-positioner']")!;
      expect(positioner.hasAttribute("data-anchor-hidden")).toBe(false);
      expect(getComputedStyle(positioner).opacity).toBe("1");
      return input;
    });
  const closeToText = async (field: string, view: { dom: HTMLElement }) => {
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(popupOf(field)).toBeFalsy();
      expect(view.dom.contains(document.activeElement)).toBe(true);
    });
  };

  // An agent's edit above the caret closed both tools and sent the next keys into the document.
  // The tools follow their text through the edit and keep the draft and the focus.
  it("keeps the draft and focus when an edit lands above the caret", async () => {
    await using resources = new AsyncDisposableStack();
    const { area, controller, view, caretAt } = await mountDocumentPane(
      resources,
      { width: 400, height: 580 },
      manyParagraphs("A paragraph of plain notes"),
    );
    const starts: number[] = [];
    view.state.doc.forEach((_node, offset) => starts.push(offset + 1));
    for (const { field, open } of caretTools(controller)) {
      await caretAt(starts[7]!);
      await act(open);
      await shownWithFocus(field, area);
      await userEvent.keyboard("abc");
      const target = controller.caretRect()!;

      const extra = `Added above for ${field}.`;
      await applyAgentEdit(controller, (local) => `${extra}\n\n${local}`);
      expect(controller.session.session.draftSource.startsWith(extra)).toBe(true);
      // The text it works on moved down by the inserted paragraph, and the tool with it.
      expect(controller.caretRect()!.top).toBeGreaterThan(target.top);
      const input = await shownWithFocus(field, area);
      await userEvent.keyboard("xyz");
      expect(input.value).toBe("abcxyz");
      expect(controller.session.session.draftSource).not.toContain("xyz");
      await closeToText(field, view);
    }
  });

  const targetDocument = "First line.\n\nKeep TARGET here.";
  const targetAt = (view: import("prosemirror-view").EditorView) => {
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text!.includes("TARGET")) at = pos + node.text!.indexOf("TARGET");
    });
    return at;
  };
  const select = (view: import("prosemirror-view").EditorView, from: number, to = from) =>
    act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
      view.focus();
    });

  const drafts: Record<string, string> = {
    "input[aria-label='Link destination']": "https://a.io",
    "input[aria-label='Find a math symbol or command']": "alpha",
  };
  /** Position of the `occurrence`th `needle` in the document's text. */
  const textAt = (view: import("prosemirror-view").EditorView, needle: string, occurrence = 0) => {
    const found: number[] = [];
    view.state.doc.descendants((node, pos) => {
      for (let at = node.isText ? node.text!.indexOf(needle) : -1; at >= 0;) {
        found.push(pos + at);
        at = node.text!.indexOf(needle, at + 1);
      }
    });
    return found[occurrence]!;
  };
  /**
   * Opens each tool on the text `choose` picks, types a draft, then makes `change`, which loses
   * that text. The tool stays open with its draft and the focus, its actions disabled; Enter
   * writes nothing; Escape closes it back to the text. The document reads `expected`.
   */
  const inertOnChange = async (options: {
    readonly source: string;
    readonly choose: (view: import("prosemirror-view").EditorView) => Promise<unknown>;
    readonly change: (
      controller: ScientMarkdownEditorView,
      view: import("prosemirror-view").EditorView,
    ) => Promise<unknown>;
    readonly expected: string;
  }) => {
    for (const tool of [0, 1]) {
      await using resources = new AsyncDisposableStack();
      const { area, controller, view } = await mountDocumentPane(
        resources,
        { width: 400, height: 580 },
        options.source,
      );
      await options.choose(view);
      const { field, open } = caretTools(controller)[tool]!;
      await act(open);
      await shownWithFocus(field, area);
      await userEvent.keyboard(drafts[field]!);
      await options.change(controller, view);
      const source = () => controller.session.session.draftSource.trimEnd();
      expect(source(), field).toBe(options.expected);
      const input = await shownWithFocus(field, area);
      expect(input.value).toBe(drafts[field]);
      const actions = [
        ...popupOf(field)!.querySelectorAll<HTMLButtonElement>(
          "button[type='submit'], .scient-math-symbols button",
        ),
      ];
      expect(actions.length, field).toBeGreaterThan(0);
      for (const action of actions) expect(action.disabled, field).toBe(true);
      await userEvent.keyboard("{Enter}");
      expect(popupOf(field), field).toBeTruthy();
      await userEvent.keyboard("xyz");
      expect(input.value).toBe(`${drafts[field]}xyz`);
      expect(document.activeElement).toBe(input);
      expect(source(), field).toBe(options.expected);
      await closeToText(field, view);
      expect(source(), field).toBe(options.expected);
    }
  };

  // Once an edit removes the text a tool works on, the tool closed under the typing, which went
  // into the document. It stays open, unable to act, until Escape or a click away.
  it("keeps the tools open but inert once an edit deletes their text", async () => {
    const source = manyParagraphs("A paragraph of plain notes");
    await inertOnChange({
      source,
      choose: (view) => select(view, textAt(view, "A paragraph of plain notes 8.") + 5),
      change: (controller) =>
        applyAgentEdit(controller, (local) =>
          local.replace("A paragraph of plain notes 8.\n\n", ""),
        ),
      expected: source.replace("A paragraph of plain notes 8.\n\n", ""),
    });
  });

  // An undo while Cmd+K's field had focus moved the selection back to the first line, and
  // Enter linked `First` instead of the selected TARGET.
  it("links the text Cmd+K opened on after an undo moves the selection", async () => {
    await using resources = new AsyncDisposableStack();
    const { area, controller, view } = await mountDocumentPane(
      resources,
      { width: 400, height: 580 },
      targetDocument,
    );
    await act(() => view.dispatch(view.state.tr.insertText("New", 1, 6)));
    const at = targetAt(view);
    await select(view, at, at + "TARGET".length);
    await act(() => controller.requestLinkEdit());
    const field = "input[aria-label='Link destination']";
    await shownWithFocus(field, area);
    await userEvent.keyboard("https://a.io");
    await act(() => undo(view.state, view.dispatch));
    expect(controller.session.session.draftSource).toContain("First line.");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(popupOf(field)).toBeFalsy());
    expect(controller.session.session.draftSource).toContain("Keep [TARGET](https://a.io) here.");
    expect(controller.session.session.draftSource).toContain("First line.");
  });

  // An outside edit to another word of the line rewrites the line's block, which loses the
  // tools' text: they keep the draft and focus but write nothing, and no keys reach the document.
  it("keeps the draft and focus but writes nothing when an edit rewrites another word", async () => {
    await inertOnChange({
      source: targetDocument,
      choose: (view) => select(view, targetAt(view), targetAt(view) + "TARGET".length),
      change: (controller) =>
        applyAgentEdit(controller, (local) => local.replace("here", "here today")),
      expected: "First line.\n\nKeep TARGET here today.",
    });
  });

  // Enter in the maths palette after an edit above refused to insert: "The document or
  // selection changed". The palette inserts at its text where the edit moved it.
  it("inserts from the maths palette after an edit lands above its text", async () => {
    for (const selected of [true, false]) {
      await using resources = new AsyncDisposableStack();
      const { area, controller, view } = await mountDocumentPane(
        resources,
        { width: 400, height: 580 },
        targetDocument,
      );
      const at = targetAt(view);
      await select(view, at, selected ? at + "TARGET".length : at);
      await act(() => controller.mathInput.execute("math.palette"));
      const field = "input[aria-label='Find a math symbol or command']";
      await shownWithFocus(field, area);
      await userEvent.keyboard("alpha");
      await applyAgentEdit(controller, (local) => `Added above.\n\n${local}`);
      await shownWithFocus(field, area);
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => expect(popupOf(field)).toBeFalsy());
      const source = controller.session.session.draftSource;
      expect(source).toMatch(
        selected ? /Keep .*\\alpha.* here\./u : /Keep .*\\alpha.*TARGET here\./u,
      );
      expect(source.startsWith("Added above.")).toBe(true);
    }
  });

  // An outside edit that replaced the chosen `dose` let both tools act on the other `dose`, and
  // deleting `cat and ` let them write into `category`.
  it("never moves the tools to another word when an outside edit replaces theirs", async () => {
    const chooseFirstDose = (view: import("prosemirror-view").EditorView) =>
      select(view, textAt(view, "dose"), textAt(view, "dose") + 4);
    await inertOnChange({
      source: "Old dose and new dose.",
      choose: chooseFirstDose,
      change: (controller) =>
        applyAgentEdit(controller, (local) => local.replace("dose", "amount")),
      expected: "Old amount and new dose.",
    });
    // One patch over the whole document, with the twin in an untouched paragraph.
    await inertOnChange({
      source: "Old dose.\n\nCurrent dose.\n\nEnd.",
      choose: chooseFirstDose,
      change: (controller) =>
        applyAgentEdit(controller, () => "Old amount.\n\nCurrent dose.\n\nNew end.", {
          whole: true,
        }),
      expected: "Old amount.\n\nCurrent dose.\n\nNew end.",
    });
    const chooseCat = (view: import("prosemirror-view").EditorView) =>
      select(view, textAt(view, "cat"), textAt(view, "cat") + 3);
    await inertOnChange({
      source: "Check cat and category.",
      choose: chooseCat,
      change: (controller) => applyAgentEdit(controller, (local) => local.replace("cat ", "dog ")),
      expected: "Check dog and category.",
    });
    await inertOnChange({
      source: "Check cat and category.",
      choose: chooseCat,
      change: (controller) => applyAgentEdit(controller, (local) => local.replace("cat and ", "")),
      expected: "Check category.",
    });
  });

  // A caret's text on each side ended up in different places, and the tools wrote after `5`.
  it("writes nothing when an outside edit inserts at the tools' caret", async () => {
    await inertOnChange({
      source: "Rates are 12%.",
      choose: (view) => select(view, textAt(view, "%")),
      change: (controller) =>
        applyAgentEdit(controller, () => "Rates are 12 units. Other sample 5%."),
      expected: "Rates are 12 units. Other sample 5%.",
    });
  });

  // An undo that restored a deleted word at the caret, or inside the selection, let maths
  // replace and Cmd+K link the restored text.
  it("writes nothing when an undo restores text at the caret or inside the selection", async () => {
    const deleteOne = async (view: import("prosemirror-view").EditorView) => {
      const at = textAt(view, "one ");
      await act(() => view.dispatch(view.state.tr.delete(at, at + 4)));
      return at;
    };
    await inertOnChange({
      source: "Take one tablet.",
      choose: async (view) => select(view, await deleteOne(view)),
      change: (_controller, view) => act(() => undo(view.state, view.dispatch)),
      expected: "Take one tablet.",
    });
    await inertOnChange({
      source: "Take one tablet.",
      choose: async (view) => {
        await deleteOne(view);
        await select(view, textAt(view, "Take"), textAt(view, "."));
      },
      change: (_controller, view) => act(() => undo(view.state, view.dispatch)),
      expected: "Take one tablet.",
    });
  });

  // Widening the panel until Math joined the row, then narrowing it, revived a maths palette
  // whose text was lost, and Enter replaced the restored text. A palette opened under the
  // Math button never showed the loss. Opened from either place, it is inert wherever Math moves.
  it("keeps a lost maths palette inert wherever Math is drawn", async () => {
    const field = "input[aria-label='Find a math symbol or command']";
    const cases = [
      {
        source: "Take one tablet.",
        choose: async (view: import("prosemirror-view").EditorView) => {
          const at = textAt(view, "one ");
          await act(() => view.dispatch(view.state.tr.delete(at, at + 4)));
          await select(view, at);
        },
        change: (
          _controller: ScientMarkdownEditorView,
          view: import("prosemirror-view").EditorView,
        ) => act(() => undo(view.state, view.dispatch)),
        expected: "Take one tablet.",
      },
      {
        source: targetDocument,
        choose: (view: import("prosemirror-view").EditorView) =>
          select(view, targetAt(view), targetAt(view) + "TARGET".length),
        change: (controller: ScientMarkdownEditorView) =>
          applyAgentEdit(controller, (local) => local.replace("TARGET", "OTHER")),
        expected: targetDocument.replace("TARGET", "OTHER"),
      },
    ];
    for (const [{ source, choose, change, expected }, start] of cases.flatMap((item) => [
      [item, 200] as const,
      [item, 800] as const,
    ])) {
      await using resources = new AsyncDisposableStack();
      const { pane, controller, view } = await mountDocumentPane(
        resources,
        { width: start, height: 580 },
        source,
        { expanded: true },
      );
      const math = () => pane.querySelector("[data-dock-group='math']");
      await vi.waitFor(() => expect(math() !== null).toBe(start === 800));
      await choose(view);
      await act(() => controller.mathInput.execute("math.palette"));
      await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector(field)));
      await userEvent.keyboard("alpha");
      await change(controller, view);
      const draft = () => controller.session.session.draftSource.trimEnd();
      expect(draft()).toBe(expected);
      for (const width of start === 800 ? [800, 200, 800] : [200, 800, 200]) {
        const inRow = width === 800;
        pane.style.width = `${width}px`;
        await vi.waitFor(() => expect(math() !== null).toBe(inRow));
        const input = await vi.waitFor(() => {
          const shown = document.querySelector<HTMLInputElement>(field)!;
          expect(document.activeElement).toBe(shown);
          return shown;
        });
        expect(input.value).toBe("alpha");
        const symbols = popupOf(field)!.querySelectorAll<HTMLButtonElement>(
          ".scient-math-symbols button",
        );
        expect(symbols.length).toBeGreaterThan(0);
        for (const symbol of symbols) expect(symbol.disabled).toBe(true);
        await userEvent.keyboard("{Enter}");
        expect(draft()).toBe(expected);
      }
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => expect(popupOf(field)).toBeFalsy());
      expect(draft()).toBe(expected);
    }
  });

  // After an undo rewrote the chosen word, Remove stripped the other link. Remove is disabled.
  it("disables Remove once an undo rewrites its word, leaving the other link", async () => {
    await using resources = new AsyncDisposableStack();
    const source = "Old [the amount here today](https://old.io) and new [dose](https://new.io).";
    const { area, controller, view } = await mountDocumentPane(
      resources,
      { width: 400, height: 580 },
      source,
    );
    const from = textAt(view, "amount here");
    await act(() => view.dispatch(view.state.tr.insertText("dose here", from, from + 11)));
    await select(view, textAt(view, "dose"), textAt(view, "dose") + 4);
    await act(() => controller.requestLinkEdit());
    const field = "input[aria-label='Link destination']";
    const input = await shownWithFocus(field, area);
    expect(input.value).toBe("https://old.io");
    await act(() => undo(view.state, view.dispatch));
    await shownWithFocus(field, area);
    // Remove is gone with the selection's link, or disabled; neither can strip a link.
    const remove = [...popupOf(field)!.querySelectorAll("button")].find(
      (button) => button.textContent === "Remove",
    );
    expect(remove?.disabled ?? true).toBe(true);
    await act(() => remove?.click());
    await userEvent.keyboard("{Enter}");
    expect(controller.session.session.draftSource.trimEnd()).toBe(source);
    await closeToText(field, view);
    expect(controller.session.session.draftSource.trimEnd()).toBe(source);
  });

  /**
   * Opens Cmd+K on the link `choose` picks, checks it shows `href`, types another destination
   * and makes `change` to that link. Cmd+K stays open but cannot act: Apply and Remove are
   * disabled or gone, Enter writes nothing, Escape closes it. The document reads `expected`.
   */
  const linkInertOnChange = async (options: {
    readonly source: string;
    readonly href: string;
    readonly choose: (view: import("prosemirror-view").EditorView) => Promise<unknown>;
    readonly change: (
      controller: ScientMarkdownEditorView,
      view: import("prosemirror-view").EditorView,
    ) => Promise<unknown>;
    readonly expected: string;
  }) => {
    await using resources = new AsyncDisposableStack();
    const { area, controller, view } = await mountDocumentPane(
      resources,
      { width: 400, height: 580 },
      options.source,
    );
    await options.choose(view);
    await act(() => controller.requestLinkEdit());
    const field = "input[aria-label='Link destination']";
    const input = await shownWithFocus(field, area);
    expect(input.value).toBe(options.href);
    await userEvent.fill(input, "https://mine.io");
    await options.change(controller, view);
    const source = () => controller.session.session.draftSource.trimEnd();
    expect(source()).toBe(options.expected);
    await shownWithFocus(field, area);
    expect(input.value).toBe("https://mine.io");
    const buttons = [...popupOf(field)!.querySelectorAll("button")];
    const apply = buttons.find((button) => button.textContent === "Apply")!;
    const remove = buttons.find((button) => button.textContent === "Remove");
    expect(apply.disabled).toBe(true);
    expect(remove?.disabled ?? true).toBe(true);
    await act(() => remove?.click());
    await userEvent.keyboard("{Enter}");
    expect(source()).toBe(options.expected);
    await closeToText(field, view);
    expect(source()).toBe(options.expected);
  };

  // A link replaced at the caret's side got Cmd+K's destination: `See [new](https://mine.io)`.
  it("never applies Cmd+K to a link that replaced the one it opened on", async () => {
    for (const side of [0, 3]) {
      await linkInertOnChange({
        source: "See [old](https://old.io) today.",
        href: "https://old.io",
        choose: (view) => select(view, textAt(view, "old") + side),
        change: (controller) =>
          applyAgentEdit(controller, () => "See [new](https://new.io) today."),
        expected: "See [new](https://new.io) today.",
      });
    }
  });

  // With the caret inside a link that an outside edit then extended, Apply relinked and Remove
  // unlinked all of `old and new`.
  it("never applies Cmd+K to a link that grew around its caret", async () => {
    await linkInertOnChange({
      source: "See [old](https://old.io) today.",
      href: "https://old.io",
      choose: (view) => select(view, textAt(view, "old") + 1),
      change: (controller) =>
        applyAgentEdit(controller, () => "See [old and new](https://old.io) today."),
      expected: "See [old and new](https://old.io) today.",
    });
    // The same growth by an undo, beside the caret rather than over it.
    await linkInertOnChange({
      source: "See [old and new](https://old.io) today.",
      href: "https://old.io",
      choose: async (view) => {
        const at = textAt(view, " and new");
        await act(() => view.dispatch(view.state.tr.delete(at, at + 8)));
        await select(view, textAt(view, "old") + 1);
      },
      change: (_controller, view) => act(() => undo(view.state, view.dispatch)),
      expected: "See [old and new](https://old.io) today.",
    });
  });

  // An undo that restored a link's old destination moves no text: Apply overwrote and Remove
  // stripped the restored link.
  it("never applies Cmd+K after an undo changes only its link's destination", async () => {
    await linkInertOnChange({
      source: "See [old](https://old.io) today.",
      href: "https://new.io",
      choose: async (view) => {
        const at = textAt(view, "old");
        await act(() =>
          view.dispatch(
            view.state.tr.addMark(
              at,
              at + 3,
              view.state.schema.marks.link!.create({ href: "https://new.io" }),
            ),
          ),
        );
        await select(view, at, at + 3);
      },
      change: (_controller, view) => act(() => undo(view.state, view.dispatch)),
      expected: "See [old](https://old.io) today.",
    });
  });

  // After an outside edit, an undo whose change that edit had removed only moved the caret off
  // the link, and Remove disappeared. Remove belongs to the link Cmd+K opened on, and removes it.
  it("keeps Remove for Cmd+K's link when an undo only moves the caret", async () => {
    await using resources = new AsyncDisposableStack();
    const { controller, view } = await mountDocumentPane(
      resources,
      { width: 800, height: 580 },
      "See [old](https://old.io) today.",
      { expanded: true },
    );
    await act(() => view.dispatch(view.state.tr.insertText("X", textAt(view, "today"))));
    await applyAgentEdit(controller, (local) => local.replace("https://old.io", "https://new.io"));
    const source = () => controller.session.session.draftSource.trimEnd();
    expect(source()).toBe("See [old](https://new.io) Xtoday.");
    await select(view, textAt(view, "old") + 1);
    await act(() => controller.requestLinkEdit());
    const field = "input[aria-label='Link destination']";
    await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector(field)));
    const remove = () =>
      [...popupOf(field)!.querySelectorAll("button")].find(
        (button) => button.textContent === "Remove",
      );
    expect(remove()).toBeTruthy();
    await act(() => undo(view.state, view.dispatch));
    expect(source()).toBe("See [old](https://new.io) Xtoday.");
    expect(view.state.selection.from).not.toBe(textAt(view, "old") + 1);
    expect(remove()?.disabled).toBe(false);
    await act(() => remove()!.click());
    expect(source()).toBe("See old Xtoday.");
  });

  // A selection taller than the panel put Cmd+K's field below the window, still taking keys.
  it("keeps Cmd+K's field in the panel for a selection taller than it", async () => {
    await using resources = new AsyncDisposableStack();
    const { area, controller, view } = await mountDocumentPane(
      resources,
      { width: 280, height: 580 },
      `Intro\n\n${"A long run of plain notes that keeps going for many lines. ".repeat(48)}\n`,
    );
    const start = view.state.doc.child(0).nodeSize + 1;
    const end = start + view.state.doc.child(1).content.size;
    await act(() => {
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, start + 10, end - 10)),
      );
      view.focus();
      const selected = controller.caretRect()!;
      const box = area.getBoundingClientRect();
      area.scrollTop += (selected.top + selected.bottom) / 2 - (box.top + box.bottom) / 2;
    });
    const selected = controller.caretRect()!;
    expect(selected.top).toBeLessThan(0);
    expect(selected.bottom).toBeGreaterThan(window.innerHeight);
    await act(() => controller.requestLinkEdit());
    await shownWithFocus("input[aria-label='Link destination']", area);
  });

  // Shrinking the panel, or opening after a long scroll, left the field focused but transparent.
  it("keeps the field visible when the panel shrinks or after a scroll", async () => {
    await using resources = new AsyncDisposableStack();
    const { area, controller, view, caretAt } = await mountDocumentPane(
      resources,
      { width: 400, height: 580 },
      manyParagraphs("A paragraph of plain notes"),
    );
    const starts: number[] = [];
    view.state.doc.forEach((_node, offset) => starts.push(offset + 1));
    for (const { field, open } of caretTools(controller)) {
      area.style.height = "580px";
      await caretAt(starts[7]!);
      await act(open);
      await shownWithFocus(field, area);
      await act(() => {
        area.style.height = "210px";
      });
      await shownWithFocus(field, area);
      const scrolled = area.scrollTop;
      await closeToText(field, view);
      expect(area.scrollTop).toBe(scrolled);

      area.style.height = "580px";
      await caretAt(starts[7]!);
      await act(() => {
        area.scrollTop += 450;
      });
      await act(open);
      await shownWithFocus(field, area);
      await closeToText(field, view);
    }
  });

  // With the palette at the caret, a spare Ω button stood above the text and vanished when the
  // palette opened, moving the document up 26 px. Opening and closing it moves nothing.
  it("opens and closes the maths palette at the caret without moving the document", async () => {
    await using resources = new AsyncDisposableStack();
    const { area, controller, view, caretAt } = await mountDocumentPane(
      resources,
      { width: 280, height: 580 },
      manyParagraphs("A paragraph of plain notes"),
    );
    await caretAt(view.state.doc.child(0).nodeSize + 1);
    const top = view.dom.getBoundingClientRect().top;
    await act(() => controller.mathInput.execute("math.palette"));
    await vi.waitFor(() => expect(popupOf(".scient-math-palette")).toBeTruthy());
    expect(view.dom.getBoundingClientRect().top).toBe(top);
    await act(() => controller.mathInput.close());
    await vi.waitFor(() => expect(popupOf(".scient-math-palette")).toBeFalsy());
    expect(view.dom.getBoundingClientRect().top).toBe(top);
    expect(area.querySelector("button[aria-label='Insert math or symbol']")).toBeNull();
    expect(document.querySelector("button[aria-label='Insert math or symbol']")).toBeNull();
  });

  // Shrinking a narrow panel left the focused search below the palette's visible part: the
  // controls above it filled the height. The palette scrolls the focused field into view.
  // Shrinking the pane under an open palette left its focused search field below the
  // palette's edge (field at y=236, popup ending at 235). The palette scrolls to it.
  it("keeps the focused maths search in view as the panel shrinks", async () => {
    await using resources = new AsyncDisposableStack();
    const { area, controller, view, caretAt } = await mountDocumentPane(
      resources,
      { width: 200, height: 580 },
      manyParagraphs("A paragraph of plain notes"),
    );
    const starts: number[] = [];
    view.state.doc.forEach((_node, offset) => starts.push(offset + 1));
    await caretAt(starts[7]!);
    await act(() => controller.mathInput.execute("math.palette"));
    const field = "input[aria-label='Find a math symbol or command']";
    await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector(field)));
    await userEvent.keyboard("alp");
    await act(() => {
      area.style.height = "170px";
    });
    await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(field)!;
      expect(document.activeElement).toBe(input);
      const bounds = area.getBoundingClientRect();
      const shown = input.closest(".scient-math-palette")!.getBoundingClientRect();
      expect(shown.top).toBeGreaterThanOrEqual(bounds.top - 0.5);
      expect(shown.bottom).toBeLessThanOrEqual(bounds.bottom + 0.5);
      const box = input.getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(shown.top - 0.5);
      expect(box.bottom).toBeLessThanOrEqual(shown.bottom + 0.5);
    });
  });

  // In a short, narrow panel the palette's column was capped and its scrolling symbol list
  // shrank to nothing: 186 symbols, none visible. The list keeps at least a row.
  it("keeps a row of maths symbols in a short, narrow document area", async () => {
    for (const width of [280, 200]) {
      await using resources = new AsyncDisposableStack();
      const { area, controller, view, caretAt } = await mountDocumentPane(
        resources,
        { width, height: 580 },
        manyParagraphs("A paragraph of plain notes"),
      );
      let middle = 0;
      view.state.doc.forEach((node, offset, index) => {
        if (index === 7) middle = offset + 1;
      });
      await caretAt(middle);
      const rowShown = async () =>
        vi.waitFor(() => {
          const grid = document.body.querySelector<HTMLElement>(".scient-math-symbols")!;
          const button = grid.querySelector("button")!;
          const box = popupOf(".scient-math-palette")!.getBoundingClientRect();
          expect(box.bottom).toBeLessThanOrEqual(area.getBoundingClientRect().bottom + 0.5);
          // A row as tall as a line of its text, so its labels can be read and clicked.
          expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(
            Number.parseFloat(getComputedStyle(button).lineHeight),
          );
          expect(grid.getBoundingClientRect().height).toBeGreaterThanOrEqual(
            button.getBoundingClientRect().height,
          );
        });
      await act(() => controller.mathInput.execute("math.palette"));
      await rowShown();
      await act(() => controller.mathInput.search("alpha"));
      await rowShown();
      await act(() => controller.mathInput.close());
    }
  });

  // Cmd+K and the math palette open at the caret, beside its line, and inside the document
  // area, also when the panel is narrow, sits at the window's edge or reads right to left.
  it("opens the link editor and math palette at the caret, inside the document", async () => {
    await using resources = new AsyncDisposableStack();
    const previousViewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 900);
    resources.defer(() => page.viewport(previousViewport.width, previousViewport.height));

    // A side panel at the window's right edge, with room to its left where the popups spilled.
    const pane = document.createElement("div");
    pane.className = "scient-markdown-rich-pane";
    Object.assign(pane.style, { position: "fixed", top: "0", right: "0", height: "640px" });
    const controlsHost = document.createElement("div");
    const area = document.createElement("div");
    area.className = "scient-markdown-document-shell";
    const editorHost = document.createElement("div");
    area.append(editorHost);
    pane.append(controlsHost, area);
    document.body.append(pane);
    resources.defer(() => pane.remove());
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "Notes\n",
      revision: "r0",
      mode: "write",
      ariaLabel: "Document",
    });
    resources.defer(() => controller.destroy());
    const view = controller.mount(editorHost);
    let expanded = false;
    await using screen = await render(
      <ScientMarkdownControls
        controller={controller}
        expanded={false}
        onExpandedChange={(next) => {
          expanded = next;
        }}
      />,
      { router: false, container: controlsHost },
    );

    const popup = (selector: string) =>
      document.body.querySelector(selector)?.closest<HTMLElement>("[data-slot='popover-popup']");
    const placed = (selector: string) =>
      vi.waitFor(() => {
        const box = popup(selector)!.getBoundingClientRect();
        const bounds = area.getBoundingClientRect();
        const caret = controller.caretRect()!;
        expect(box.width).toBeGreaterThan(0);
        expect(box.left).toBeGreaterThanOrEqual(bounds.left - 0.5);
        expect(box.right).toBeLessThanOrEqual(bounds.right + 0.5);
        expect(box.top).toBeGreaterThanOrEqual(bounds.top - 0.5);
        expect(box.bottom).toBeLessThanOrEqual(bounds.bottom + 0.5);
        // Beside the caret's line, not over it, and close to it.
        const gap = box.top >= caret.bottom - 0.5 ? box.top - caret.bottom : caret.top - box.bottom;
        expect(gap).toBeGreaterThanOrEqual(-0.5);
        expect(gap).toBeLessThan(16);
      });
    const paragraphs = (text: string) =>
      Array.from({ length: 16 }, (_, index) => `${text} ${index + 1}.`).join("\n\n");

    for (const [width, text, side] of [
      [800, paragraphs("A paragraph of plain notes"), "end"],
      [300, paragraphs("A paragraph of plain notes"), "end"],
      [800, paragraphs("פסקה של הערות פשוטות"), "start"],
      [300, paragraphs("פסקה של הערות פשוטות"), "start"],
    ] as const) {
      pane.style.width = `${width}px`;
      await act(() =>
        controller.synchronizePersistence({ ...controller.session.session, draftSource: text }),
      );
      // The caret in the middle of the document, where its lines start or end.
      const middle = view.state.doc.child(7);
      let at = 0;
      view.state.doc.forEach((node, offset) => {
        if (node === middle) at = side === "end" ? offset + node.nodeSize - 1 : offset + 1;
      });
      await act(() => {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
        view.focus();
        (view.nodeDOM(at - 1) as HTMLElement | null)?.scrollIntoView({ block: "center" });
      });
      if (side === "start")
        expect(getComputedStyle(view.nodeDOM(at - 1) as HTMLElement).direction).toBe("rtl");

      await act(() => controller.requestLinkEdit());
      await placed("input[aria-label='Link destination']");
      await act(() =>
        Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
          .find((button) => button.textContent === "Cancel")
          ?.click(),
      );
      await vi.waitFor(() => expect(popup("input[aria-label='Link destination']")).toBeFalsy());

      await act(() => controller.mathInput.execute("math.palette"));
      await placed(".scient-math-palette");
      await act(() =>
        document.body
          .querySelector<HTMLButtonElement>("[aria-label='Close math palette']")!
          .click(),
      );
      await vi.waitFor(() => expect(popup(".scient-math-palette")).toBeFalsy());
    }
    expect(expanded).toBe(false);

    // With the row shown but too narrow for Math, which moves to More, it opens at the caret.
    pane.style.width = "200px";
    await act(() =>
      screen.rerender(
        <ScientMarkdownControls controller={controller} expanded onExpandedChange={() => {}} />,
      ),
    );
    await vi.waitFor(() =>
      expect(controlsHost.querySelector("[data-dock-group='math']")).toBeNull(),
    );
    await act(() => controller.mathInput.execute("math.palette"));
    await placed(".scient-math-palette");
    await act(() =>
      document.body.querySelector<HTMLButtonElement>("[aria-label='Close math palette']")!.click(),
    );
    await vi.waitFor(() => expect(popup(".scient-math-palette")).toBeFalsy());

    // With the row shown and Math in it, the palette opens from the Math button, as before.
    pane.style.width = "800px";
    const math = await vi.waitFor(() => {
      const group = controlsHost.querySelector<HTMLElement>("[data-dock-group='math']");
      expect(group).not.toBeNull();
      return group!;
    });
    await act(() => controller.mathInput.execute("math.palette"));
    await vi.waitFor(() => {
      const box = popup(".scient-math-palette")!.getBoundingClientRect();
      const button = math.getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(button.bottom - 0.5);
      expect(box.left).toBeLessThanOrEqual(button.right);
      expect(box.right).toBeGreaterThanOrEqual(button.left);
    });
  });
});

it("shows a format as on in the menu that stays open after a click", async () => {
  await using resources = new AsyncDisposableStack();
  const { view, controller } = await mountDocumentPane(
    resources,
    { width: 900, height: 400 },
    "Some words",
    { expanded: true },
  );
  await act(() =>
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5))),
  );
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.getByRole("menuitem", { name: "Formatting" }).click();
  const bold = page.getByRole("menuitemcheckbox", { name: "Bold" });
  await expect.element(bold).toHaveAttribute("aria-checked", "false");
  await bold.click();
  await expect.element(bold).toHaveAttribute("aria-checked", "true");
  expect(controller.getSnapshot().activeMarks).toContain("strong");
});

describe("selection toolbar host", () => {
  // Adding or removing a child of the body restyled every block of a long document on the
  // keystroke that hid the toolbar. It shows and hides inside one host kept while it is mounted.
  it("shows and hides the toolbar inside one host, leaving the body's children alone", async () => {
    await using resources = new AsyncDisposableStack();
    const { controller, view } = await mountDocumentPane(
      resources,
      { width: 600, height: 400 },
      "Some words to select\n",
    );
    const toolbar = () =>
      document.body.querySelector<HTMLElement>(".scient-markdown-selection-toolbar");
    const select = async (from: number, to: number) => {
      await act(() => {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
        view.focus();
      });
      return vi.waitFor(() => {
        expect(toolbar()?.checkVisibility({ visibilityProperty: true })).toBe(true);
        return toolbar()!;
      });
    };
    const records: MutationRecord[] = [];
    const bodyChanges = new MutationObserver((batch) => records.push(...batch));
    resources.defer(() => bodyChanges.disconnect());
    bodyChanges.observe(document.body, { childList: true });

    const host = (await select(6, 11)).parentElement!;
    expect(host).not.toBe(document.body);
    expect(host.parentElement).toBe(document.body);
    await userEvent.keyboard("x");
    await vi.waitFor(() => expect(toolbar()).toBeNull());
    expect(view.state.doc.textContent).toBe("Some x to select");
    expect(view.hasFocus()).toBe(true);
    expect((await select(1, 5)).parentElement).toBe(host);
    expect([...records, ...bodyChanges.takeRecords()]).toEqual([]);
    bodyChanges.disconnect();

    // A match the open find bar selects shows no toolbar: it would cover the bar.
    await act(() => controller.requestFind());
    await act(() => {
      controller.configureFind({ query: "e", caseSensitive: false, wholeWord: false });
      controller.navigateFind(1);
    });
    expect(view.state.selection.empty).toBe(false);
    expect(toolbar()).toBeNull();
    await select(1, 5);

    // Unmounts the controls; disposing again at the end of the test does nothing.
    await resources.disposeAsync();
    expect(host.isConnected).toBe(false);
  });
});

// A thread pop-out is drawn by this page into another window: its scrolling and size
// are not this window's.
it("keeps the selection toolbar at the selection while a thread pop-out scrolls", async () => {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  await using resources = new AsyncDisposableStack();
  resources.defer(() => popout.close());
  const { body } = popout.document;
  const area = popout.document.createElement("div");
  Object.assign(area.style, { height: "200px", overflow: "auto", marginTop: "120px" });
  const editorHost = popout.document.createElement("div");
  const controlsHost = popout.document.createElement("div");
  area.append(editorHost);
  body.append(controlsHost, area);
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source: manyParagraphs("Some words to select"),
    revision: "r0",
    mode: "write",
    ariaLabel: "Document",
  });
  resources.defer(() => controller.destroy());
  const view = controller.mount(editorHost);
  resources.use(
    await render(
      createPortal(
        <OwnerWindowContext value={popout}>
          <PortalContainerContext value={body}>
            <ScientMarkdownControls
              controller={controller}
              expanded
              onExpandedChange={() => undefined}
            />
          </PortalContainerContext>
        </OwnerWindowContext>,
        controlsHost,
      ),
      { router: false },
    ),
  );
  await act(() =>
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6, 11))),
  );
  const toolbar = () => body.querySelector<HTMLElement>(".scient-markdown-selection-toolbar");
  const topOf = () => Number.parseFloat(toolbar()!.style.top);
  await vi.waitFor(() => expect(toolbar()).not.toBeNull());
  const top = topOf();

  area.scrollTop = 10;
  await vi.waitFor(() => expect(topOf()).toBeCloseTo(top - 10, 0));
});

it("steps through Markdown matches with the find shortcuts and keeps Enter in the replacement field", async () => {
  await using resources = new AsyncDisposableStack();
  const { controller, view } = await mountDocumentPane(
    resources,
    { width: 600, height: 400 },
    "field notes and field work\n",
  );
  await act(() => controller.requestFind());
  const bar = page.getByRole("search", { name: "Find and replace" });
  await bar.getByRole("searchbox", { name: "Find text" }).fill("field");
  const mod = /Mac/.test(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${mod}>}g{/${mod}}`);
  expect(controller.getSnapshot().findActiveIndex).toBe(1);
  await userEvent.keyboard(`{${mod}>}{Shift>}g{/Shift}{/${mod}}`);
  expect(controller.getSnapshot().findActiveIndex).toBe(0);
  await bar.getByRole("button", { name: "Show replace" }).click();
  await bar.getByRole("textbox", { name: "Replacement text" }).fill("lab");
  await userEvent.keyboard("{Enter}");
  expect(view.state.doc.textContent).toBe("lab notes and field work");
});
