import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";
import { mSource } from "gt-react";
import { undo } from "prosemirror-history";
import { GapCursor } from "prosemirror-gapcursor";
import { EditorState, NodeSelection, type Selection, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "../../../index.css";
import "../scient-markdown-editor.css";
import { act, fakeTimers } from "../../../../test/render";
import { nativeShortcut } from "../../../../test/nativeShortcut";
import { isMacPlatform } from "~/lib/utils";
import { existingLazyViewport } from "../nodes/lazyViewport";
import {
  buildScientMarkdownPlugins,
  runScientMarkdownHistory,
  scientMarkdownTransactionOriginKey,
  scientMarkdownExternalHistory,
  type ScientMarkdownExternalHistory,
} from "./plugins";
import { scientMarkdownParser } from "./schema";
import {
  ScientMarkdownEditorView,
  ScientMarkdownImageUploadLostError,
  type ScientMarkdownUploadedImage,
} from "./view";

/**
 * Fakes the clock and animation frames, so the editor's frames run only as the test advances
 * them. Call it before creating the controller: the fixture's stack restores real time last.
 */
function controlFrames(fixture: Fixture): void {
  fixture.stack.use(fakeTimers());
}

/** Runs one animation frame of fake time. */
const nextFrame = () =>
  act(() => {
    vi.advanceTimersToNextFrame();
  });

/** Runs `count` frames of fake time, with everything they schedule. */
const runFrames = (count: number) => act(() => vi.advanceTimersByTimeAsync(count * 16));

/**
 * Resolves once the browser has delivered its next intersection reports. The browser delivers
 * every observer's reports for one layout in one task, in no set order; resolving from a message
 * posted in that task lets the editor's own observers run first.
 */
function intersectionDelivered(scroller: HTMLElement, target: Element): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    const observer = new IntersectionObserver(
      () => {
        observer.disconnect();
        channel.port2.postMessage(null);
      },
      { root: scroller },
    );
    observer.observe(target);
  });
}

/** Lets the visible part's presentations build: reports delivered, then their frames. */
async function settleVisible(scroller: HTMLElement, view: EditorView): Promise<void> {
  await intersectionDelivered(scroller, view.dom);
  await runFrames(60);
}

function mathSource(count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `Line ${index} with $x_{${index}}^2$ math.`,
  ).join("\n\n");
}

function mountInScroller(fixture: Fixture, controller: ScientMarkdownEditorView, height = 300) {
  const scroller = document.createElement("div");
  scroller.style.cssText = `height:${height}px;width:600px;overflow-y:auto;`;
  const host = document.createElement("div");
  scroller.append(host);
  document.body.append(scroller);
  fixture.stack.defer(() => scroller.remove());
  const view = controller.mount(host);
  return { scroller, view };
}

function createController(
  fixture: Fixture,
  source: string,
  extra: Partial<ConstructorParameters<typeof ScientMarkdownEditorView>[0]> = {},
) {
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "r0",
    ariaLabel: "Document",
    mode: "write",
    onUserSourceChange: vi.fn(),
    ...extra,
  });
  fixture.stack.defer(() => controller.destroy());
  return controller;
}

function mathPositions(view: EditorView): number[] {
  const positions: number[] = [];
  view.state.doc.descendants((node, position) => {
    if (node.type.name === "inline_math") positions.push(position);
  });
  return positions;
}

describe("rich view continuity", () => {
  it("typesets only equations near the viewport and releases distant ones", async () => {
    await using fixture = createFixture();
    controlFrames(fixture);
    const controller = createController(fixture, mathSource(240));
    const { scroller, view } = mountInScroller(fixture, controller);
    await settleVisible(scroller, view);
    const viewport = existingLazyViewport(view)!;
    expect(viewport).not.toBeNull();
    const nearTop = viewport.materializedCount;
    expect(nearTop).toBeGreaterThan(0);
    // Far fewer roots than equations: the document is many screens tall.
    expect(nearTop).toBeLessThan(120);
    const first = view.nodeDOM(mathPositions(view)[0]!) as HTMLElement;
    await vi.waitFor(() =>
      expect(first.querySelector("[data-scient-markdown-math-stand-in]")).toBeNull(),
    );

    await act(() => {
      scroller.scrollTop = scroller.scrollHeight;
    });
    await vi.waitFor(() =>
      // The first equation is now far above: back to its accessible source stand-in.
      expect(first.querySelector("[data-scient-markdown-math-stand-in]")?.textContent).toBe(
        "$$x_{0}^2$$",
      ),
    );
    const last = view.nodeDOM(mathPositions(view).at(-1)!) as HTMLElement;
    // Builds are spread over frames (a per-frame budget), so the bottom fills in shortly after.
    await vi.waitFor(() =>
      expect(last.querySelector("[data-scient-markdown-math-stand-in]")).toBeNull(),
    );
    expect(viewport.materializedCount).toBeLessThan(120);
  });

  it("releases what a jump leaves behind over several frames", async () => {
    await using fixture = createFixture();
    controlFrames(fixture);
    // A single dense paragraph puts enough equations on screen to reach the release limit
    // even when the browser skips layout of distant paragraphs.
    const dense = Array.from({ length: 160 }, () => "$x$").join(" ");
    const controller = createController(fixture, dense + "\n\n" + mathSource(240));
    const { scroller, view } = mountInScroller(fixture, controller);
    await settleVisible(scroller, view);
    const viewport = existingLazyViewport(view)!;
    const equations = mathPositions(view).map((position) => view.nodeDOM(position) as HTMLElement);
    let built = equations.filter((element) => viewport.isMaterialized(element));
    expect(built.length).toBeGreaterThanOrEqual(160);

    scroller.scrollTop = scroller.scrollHeight;
    await intersectionDelivered(scroller, view.dom);
    // Each release is a commit of its own; at most a frame's count (32) go per frame.
    const releasedPerFrame: number[] = [];
    for (let frame = 0; frame < 40; frame += 1) {
      await nextFrame();
      const still = built.filter((element) => viewport.isMaterialized(element));
      releasedPerFrame.push(built.length - still.length);
      built = still;
    }
    expect(built).toHaveLength(0);
    // A burst starts at four a frame, builds and releases together.
    expect(releasedPerFrame[0]).toBeGreaterThan(0);
    expect(releasedPerFrame[0]).toBeLessThanOrEqual(4);
    expect(Math.max(...releasedPerFrame)).toBe(32);
  });

  it("keeps a dormant view's equations through hiding and showing it again", async () => {
    await using fixture = createFixture();
    controlFrames(fixture);
    const controller = createController(fixture, mathSource(40));
    const { scroller, view } = mountInScroller(fixture, controller);
    await settleVisible(scroller, view);
    const viewport = existingLazyViewport(view)!;
    const built = viewport.materializedCount;
    expect(built).toBeGreaterThan(0);

    controller.setActive(false);
    // Hidden content reports everything out of view; a dormant editor acts on none of it.
    scroller.style.contentVisibility = "hidden";
    await intersectionDelivered(scroller, view.dom);
    await runFrames(10);
    expect(viewport.materializedCount).toBe(built);

    scroller.style.contentVisibility = "";
    controller.setActive(true);
    await settleVisible(scroller, view);
    expect(viewport.materializedCount).toBeGreaterThanOrEqual(built);
  });

  it("typesets equations an outside update adds while dormant once shown again", async () => {
    await using fixture = createFixture();
    controlFrames(fixture);
    const controller = createController(fixture, mathSource(40));
    const { scroller, view } = mountInScroller(fixture, controller);
    await settleVisible(scroller, view);
    controller.setActive(false);
    // The Source view's edit, caught up before the view is shown: a new equation on screen.
    const { schema } = view.state;
    const paragraph = schema.nodes.paragraph!.create(null, [
      schema.text("New "),
      schema.nodes.inline_math!.create({ tex: "E=mc^2" }),
    ]);
    await act(() =>
      controller.applyTransaction(
        view.state.tr
          .replaceWith(0, view.state.doc.child(0).nodeSize, paragraph)
          .setMeta(scientMarkdownTransactionOriginKey, "external")
          .setMeta("addToHistory", false),
        "external",
      ),
    );
    const added = view.dom.firstElementChild!;
    // Its only report comes while the editor is dormant; nothing is built for it then.
    await intersectionDelivered(scroller, added);
    await runFrames(10);
    expect(added.querySelector("[data-scient-markdown-math-stand-in]")).not.toBeNull();

    controller.setActive(true);
    await vi.waitFor(() =>
      expect(added.querySelector("[data-scient-markdown-math-stand-in]")).toBeNull(),
    );
  });

  it("builds the nearest equations first after a jump, a few per frame", async () => {
    await using fixture = createFixture();
    controlFrames(fixture);
    // Under the long-document threshold: skipped paragraphs would move lines as they render.
    const controller = createController(fixture, mathSource(190));
    const { scroller, view } = mountInScroller(fixture, controller);
    // The first screen's builds finish, so the jump starts a burst of its own.
    await settleVisible(scroller, view);
    const viewport = existingLazyViewport(view)!;
    const equations = mathPositions(view).map((position) => view.nodeDOM(position) as HTMLElement);
    const builtBefore = new Set(equations.filter((element) => viewport.isMaterialized(element)));
    const fresh = () =>
      equations.filter((element) => viewport.isMaterialized(element) && !builtBefore.has(element));

    scroller.scrollTop = scroller.scrollHeight / 2;
    await intersectionDelivered(scroller, view.dom);
    await nextFrame();
    // The first frame takes a handful, all on screen, not the 1.5 screens around it.
    expect(fresh()).toHaveLength(4);
    const visible = scroller.getBoundingClientRect();
    const onScreen = (element: HTMLElement) => {
      const box = element.getBoundingClientRect();
      return box.bottom > visible.top && box.top < visible.bottom;
    };
    expect(fresh().every(onScreen)).toBe(true);
    // A quick frame lets the next one take half as many again.
    await nextFrame();
    expect(fresh()).toHaveLength(10);
    await runFrames(30);
    expect(equations.filter(onScreen).every((element) => viewport.isMaterialized(element))).toBe(
      true,
    );
  });

  it("keeps input tools only for the equation being edited", async () => {
    await using fixture = createFixture();
    const controller = createController(fixture, mathSource(6));
    const { view } = mountInScroller(fixture, controller);
    for (const position of mathPositions(view)) {
      await act(() =>
        view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position))),
      );
      expect(view.dom.querySelectorAll(".scient-markdown-math-tools-host > *").length).toBe(1);
    }
    await act(() =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1))),
    );
    expect(view.dom.querySelectorAll(".scient-markdown-math-tools-host > *")).toHaveLength(0);
  });

  it("typesets a selected distant equation at once and releases it when deselected", async () => {
    await using fixture = createFixture();
    const controller = createController(fixture, mathSource(240));
    const { view } = mountInScroller(fixture, controller);
    const last = mathPositions(view).at(-1)!;
    const dom = view.nodeDOM(last) as HTMLElement;
    expect(dom.querySelector("[data-scient-markdown-math-stand-in]")).not.toBeNull();
    await act(() =>
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, last))),
    );
    expect(dom.querySelector("[data-scient-markdown-math-stand-in]")).toBeNull();
    await act(() =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1))),
    );
    await vi.waitFor(() =>
      expect(dom.querySelector("[data-scient-markdown-math-stand-in]")).not.toBeNull(),
    );
  });

  it("renders rich fences near the viewport only, with readable stand-ins elsewhere", async () => {
    await using fixture = createFixture();
    const source = Array.from(
      { length: 150 },
      (_, index) => `Block ${index}.\n\n\`\`\`mermaid\ngraph TD\n  A${index} --> B${index}\n\`\`\``,
    ).join("\n\n");
    const onUserSourceChange = vi.fn();
    controlFrames(fixture);
    const controller = createController(fixture, source, { onUserSourceChange });
    const { scroller, view } = mountInScroller(fixture, controller);
    await settleVisible(scroller, view);
    const viewport = existingLazyViewport(view)!;
    const blocks = () => [
      ...view.dom.querySelectorAll<HTMLElement>("[data-scient-markdown-code-block]"),
    ];
    expect(blocks()).toHaveLength(150);
    // A short document still builds every fence at once; a long one stops at the budget.
    expect(viewport.materializedCount).toBeLessThan(80);
    const last = blocks().at(-1)!;
    expect(last.hasAttribute("data-scient-markdown-code-stand-in")).toBe(true);
    expect(last.getAttribute("data-scient-markdown-rich-fence")).toBe("mermaid");
    expect(last.textContent).toContain("A149 --> B149");
    expect(last.textContent).toContain("mermaid");

    let position = -1;
    view.state.doc.forEach((node, offset) => {
      if (node.type.name === "code_block") position = offset;
    });
    await act(() =>
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position))),
    );
    // Selecting a distant fence builds it at once.
    expect(last.hasAttribute("data-scient-markdown-code-stand-in")).toBe(false);
    await act(() => {
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    });
    await vi.waitFor(() =>
      expect(last.hasAttribute("data-scient-markdown-code-stand-in")).toBe(true),
    );

    await act(() => {
      scroller.scrollTop = scroller.scrollHeight;
    });
    await vi.waitFor(() =>
      expect(last.hasAttribute("data-scient-markdown-code-stand-in")).toBe(false),
    );
    const first = blocks()[0]!;
    await vi.waitFor(() =>
      expect(first.hasAttribute("data-scient-markdown-code-stand-in")).toBe(true),
    );
    expect(first.textContent).toContain("A0 --> B0");
    // Building and releasing never edits the document.
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("keeps every ordinary code block one persistent code editor", async () => {
    await using fixture = createFixture();
    const source = Array.from(
      { length: 80 },
      (_, index) => `\`\`\`js\nconst value${index} = ${index};\n\`\`\``,
    ).join("\n\n");
    const controller = createController(fixture, source);
    const { view } = mountInScroller(fixture, controller);
    expect(view.dom.querySelectorAll(".cm-editor")).toHaveLength(80);
    expect(view.dom.querySelector("[data-scient-markdown-code-stand-in]")).toBeNull();
  });

  it("builds image controls near the viewport or for a selected image only", async () => {
    await using fixture = createFixture();
    const source = Array.from(
      { length: 120 },
      (_, index) => `Figure ${index}.\n\n![Plot ${index}](assets/plot-${index}.png)`,
    ).join("\n\n");
    controlFrames(fixture);
    const controller = createController(fixture, source);
    const { scroller, view } = mountInScroller(fixture, controller);
    await settleVisible(scroller, view);
    const viewport = existingLazyViewport(view)!;
    const images = [...view.dom.querySelectorAll<HTMLElement>("[data-scient-markdown-image]")];
    expect(images).toHaveLength(120);
    expect(viewport.materializedCount).toBeLessThan(80);
    const last = images.at(-1)!;
    expect(viewport.isMaterialized(last)).toBe(false);
    // The image itself is there either way; only its controls wait.
    expect(last.querySelector("img")).not.toBeNull();

    let position = -1;
    view.state.doc.descendants((node, offset) => {
      if (node.type.name === "image") position = offset;
    });
    await act(() =>
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position))),
    );
    expect(viewport.isMaterialized(last)).toBe(true);
    await act(() => {
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    });
    await vi.waitFor(() => expect(viewport.isMaterialized(last)).toBe(false));
  });

  it("puts the first visible line back exactly after a round trip with no change", async () => {
    await using fixture = createFixture();
    // The top line of a Hebrew list is found at its end, which maps back to the list's start:
    // the offset is measured there, where it is aligned, not in the item's text.
    const source = Array.from({ length: 60 }, (_, index) =>
      index % 2 === 0 ? `Paragraph ${index}.` : `- פריט ${index}\n- item ${index}`,
    ).join("\n\n");
    const controller = createController(fixture, source);
    const { scroller, view } = mountInScroller(fixture, controller);
    const list = view.dom.querySelectorAll<HTMLElement>(":scope > ul")[10]!;
    list.scrollIntoView({ block: "start" });
    scroller.scrollTop += 2;
    const scrolled = scroller.scrollTop;
    const anchor = controller.captureViewAnchor(scroller)!;
    for (let round = 0; round < 5; round += 1) {
      controller.applyViewAnchor({ selection: null, top: anchor.top }, scroller);
      expect(scroller.scrollTop).toBe(scrolled);
      expect(controller.captureViewAnchor(scroller)).toEqual(anchor);
    }
  });

  it("skips rendering only paragraphs, headings and lists of long documents", async () => {
    await using fixture = createFixture();
    const shortSource = "# Title\n\n> Quoted paragraph.\n\nPlain paragraph.\n";
    const short = mountInScroller(fixture, createController(fixture, shortSource)).view;
    const visibility = (element: Element) => getComputedStyle(element).contentVisibility;
    // A short document (a notebook cell, a note) keeps plain layout: nothing is contained.
    expect(short.dom.classList.contains("is-scient-long-document")).toBe(false);
    expect(visibility(short.dom.querySelector("p")!)).toBe("visible");

    const longSource = Array.from({ length: 210 }, (_, index) =>
      index % 3 === 0
        ? `> Quote ${index}.`
        : index % 3 === 1
          ? `- Item ${index}.`
          : `Paragraph ${index}.`,
    ).join("\n\n");
    const controller = createController(fixture, longSource);
    const { view } = mountInScroller(fixture, controller);
    expect(view.dom.classList.contains("is-scient-long-document")).toBe(true);
    const last = view.dom.lastElementChild!;
    expect(last.tagName).toBe("P");
    expect(visibility(last)).toBe("auto");
    // Quotes keep normal layout, so their margins collapse as before; lists are their own
    // formatting context, so skipping or showing one changes nothing around it.
    expect(visibility(view.dom.querySelector(":scope > blockquote")!)).toBe("visible");
    const list = view.dom.querySelector(":scope > ul:last-of-type")!;
    expect([visibility(list), getComputedStyle(list).display]).toEqual(["auto", "flow-root"]);

    // Shrinking a little below the threshold keeps the class; well below drops it.
    const cut = (blocks: number) =>
      act(() => {
        let end = 0;
        view.state.doc.forEach((node, offset, index) => {
          if (index < blocks) end = offset + node.nodeSize;
        });
        view.dispatch(view.state.tr.delete(end, view.state.doc.content.size));
      });
    await cut(180);
    expect(view.dom.classList.contains("is-scient-long-document")).toBe(true);
    await cut(100);
    expect(view.dom.classList.contains("is-scient-long-document")).toBe(false);
  });

  it("takes no user edit and no command while inactive, but still applies outside updates", async () => {
    await using fixture = createFixture();
    const onUserSourceChange = vi.fn();
    const controller = createController(fixture, "Alpha beta.\n", { onUserSourceChange });
    const { view } = mountInScroller(fixture, controller);
    const attribute = view.dom.getAttribute("contenteditable");
    controller.setActive(false);
    // Hiding changes no attribute on the editor root, so showing it again restyles nothing.
    expect(view.dom.getAttribute("contenteditable")).toBe(attribute);
    expect(controller.execute("bold")).toBe(false);
    expect(controller.executeKeyboardCommand("markdown.undo")).toBe(false);
    expect(controller.selectAll()).toBe(false);
    // A late callback from a nested field or upload cannot write.
    await act(() => view.dispatch(view.state.tr.insertText("late ", 1)));
    expect(view.state.doc.textContent).toBe("Alpha beta.");
    expect(onUserSourceChange).not.toHaveBeenCalled();

    controller.setActive(true);
    await act(() => view.dispatch(view.state.tr.insertText("now ", 1)));
    expect(view.state.doc.textContent).toBe("now Alpha beta.");
    expect(onUserSourceChange).toHaveBeenCalledOnce();
  });

  it("commits text being composed when hidden, then takes no further edit", async () => {
    await using fixture = createFixture();
    controlFrames(fixture);
    const onUserSourceChange = vi.fn();
    const controller = createController(fixture, "Alpha beta.\n", { onUserSourceChange });
    const { view } = mountInScroller(fixture, controller);
    view.focus();
    view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    expect(controller.isComposing()).toBe(true);
    controller.setActive(false);
    expect(controller.isActive).toBe(false);
    // Commands stop at once.
    expect(controller.execute("bold")).toBe(false);
    view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "日本" }));
    // The input method's commit, which ProseMirror applies just after the composition ends.
    await act(() => view.dispatch(view.state.tr.insertText("日本", 1)));
    expect(view.state.doc.textContent).toBe("日本Alpha beta.");
    expect(onUserSourceChange).toHaveBeenCalledOnce();

    // Input closes within the frames an input method gets to commit (ten).
    await runFrames(11);
    await act(() => view.dispatch(view.state.tr.insertText("late ", 1)));
    expect(view.state.doc.textContent).toBe("日本Alpha beta.");
    expect(onUserSourceChange).toHaveBeenCalledOnce();
  });

  it("publishes one snapshot when shown again instead of one per hidden update", async () => {
    await using fixture = createFixture();
    const controller = createController(fixture, "Alpha.\n\nBeta.\n");
    mountInScroller(fixture, controller);
    const listener = vi.fn();
    controller.subscribe(listener);
    controller.setActive(false);
    controller.replaceUserSource("Alpha.\n\nGamma.\n");
    controller.replaceUserSource("Alpha.\n\nDelta.\n");
    expect(listener).not.toHaveBeenCalled();
    controller.setActive(true);
    expect(listener).toHaveBeenCalledOnce();
    expect(controller.getSnapshot().outlineItems).toEqual([]);
  });

  it("carries the selection and first visible line through an anchor", async () => {
    await using fixture = createFixture();
    const source = Array.from({ length: 80 }, (_, index) =>
      index === 40 ? "Paragraph **forty** here." : `Paragraph ${index}.`,
    ).join("\n\n");
    const origin = createController(fixture, source);
    const { scroller, view } = mountInScroller(fixture, origin);
    const target = (() => {
      let found = -1;
      view.state.doc.forEach((node, position) => {
        if (node.textContent === "Paragraph forty here.") found = position;
      });
      return found;
    })();
    // A range from inside "Paragraph" into the bold word, across its hidden `**`.
    await act(() =>
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, target + 3, target + 14)),
      ),
    );
    (view.nodeDOM(target) as HTMLElement).scrollIntoView({ block: "start" });
    const anchor = origin.captureViewAnchor(scroller);
    expect(anchor?.selection).not.toBeNull();
    expect(anchor?.top).not.toBeNull();

    const copy = createController(fixture, source);
    const second = mountInScroller(fixture, copy);
    copy.applyViewAnchor(anchor!, second.scroller);
    // Exact inside text: the same characters are selected, not just the same block.
    expect(anchor!.selection).toEqual({
      anchor: source.indexOf("Paragraph **forty**") + 2,
      head: source.indexOf("forty") + 3,
    });
    expect(second.view.state.selection.anchor).toBe(target + 3);
    expect(second.view.state.selection.head).toBe(target + 14);
    await vi.waitFor(() => {
      const top = second.view.coordsAtPos(
        copy.session.documentPositionForSourceOffset(anchor!.top!.sourceOffset)!,
      ).top;
      expect(
        Math.abs(top - second.scroller.getBoundingClientRect().top - anchor!.top!.pixelOffset),
      ).toBeLessThan(2);
    });
  });
});

describe("image context menu", () => {
  function imageDocument(fixture: Fixture) {
    const source = Array.from(
      { length: 120 },
      (_, index) => `Figure ${index}.\n\n![Plot ${index}](assets/plot-${index}.png)`,
    ).join("\n\n");
    const showImageContextMenu = vi.fn(
      async (_items: unknown, _position: { x: number; y: number }): Promise<string | null> => null,
    );
    const controller = createController(fixture, source, {
      imageOptions: { showImageContextMenu },
    });
    const { view } = mountInScroller(fixture, controller);
    const viewport = existingLazyViewport(view)!;
    const images = [...view.dom.querySelectorAll<HTMLElement>("[data-scient-markdown-image]")];
    return { controller, view, viewport, images, showImageContextMenu };
  }

  function rightClick(target: Element, offset: number) {
    const box = target.getBoundingClientRect();
    const click = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: Math.round(box.left) + offset,
      clientY: Math.round(box.top) + offset,
    });
    target.dispatchEvent(click);
    return click;
  }

  /** The controls rendered into the image's chrome (through an outlet's root or their own). */
  const controlsMounted = (image: HTMLElement) =>
    image.querySelector(
      ".scient-markdown-image-chrome *:not([data-scient-markdown-widget-root])",
    ) !== null;

  it("opens once, at the click, for an image whose controls are not built", async () => {
    await using fixture = createFixture();
    const { view, viewport, images, showImageContextMenu } = imageDocument(fixture);
    const last = images.at(-1)!;
    expect(viewport.isMaterialized(last)).toBe(false);
    const click = rightClick(last.querySelector("img")!, 5);
    // The browser's own menu stays closed; Scient's opens once the controls have mounted.
    expect(click.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(showImageContextMenu).toHaveBeenCalledOnce());
    expect(showImageContextMenu.mock.calls[0]![1]).toEqual({ x: click.clientX, y: click.clientY });
    // Later renders hand the controls' opener over again; the request is not repeated.
    let position = -1;
    view.state.doc.descendants((node, offset) => {
      if (node.type.name === "image") position = offset;
    });
    await act(() =>
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position))),
    );
    expect(showImageContextMenu).toHaveBeenCalledOnce();
  });

  it("opens once at once for an image whose controls are mounted", async () => {
    await using fixture = createFixture();
    const { images, showImageContextMenu } = imageDocument(fixture);
    const first = images[0]!;
    await vi.waitFor(() => expect(controlsMounted(first)).toBe(true));
    const click = rightClick(first.querySelector("img")!, 7);
    expect(click.defaultPrevented).toBe(true);
    expect(showImageContextMenu).toHaveBeenCalledOnce();
    expect(showImageContextMenu.mock.calls[0]![1]).toEqual({ x: click.clientX, y: click.clientY });
  });

  it("drops a request for an image that changes before its controls mount", async () => {
    await using fixture = createFixture();
    const { controller, view, images, showImageContextMenu } = imageDocument(fixture);
    const last = images.at(-1)!;
    let position = -1;
    view.state.doc.descendants((node, offset) => {
      if (node.type.name === "image") position = offset;
    });
    rightClick(last.querySelector("img")!, 5);
    // An outside edit changes the image in the same task, before React mounts its controls.
    controller.applyTransaction(
      view.state.tr
        .setNodeAttribute(position, "alt", "Changed")
        .setMeta(scientMarkdownTransactionOriginKey, "external")
        .setMeta("addToHistory", false),
      "external",
    );
    await vi.waitFor(() => expect(controlsMounted(last)).toBe(true));
    // Only a new request opens the menu, at its own place.
    const click = rightClick(last.querySelector("img")!, 9);
    expect(showImageContextMenu).toHaveBeenCalledOnce();
    expect(showImageContextMenu.mock.calls[0]![1]).toEqual({ x: click.clientX, y: click.clientY });
  });

  it("leaves the caption's native menu alone", async () => {
    await using fixture = createFixture();
    const { images, showImageContextMenu } = imageDocument(fixture);
    const first = images[0]!;
    await vi.waitFor(() => expect(controlsMounted(first)).toBe(true));
    const click = rightClick(first.querySelector("textarea")!, 1);
    expect(click.defaultPrevented).toBe(false);
    expect(showImageContextMenu).not.toHaveBeenCalled();
  });
});

describe("composition in nested fields", () => {
  async function composingInEquation(fixture: Fixture) {
    const controller = createController(fixture, "Line with $x^2$ math.\n\nSecond.\n");
    const { view } = mountInScroller(fixture, controller);
    const position = mathPositions(view)[0]!;
    await act(() =>
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position))),
    );
    const field = view.dom.querySelector<HTMLTextAreaElement>(".scient-markdown-math-source")!;
    field.focus();
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    return { controller, view, field };
  }

  function rewriteFirstParagraph(controller: ScientMarkdownEditorView, view: EditorView) {
    const { schema } = view.state;
    const paragraph = schema.nodes.paragraph!.create(null, schema.text("Rewritten."));
    controller.applyTransaction(
      view.state.tr
        .replaceWith(0, view.state.doc.child(0).nodeSize, paragraph)
        .setMeta(scientMarkdownTransactionOriginKey, "external")
        .setMeta("addToHistory", false),
      "external",
    );
  }

  // The outside-change registration defers while `isComposing()` (richExternalProjection.test.ts).
  it("composes in a nested field until it settles, then shows an outside update", async () => {
    await using fixture = createFixture();
    const { controller, view, field } = await composingInEquation(fixture);
    expect(controller.isComposing()).toBe(true);
    const previousSource = controller.session.session.draftSource;
    const update = {
      previousSource,
      source: `${previousSource}More.\n`,
      patches: [
        { start: previousSource.length, end: previousSource.length, replacement: "More.\n" },
      ],
      editVersion: controller.session.session.editVersion + 1,
    } as unknown as MarkdownExternalUpdate;

    const settled = vi.fn();
    controller.onCompositionSettled(settled);
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
    expect(controller.isComposing()).toBe(false);
    const prepared = controller.session.prepareSourceUpdate(update);
    expect(prepared.kind).toBe("ready");
    if (prepared.kind !== "ready") return;
    await act(() =>
      expect(controller.applyPreparedSourceUpdate(prepared, { patches: update.patches })).toBe(
        true,
      ),
    );
    expect(controller.session.session.draftSource).toBe(update.source);
    expect(view.state).toBe(controller.session.state);
  });

  it("ends a nested field's composition when an outside update removes the field", async () => {
    await using fixture = createFixture();
    const { controller, view } = await composingInEquation(fixture);
    const settled = vi.fn();
    controller.onCompositionSettled(settled);
    // No compositionend ever reaches the editor: its field is gone.
    await act(() => rewriteFirstParagraph(controller, view));
    expect(controller.isComposing()).toBe(false);
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());

    // A later composition in the editor itself starts and ends as usual.
    view.focus();
    view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await vi.waitFor(() => expect(controller.isComposing()).toBe(false));
  });

  it("ends a nested field's composition when the field loses focus", async () => {
    await using fixture = createFixture();
    const { controller, field } = await composingInEquation(fixture);
    const settled = vi.fn();
    controller.onCompositionSettled(settled);
    field.blur();
    expect(controller.isComposing()).toBe(false);
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  });
});

describe("prepared source updates", () => {
  it("shows a ready update and refuses one the editor has moved past", async () => {
    await using fixture = createFixture();
    const controller = createController(fixture, "Alpha.\n\nBeta.\n");
    const { view } = mountInScroller(fixture, controller);
    const listener = vi.fn();
    controller.subscribe(listener);
    const updateTo = (append: string) => {
      const previousSource = controller.session.session.draftSource;
      return {
        previousSource,
        source: `${previousSource}\n${append}\n`,
        patches: [
          {
            start: previousSource.length,
            end: previousSource.length,
            replacement: `\n${append}\n`,
          },
        ],
        editVersion: controller.session.session.editVersion + 1,
      } as unknown as MarkdownExternalUpdate;
    };
    const ready = controller.session.prepareSourceUpdate(updateTo("Gamma."));
    expect(ready.kind).toBe("ready");
    if (ready.kind !== "ready") return;
    await act(() => expect(controller.applyPreparedSourceUpdate(ready)).toBe(true));
    expect(view.state.doc.textContent).toBe("Alpha.Beta.Gamma.");
    expect(view.state).toBe(controller.session.state);
    expect(listener).toHaveBeenCalled();

    const stale = controller.session.prepareSourceUpdate(updateTo("Delta."));
    await act(() => view.dispatch(view.state.tr.insertText("x", 1)));
    expect(stale.kind).toBe("ready");
    if (stale.kind !== "ready") return;
    expect(controller.applyPreparedSourceUpdate(stale)).toBe(false);
    expect(view.state.doc.textContent).toBe("xAlpha.Beta.Gamma.");
  });

  it("changes an edited block's text in place, leaving the document's list of blocks alone", async () => {
    await using fixture = createFixture();
    const source = "First *styled* words.\n\n## Heading\n\n- one\n- two\n\n> Quoted.\n\nLast.\n";
    const controller = createController(fixture, source);
    const { view } = mountInScroller(fixture, controller);
    // Adding or removing a top-level element restyles every block of a long document.
    const blocks: MutationRecord[] = [];
    const observer = new MutationObserver((records) => blocks.push(...records));
    observer.observe(view.dom, { childList: true });
    fixture.stack.defer(() => observer.disconnect());
    const elements = [...view.dom.children];
    const edits = [
      ["words", "changed words"],
      ["Heading", "Title"],
      ["two", "second"],
      ["Quoted", "Said"],
    ] as const;
    for (const [from, to] of edits) {
      const previousSource = controller.session.session.draftSource;
      const start = previousSource.indexOf(from);
      const ready = controller.session.prepareSourceUpdate({
        previousSource,
        source: previousSource.replace(from, to),
        patches: [{ start, end: start + from.length, replacement: to }],
        editVersion: controller.session.session.editVersion + 1,
      });
      if (ready.kind !== "ready") throw new Error(ready.kind);
      await act(() => expect(controller.applyPreparedSourceUpdate(ready)).toBe(true));
    }
    blocks.push(...observer.takeRecords());
    expect(blocks).toEqual([]);
    expect([...view.dom.children]).toEqual(elements);
    expect(elements.map((element) => element.textContent)).toEqual([
      "First styled changed words.",
      "Title",
      "onesecond",
      "Said.",
      "Last.",
    ]);
    expect(elements[0]!.querySelector("em")?.textContent).toBe("styled");
  });
});

describe("anchor alignment after the first frame", () => {
  /** A target view scrolled to Paragraph 40's anchor, with an alignment frame still to come. */
  async function aligning(fixture: Fixture) {
    controlFrames(fixture);
    const source = Array.from({ length: 80 }, (_, index) => `Paragraph ${index}.`).join("\n\n");
    const origin = createController(fixture, source);
    const first = mountInScroller(fixture, origin);
    let target = -1;
    first.view.state.doc.forEach((node, position) => {
      if (node.textContent === "Paragraph 40.") target = position;
    });
    (first.view.nodeDOM(target) as HTMLElement).scrollIntoView({ block: "start" });
    const anchor = origin.captureViewAnchor(first.scroller)!;
    const controller = createController(fixture, source);
    const { scroller, view } = mountInScroller(fixture, controller);
    // The browser's own scroll anchoring would hide whether the alignment corrects.
    scroller.style.overflowAnchor = "none";
    controller.applyViewAnchor(anchor, scroller);
    const aligned = scroller.scrollTop;
    // Content above the editor grows before the next frame: a running alignment corrects for it.
    const spacer = document.createElement("div");
    spacer.style.height = "120px";
    scroller.prepend(spacer);
    return { controller, scroller, view, aligned };
  }

  it("keeps correcting while nothing else happens", async () => {
    await using fixture = createFixture();
    const { scroller, aligned } = await aligning(fixture);
    await runFrames(3);
    expect(scroller.scrollTop).toBeCloseTo(aligned + 120, 0);
  });

  it("stops once the view is hidden", async () => {
    await using fixture = createFixture();
    const { controller, scroller, aligned } = await aligning(fixture);
    controller.setActive(false);
    await runFrames(3);
    expect(scroller.scrollTop).toBe(aligned);
  });

  it("stops once the writer scrolls", async () => {
    await using fixture = createFixture();
    const { scroller, aligned } = await aligning(fixture);
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
    await runFrames(3);
    expect(scroller.scrollTop).toBe(aligned);
  });

  it("stops once another anchor takes over", async () => {
    await using fixture = createFixture();
    const { controller, scroller, aligned } = await aligning(fixture);
    controller.applyViewAnchor({ selection: null, top: null }, scroller);
    await runFrames(3);
    expect(scroller.scrollTop).toBe(aligned);
  });
});

describe("dense long documents", () => {
  /** The QA dense fixture: short sections of a heading, a paragraph and a list, about `bytes` long. */
  function dense(bytes: number): string {
    const sections: string[] = ["# Dense fixture ⟦D00000⟧\n\n"];
    let length = sections[0]!.length;
    for (let index = 1; length < bytes; index += 1) {
      const id = String(index).padStart(5, "0");
      const section = `## Heading ⟦D${id}⟧\n\nShort paragraph ⟦S${id}⟧ with **bold** and *italic* text.\n\n- bullet one\n- bullet two\n\n`;
      sections.push(section);
      length += section.length;
    }
    return `${sections.join("")}⟦END⟧ Last paragraph.\n`;
  }

  /** One frame as the browser runs it: a real rendering update, then the editor's frame callbacks. */
  async function renderedFrame(scroller: HTMLElement, view: EditorView): Promise<void> {
    await intersectionDelivered(scroller, view.dom);
    await runFrames(1);
  }

  it("corrects a layout shift after several quiet frames", async () => {
    await using fixture = createFixture();
    controlFrames(fixture);
    const controller = createController(
      fixture,
      "## Target\n\n" + "A short paragraph.\n\n".repeat(280),
    );
    const { scroller, view } = mountInScroller(fixture, controller);
    scroller.style.overflowAnchor = "none";
    const heading = view.dom.querySelector("h2")!;
    const offset = () => heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    controller.applyViewAnchor(
      { selection: null, top: { sourceOffset: 0, pixelOffset: 0 } },
      scroller,
    );
    await runFrames(3);
    // Simulate late layout above the anchor without changing the document.
    const spacer = document.createElement("div");
    spacer.style.height = "120px";
    scroller.prepend(spacer);
    expect(offset()).toBeGreaterThan(100);
    await runFrames(2);
    expect(Math.abs(offset())).toBeLessThanOrEqual(1);
  });

  it("lands a far anchor exactly once the blocks it brings in take their real height", async () => {
    await using fixture = createFixture();
    controlFrames(fixture);
    const source = dense(100 * 1024);
    const controller = createController(fixture, source);
    const { scroller, view } = mountInScroller(fixture, controller, 700);
    await renderedFrame(scroller, view);
    const lineStart = source.indexOf("## Heading ⟦D00267⟧");
    controller.applyViewAnchor(
      { selection: null, top: { sourceOffset: lineStart, pixelOffset: 0 } },
      scroller,
    );
    // Each frame shows blocks near the line at their real height, moving it until corrected.
    for (let frame = 0; frame < 16; frame += 1) await renderedFrame(scroller, view);
    const heading = [...view.dom.querySelectorAll(":scope > h2")].find((element) =>
      element.textContent?.includes("⟦D00267⟧"),
    )!;
    const offset = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    expect(Math.abs(offset)).toBeLessThan(1);
  });

  /** A long document anchored with its line at section 100's heading and the caret at `caret`. */
  async function anchoredAt(fixture: Fixture, caretSection: number, caretVisible: boolean) {
    controlFrames(fixture);
    const source = dense(30 * 1024);
    const controller = createController(fixture, source);
    const { scroller, view } = mountInScroller(fixture, controller);
    await renderedFrame(scroller, view);
    const caret = source.indexOf(`⟦S${String(caretSection).padStart(5, "0")}⟧`);
    controller.applyViewAnchor(
      {
        selection: { anchor: caret, head: caret },
        top: { sourceOffset: source.indexOf("## Heading ⟦D00100⟧"), pixelOffset: 0 },
        caretVisible,
      },
      scroller,
    );
    for (let frame = 0; frame < 16; frame += 1) await renderedFrame(scroller, view);
    const bounds = scroller.getBoundingClientRect();
    const head = view.coordsAtPos(view.state.selection.head);
    const heading = [...view.dom.querySelectorAll(":scope > h2")].find((element) =>
      element.textContent?.includes("⟦D00100⟧"),
    )!;
    return {
      // Within a pixel, as scroll positions round.
      caretInView: head.top >= bounds.top - 1 && head.bottom <= bounds.bottom + 1,
      lineOffset: Math.round(heading.getBoundingClientRect().top - bounds.top) || 0,
    };
  }

  it("keeps the other view's line in place when the caret it showed is in view there too", async () => {
    await using fixture = createFixture();
    expect(await anchoredAt(fixture, 100, true)).toEqual({ caretInView: true, lineOffset: 0 });
  });

  it("brings a caret the writer could see into view where the line alone would leave it out", async () => {
    await using fixture = createFixture();
    const { caretInView, lineOffset } = await anchoredAt(fixture, 110, true);
    expect(caretInView).toBe(true);
    expect(lineOffset).toBeLessThan(0);
  });

  it("leaves a caret the writer could not see off screen", async () => {
    await using fixture = createFixture();
    expect(await anchoredAt(fixture, 110, false)).toEqual({ caretInView: false, lineOffset: 0 });
  });

  it("says whether the writer can see the caret, also in a focused equation field", async () => {
    await using fixture = createFixture();
    const source = `Text with $x^2$ here.\n\n${dense(30 * 1024)}`;
    const controller = createController(fixture, source);
    const { scroller } = mountInScroller(fixture, controller);
    const inField = source.indexOf("x^2") + 1;
    controller.applyViewAnchor(
      { selection: { anchor: inField, head: inField }, top: null },
      scroller,
    );
    await act(() => controller.focus());
    expect(controller.captureViewAnchor(scroller)).toMatchObject({
      selection: { anchor: inField, head: inField },
      caretVisible: true,
    });
    scroller.scrollTop = 2000;
    expect(controller.captureViewAnchor(scroller)?.caretVisible).toBe(false);
  });

  it("moves to the document's end or start at once, so typing straight after lands there", async () => {
    await using fixture = createFixture();
    const controller = createController(fixture, dense(100 * 1024));
    const { scroller, view } = mountInScroller(fixture, controller, 700);
    scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2;
    await intersectionDelivered(scroller, view.dom);
    const bounds = scroller.getBoundingClientRect();
    const paragraph = [...view.dom.querySelectorAll(":scope > p")].find(
      (element) => element.getBoundingClientRect().top > bounds.top + 100,
    )!;
    await userEvent.click(paragraph);
    const mac = isMacPlatform(navigator.platform);
    // The last blocks are skipped by the browser: its own move would stop short of them.
    await userEvent.keyboard(
      mac ? "{Meta>}{ArrowDown}{/Meta}Zk0r0Q" : "{Control>}{End}{/Control}Zk0r0Q",
    );
    const end = "- bullet two\n\n⟦END⟧ Last paragraph.Zk0r0Q\n";
    await vi.waitFor(() =>
      expect(controller.session.session.draftSource.slice(-end.length)).toBe(end),
    );
    await userEvent.keyboard(mac ? "{Meta>}{ArrowUp}{/Meta}A" : "{Control>}{Home}{/Control}A");
    const start = "# ADense fixture ⟦D00000⟧\n";
    await vi.waitFor(() =>
      expect(controller.session.session.draftSource.slice(0, start.length)).toBe(start),
    );
  });
});

describe("moves to the document's edges", () => {
  /** Cmd+Up/Down on macOS, Ctrl+Home/End elsewhere, optionally with Shift. */
  function edgeKeys(edge: "start" | "end", shift = false): string {
    const mac = isMacPlatform(navigator.platform);
    const modifier = mac ? "Meta" : "Control";
    const key = mac ? (edge === "end" ? "ArrowDown" : "ArrowUp") : edge === "end" ? "End" : "Home";
    return shift
      ? `{Shift>}{${modifier}>}{${key}}{/${modifier}}{/Shift}`
      : `{${modifier}>}{${key}}{/${modifier}}`;
  }

  /** A short document focused with the caret at `caret` (the initial caret when omitted). */
  async function focused(
    fixture: Fixture,
    source: string,
    caret?: (view: EditorView) => Selection,
  ) {
    const controller = createController(fixture, source);
    const { scroller, view } = mountInScroller(fixture, controller);
    await act(() => {
      view.focus();
      if (caret) view.dispatch(view.state.tr.setSelection(caret(view)));
    });
    return { controller, scroller, view };
  }

  // The true edge: an edge block that is not text keeps its bytes, and typing makes a paragraph
  // beside it (after front matter at the start). The outer editor keeps focus throughout.
  it.each([
    {
      what: "front matter",
      source: "---\ntitle: Testing\n---\n\nParagraph\n",
      edge: "start",
      typed: "---\ntitle: Testing\n---\n\nXParagraph\n",
    },
    {
      what: "an equation",
      source: "$$\nx^2\n$$\n\nParagraph\n",
      edge: "start",
      typed: "X\n\n$$\nx^2\n$$\n\nParagraph\n",
    },
    {
      what: "an equation",
      source: "Paragraph\n\n$$\nx^2\n$$\n",
      edge: "end",
      typed: "Paragraph\n\n$$\nx^2\n$$\n\nX\n",
    },
    {
      what: "a code block",
      source: "```text\nalpha\n```\n\nParagraph\n",
      edge: "start",
      typed: "X\n\n```text\nalpha\n```\n\nParagraph\n",
    },
    {
      what: "a code block",
      source: "Paragraph\n\n```text\nalpha\n```\n",
      edge: "end",
      typed: "Paragraph\n\n```text\nalpha\n```\n\nX\n",
    },
    {
      what: "a diagram",
      source: "Paragraph\n\n```mermaid\ngraph TD\n  A-->B\n```\n",
      edge: "end",
      typed: "Paragraph\n\n```mermaid\ngraph TD\n  A-->B\n```\n\nX\n",
    },
    {
      what: "a rule",
      source: "---\n\nParagraph\n",
      edge: "start",
      typed: "X\n\n---\n\nParagraph\n",
    },
    {
      what: "a rule",
      source: "Paragraph\n\n---\n",
      edge: "end",
      typed: "Paragraph\n\n---\n\nX\n",
    },
    {
      what: "only front matter",
      source: "---\ntitle: Testing\n---\n",
      edge: "start",
      typed: "---\ntitle: Testing\n---\n\nX\n",
    },
    {
      what: "only an equation",
      source: "$$\nx^2\n$$\n",
      edge: "start",
      typed: "X\n\n$$\nx^2\n$$\n",
    },
    {
      what: "only an equation",
      source: "$$\nx^2\n$$\n",
      edge: "end",
      typed: "$$\nx^2\n$$\n\nX\n",
    },
    {
      what: "only a code block",
      source: "```text\nalpha\n```\n",
      edge: "start",
      typed: "X\n\n```text\nalpha\n```\n",
    },
    {
      what: "only a code block",
      source: "```text\nalpha\n```\n",
      edge: "end",
      typed: "```text\nalpha\n```\n\nX\n",
    },
    {
      what: "front matter then an equation",
      source: "---\ntitle: Testing\n---\n\n$$\nx^2\n$$\n\nParagraph\n",
      edge: "start",
      typed: "---\ntitle: Testing\n---\n\nX\n\n$$\nx^2\n$$\n\nParagraph\n",
    },
    {
      what: "front matter then a code block",
      source: "---\ntitle: Testing\n---\n\n```text\nalpha\n```\n",
      edge: "start",
      typed: "---\ntitle: Testing\n---\n\nX\n\n```text\nalpha\n```\n",
    },
    {
      what: "a list",
      source: "- one\n- two\n\nParagraph\n",
      edge: "start",
      typed: "- Xone\n- two\n\nParagraph\n",
    },
    {
      what: "a list",
      source: "Paragraph\n\n- one\n- two\n",
      edge: "end",
      typed: "Paragraph\n\n- one\n- twoX\n",
    },
    {
      what: "paragraphs between an equation and a rule",
      source: "Intro\n\n$$\nx^2\n$$\n\nMiddle\n\n---\n",
      edge: "end",
      typed: "Intro\n\n$$\nx^2\n$$\n\nMiddle\n\n---\n\nX\n",
    },
  ] as const)(
    "keeps $what whole when moving to the $edge and typing there",
    async ({ source, edge, typed }) => {
      await using fixture = createFixture();
      const { controller, view } = await focused(fixture, source);
      await userEvent.keyboard(edgeKeys(edge));
      expect(view.state.selection).not.toBeInstanceOf(NodeSelection);
      expect(document.activeElement).toBe(view.dom);
      await userEvent.keyboard("X");
      await vi.waitFor(() => expect(controller.session.session.draftSource).toBe(typed));
    },
  );

  /** Forty lines: far taller than the 300px scroller. */
  const rows = (row: (index: number) => string) =>
    Array.from({ length: 40 }, (_, index) => row(index)).join("\n");
  const aligned = rows((index) => `x_{${index}} &= ${index} \\\\`);
  const equation = `$$\n\\begin{aligned}\n${aligned}\n\\end{aligned}\n$$`;
  const code = `\`\`\`text\n${rows((index) => `line ${index}`)}\n\`\`\``;
  /** Whether a lazy block shows its real presentation: typeset maths, a CodeMirror editor. */
  const materialized = (dom: HTMLElement) =>
    dom.hasAttribute("data-scient-markdown-math")
      ? dom.getAttribute("data-scient-markdown-math-validity") === "valid" &&
        dom.querySelector(".katex") !== null
      : !dom.hasAttribute("data-scient-markdown-code-stand-in") &&
        dom.querySelector(".cm-editor") !== null;
  /** Resolves once the layout after this call has been laid out and its observers have run. */
  const observedLayout = (element: Element) =>
    new Promise<void>((resolve) => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(element);
    });
  /** The last block's end and the gap cursor after it, inside the scroller. */
  function expectEndInView(view: EditorView, scroller: HTMLElement) {
    const last = view.state.doc.content.size - view.state.doc.lastChild!.nodeSize;
    const bottom = (view.nodeDOM(last) as HTMLElement).getBoundingClientRect().bottom;
    const gap = view.coordsAtPos(view.state.selection.head);
    const box = scroller.getBoundingClientRect();
    expect(view.state.selection).toBeInstanceOf(GapCursor);
    expect(bottom).toBeGreaterThan(box.top);
    expect(bottom).toBeLessThanOrEqual(box.bottom + 1);
    expect(gap.top).toBeGreaterThanOrEqual(box.top - 1);
    expect(gap.bottom).toBeLessThanOrEqual(box.bottom + 1);
  }
  // The block measures its lines or is typeset after the move, and grows: the gap cursor stays
  // in view through that, and typing then lands after the block.
  it.each([
    { what: "a tall equation", tail: equation },
    { what: "a tall code block", tail: code },
  ])("types after $what that ends the document, with its end in view", async ({ tail }) => {
    await using fixture = createFixture();
    const { controller, scroller, view } = await focused(fixture, `Paragraph\n\n${tail}\n`);
    await userEvent.keyboard(edgeKeys("end"));
    // The block may already have grown here, a moment before the view follows it.
    await vi.waitFor(() => expectEndInView(view, scroller));
    const last = view.state.doc.content.size - view.state.doc.lastChild!.nodeSize;
    await vi.waitFor(() => expect(materialized(view.nodeDOM(last) as HTMLElement)).toBe(true));
    await observedLayout(view.dom);
    await vi.waitFor(() => expectEndInView(view, scroller));
    await userEvent.keyboard("X");
    await vi.waitFor(() =>
      expect(controller.session.session.draftSource).toBe(`Paragraph\n\n${tail}\n\nX\n`),
    );
  });

  // The writer scrolling or clicking takes over at once: a block growing later moves nothing.
  it.each(["wheel", "pointerdown", "touchstart", "keydown"])(
    "leaves the scroll to the writer after %s, while a tall equation is typeset",
    async (input) => {
      await using fixture = createFixture();
      const { scroller, view } = await focused(fixture, `Paragraph\n\n${equation}\n`);
      await userEvent.keyboard(edgeKeys("end"));
      const gap = view.state.selection;
      scroller.dispatchEvent(new Event(input, { bubbles: true }));
      scroller.scrollTop = 0;
      const last = view.state.doc.content.size - view.state.doc.lastChild!.nodeSize;
      await vi.waitFor(() => expect(materialized(view.nodeDOM(last) as HTMLElement)).toBe(true));
      // Force a resize even if typesetting happened before the input.
      scroller.style.overflowAnchor = "none";
      view.dom.style.paddingTop = "120px";
      await observedLayout(view.dom);
      expect(scroller.scrollTop).toBe(0);
      expect(view.state.selection.eq(gap)).toBe(true);
    },
  );

  it("extends to the last text, not over an equation that ends the document", async () => {
    await using fixture = createFixture();
    const source = "Alpha\n\nBeta\n\n$$\nx^2\n$$\n";
    const { controller, view } = await focused(fixture, source, (view) =>
      TextSelection.atStart(view.state.doc),
    );
    await userEvent.keyboard(edgeKeys("end", true));
    expect(view.state.selection.toJSON()).toEqual({ type: "text", anchor: 1, head: 12 });
    await userEvent.keyboard("X");
    await vi.waitFor(() =>
      expect(controller.session.session.draftSource).toBe("X\n\n$$\nx^2\n$$\n"),
    );
  });

  it("extends to the first text, not over a code block that starts the document", async () => {
    await using fixture = createFixture();
    const source = "```text\nalpha\n```\n\nBeta\n\nGamma\n";
    const { controller, view } = await focused(fixture, source, (view) =>
      TextSelection.atEnd(view.state.doc),
    );
    await userEvent.keyboard(edgeKeys("start", true));
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    await userEvent.keyboard("X");
    await vi.waitFor(() =>
      expect(controller.session.session.draftSource).toBe("```text\nalpha\n```\n\nX\n"),
    );
  });

  it("extends a selection to the first text, keeping front matter", async () => {
    await using fixture = createFixture();
    const source = "---\nt: 1\n---\n\nFirst\n\nLast\n";
    const { controller } = await focused(fixture, source, (view) =>
      TextSelection.atEnd(view.state.doc),
    );
    await userEvent.keyboard(edgeKeys("start", true));
    await userEvent.keyboard("X");
    await vi.waitFor(() =>
      expect(controller.session.session.draftSource).toBe("---\nt: 1\n---\n\nX\n"),
    );
  });

  it("extends from a gap beside an equation without taking the equation", async () => {
    await using fixture = createFixture();
    const source = "Alpha\n\n$$\nx^2\n$$\n";
    const { controller, view } = await focused(
      fixture,
      source,
      (view) => new GapCursor(view.state.doc.resolve(view.state.doc.content.size)),
    );
    await userEvent.keyboard(edgeKeys("start", true));
    expect(view.state.selection.toJSON()).toEqual({ type: "text", anchor: 6, head: 1 });
    await userEvent.keyboard("X");
    await vi.waitFor(() =>
      expect(controller.session.session.draftSource).toBe("X\n\n$$\nx^2\n$$\n"),
    );
  });

  // From the gap a move leaves beside code, Shift extends through text only: never from the
  // code's hidden text. Toward the same edge there is no text to reach, so the gap stays.
  it.each([
    {
      what: "a leading code block",
      source: "```text\nalpha\n```\n\nSome text\n",
      edge: "start",
      extend: "end",
      typed: "```text\nalpha\n```\n\nX\n",
    },
    {
      what: "a trailing code block",
      source: "Some text\n\n```text\nalpha\n```\n",
      edge: "end",
      extend: "start",
      typed: "X\n\n```text\nalpha\n```\n",
    },
    {
      what: "two leading code blocks",
      source: "```text\nalpha\n```\n\n```text\nbeta\n```\n\nSome text\n",
      edge: "start",
      extend: "end",
      typed: "```text\nalpha\n```\n\n```text\nbeta\n```\n\nX\n",
    },
    {
      what: "front matter and a code block",
      source: "---\ntitle: Testing\n---\n\n```text\nalpha\n```\n\nSome text\n",
      edge: "start",
      extend: "end",
      typed: "---\ntitle: Testing\n---\n\n```text\nalpha\n```\n\nX\n",
    },
    {
      what: "a leading code block",
      source: "```text\nalpha\n```\n\nSome text\n",
      edge: "start",
      extend: "start",
      typed: "X\n\n```text\nalpha\n```\n\nSome text\n",
    },
    {
      what: "a trailing code block",
      source: "Some text\n\n```text\nalpha\n```\n",
      edge: "end",
      extend: "end",
      typed: "Some text\n\n```text\nalpha\n```\n\nX\n",
    },
  ] as const)(
    "keeps $what whole when extending from its gap toward the $extend",
    async ({ source, edge, extend, typed }) => {
      await using fixture = createFixture();
      const { controller, view } = await focused(fixture, source);
      await userEvent.keyboard(edgeKeys(edge));
      expect(view.state.selection).toBeInstanceOf(GapCursor);
      await userEvent.keyboard(edgeKeys(extend, true));
      expect(view.state.selection).toBeInstanceOf(edge === extend ? GapCursor : TextSelection);
      expect(document.activeElement).toBe(view.dom);
      await userEvent.keyboard("X");
      await vi.waitFor(() => expect(controller.session.session.draftSource).toBe(typed));
    },
  );
});

describe("refused rich edits", () => {
  /** A rich view holding an edit the source cannot express (a citation split across lines). */
  async function refused(fixture: Fixture, extra: Parameters<typeof createController>[2] = {}) {
    const source = "# Result [@smith]\n\nTail\n";
    const onWritebackRefusal = vi.fn();
    const onUserSourceChange = vi.fn();
    const controller = createController(fixture, source, {
      onWritebackRefusal,
      onUserSourceChange,
      ...extra,
    });
    const { view } = mountInScroller(fixture, controller);
    let citation = -1;
    view.state.doc.descendants((node, position) => {
      if (node.type.name === "citation") citation = position;
    });
    await act(() =>
      view.dispatch(view.state.tr.setNodeAttribute(citation, "source", "@smith\n@jones")),
    );
    expect(controller.session.pendingWriteback).not.toBeNull();
    return { controller, view, citation, source, onWritebackRefusal, onUserSourceChange };
  }

  it("takes back a held refused edit and shows the accepted text again", async () => {
    await using fixture = createFixture();
    const history = {
      undo: vi.fn(() => true),
      redo: vi.fn(() => true),
      canUndo: () => true,
      canRedo: () => false,
      subscribe: () => () => undefined,
    };
    const t = await refused(fixture, { history });
    await act(() => expect(t.controller.revertRefusedEdit()).toBe(true));
    expect(t.controller.session.pendingWriteback).toBeNull();
    expect(t.onWritebackRefusal).toHaveBeenLastCalledWith(null);
    expect(t.view.state).toBe(t.controller.session.state);
    expect(t.view.state.doc.nodeAt(t.citation)?.attrs.source).toBe("@smith");
    expect(t.controller.session.session.draftSource).toBe(t.source);
    expect(t.onUserSourceChange).not.toHaveBeenCalled();
    expect(history.undo).not.toHaveBeenCalled();
    // Nothing is held any more.
    expect(t.controller.revertRefusedEdit()).toBe(false);
  });
});

describe("external history routing", () => {
  function externalHistory() {
    let listener: (() => void) | null = null;
    const history = {
      undo: vi.fn(() => true),
      redo: vi.fn(() => true),
      canUndo: vi.fn(() => true),
      canRedo: vi.fn(() => false),
      subscribe: vi.fn((next: () => void) => {
        listener = next;
        return () => {
          listener = null;
        };
      }),
      notify: () => listener?.(),
      listening: () => listener !== null,
    } satisfies ScientMarkdownExternalHistory & { notify(): void; listening(): boolean };
    return history;
  }

  // React can build a controller and discard it without mounting it (StrictMode runs a state
  // initializer twice). Only a mounted controller listens, so a discarded one keeps no document.
  it("listens to the shared history only while mounted, once, and stops on destroy", async () => {
    await using fixture = createFixture();
    const history = externalHistory();
    const discarded = createController(fixture, "Alpha.\n", { history });
    expect(discarded.getSnapshot().canUndo).toBe(true);
    expect(history.subscribe).not.toHaveBeenCalled();

    const controller = createController(fixture, "Alpha.\n", { history });
    history.canUndo.mockReturnValue(false);
    const { view } = mountInScroller(fixture, controller);
    expect(history.subscribe).toHaveBeenCalledOnce();
    expect(controller.getSnapshot().canUndo).toBe(false);
    expect(controller.mount(view.dom.parentElement!)).toBe(view);
    expect(history.subscribe).toHaveBeenCalledOnce();

    const published = vi.fn();
    controller.subscribe(published);
    history.canRedo.mockReturnValue(true);
    history.notify();
    expect(published).toHaveBeenCalledOnce();
    expect(controller.getSnapshot().canRedo).toBe(true);

    controller.destroy();
    expect(history.listening()).toBe(false);
    mountInScroller(fixture, controller);
    expect(history.subscribe).toHaveBeenCalledTimes(2);
    expect(history.listening()).toBe(true);
    controller.destroy();
    expect(history.listening()).toBe(false);
  });

  it("routes keyboard and browser undo to the external history, with no ProseMirror history", async () => {
    await using fixture = createFixture();
    const history = externalHistory();
    const host = document.createElement("div");
    document.body.append(host);
    fixture.stack.defer(() => host.remove());
    const view = new EditorView(host, {
      state: EditorState.create({
        doc: scientMarkdownParser.parse("Alpha.\n"),
        plugins: [...buildScientMarkdownPlugins({ history })],
      }),
    });
    fixture.stack.defer(() => view.destroy());
    view.focus();
    view.dispatch(view.state.tr.insertText("x", 1));

    view.dom.dispatchEvent(
      new KeyboardEvent(
        "keydown",
        nativeShortcut({ key: "z", ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(history.undo).toHaveBeenCalledOnce();
    // ProseMirror kept no history of its own: the typed text is still there.
    expect(view.state.doc.textContent).toBe("xAlpha.");

    view.dom.dispatchEvent(
      new KeyboardEvent(
        "keydown",
        nativeShortcut({
          key: "z",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(history.redo).toHaveBeenCalledOnce();

    const input = new InputEvent("beforeinput", {
      inputType: "historyUndo",
      bubbles: true,
      cancelable: true,
    });
    view.dom.dispatchEvent(input);
    expect(history.undo).toHaveBeenCalledTimes(2);
    expect(input.defaultPrevented).toBe(true);
  });

  it("routes to the history of the plugins a state is reconfigured with", () => {
    const first = externalHistory();
    const second = externalHistory();
    const state = EditorState.create({
      doc: scientMarkdownParser.parse("Alpha.\n"),
      plugins: [...buildScientMarkdownPlugins({ history: first })],
    });
    expect(scientMarkdownExternalHistory(state)).toBe(first);
    // A held edit moved to a remounted view keeps its document and plugin states, under the new
    // view's plugins and history.
    const moved = state.reconfigure({
      plugins: [...buildScientMarkdownPlugins({ history: second })],
    });
    expect(moved.doc).toBe(state.doc);
    expect(scientMarkdownExternalHistory(moved)).toBe(second);
    expect(runScientMarkdownHistory("undo", moved, () => undefined)).toBe(true);
    expect(second.undo).toHaveBeenCalledOnce();
    expect(first.undo).not.toHaveBeenCalled();
  });

  it("keeps ProseMirror history when no external history is given", () => {
    const state = EditorState.create({
      doc: scientMarkdownParser.parse("Alpha.\n"),
      plugins: [...buildScientMarkdownPlugins()],
    });
    expect(
      state.plugins.some((plugin) =>
        (plugin as unknown as { key: string }).key.startsWith("history$"),
      ),
    ).toBe(true);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const PLOT: ScientMarkdownUploadedImage = { src: "assets/plot.png", alt: "Plot" };

/** Mounts a writable editor, starts one upload with the caret after "First", then hides it. */
function hiddenUpload(fixture: Fixture) {
  const upload = deferred<ScientMarkdownUploadedImage>();
  const onUserSourceChange = vi.fn();
  const onImageUploadFailure = vi.fn();
  const onImageUploadsChange = vi.fn();
  const controller = createController(fixture, "First paragraph.\n\nSecond paragraph.\n", {
    onUserSourceChange,
    onImageUploadFailure,
    onImageUploadsChange,
    uploadImage: () => upload.promise,
  });
  const { view } = mountInScroller(fixture, controller);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
  expect(controller.uploadImageFile(new File(["x"], "plot.png", { type: "image/png" }))).toBe(true);
  controller.setActive(false);
  // The other view's edits arrive while this one is hidden.
  const outside = (edit: (tr: ReturnType<typeof view.state.tr.insertText>) => void) => {
    const tr = view.state.tr;
    edit(tr);
    controller.applyTransaction(
      tr.setMeta(scientMarkdownTransactionOriginKey, "external").setMeta("addToHistory", false),
      "external",
    );
  };
  const placeholder = () => view.dom.querySelector("[data-scient-markdown-image-upload]");
  const source = () => controller.session.session.draftSource;
  return {
    controller,
    view,
    upload,
    outside,
    placeholder,
    source,
    onUserSourceChange,
    onImageUploadFailure,
    onImageUploadsChange,
  };
}

describe("image uploads across hiding", () => {
  it("inserts an upload that finished while hidden at its mapped place once shown", async () => {
    await using fixture = createFixture();
    const t = hiddenUpload(fixture);
    await act(() => t.outside((tr) => tr.insertText("Intro ", 1)));
    await act(() => t.outside((tr) => tr.insertText(" More.", tr.doc.content.size - 1)));
    // The writer's caret is in the second paragraph now.
    await act(() =>
      t.view.dispatch(
        t.view.state.tr.setSelection(
          TextSelection.create(t.view.state.doc, t.view.state.doc.content.size - 2),
        ),
      ),
    );
    const before = t.source();
    t.upload.resolve(PLOT);
    await act(() => t.upload.promise);
    // Hidden: nothing is inserted yet, and the placeholder waits.
    expect(t.source()).toBe(before);
    expect(t.placeholder()).not.toBeNull();
    expect(t.onImageUploadsChange).toHaveBeenLastCalledWith([
      { id: expect.any(String), fileName: "plot.png", ready: true },
    ]);

    await act(() => t.controller.setActive(true));
    expect(t.source()).toBe(
      "Intro First![Plot](assets/plot.png) paragraph.\n\nSecond paragraph. More.\n",
    );
    expect(t.placeholder()).toBeNull();
    expect(t.onImageUploadsChange).toHaveBeenLastCalledWith([]);
    // The writer's caret stayed where they put it.
    expect(t.view.state.selection.$from.parent.textContent).toBe("Second paragraph. More.");
    // Undo takes back the image only.
    await act(() => undo(t.view.state, t.view.dispatch));
    expect(t.source()).toBe("Intro First paragraph.\n\nSecond paragraph. More.\n");
    expect(t.onImageUploadFailure).not.toHaveBeenCalled();
  });

  it("removes the placeholder and reports a failure while hidden, editing nothing", async () => {
    await using fixture = createFixture();
    const t = hiddenUpload(fixture);
    await act(() => t.outside((tr) => tr.insertText(" More.", tr.doc.content.size - 1)));
    const before = t.source();
    const error = new Error("Disk full");
    t.upload.reject(error);
    await act(() => t.upload.promise.catch(() => undefined));
    expect(t.onImageUploadFailure).toHaveBeenCalledWith(error);
    expect(t.placeholder()).toBeNull();
    expect(t.onImageUploadsChange).toHaveBeenLastCalledWith([]);
    await act(() => t.controller.setActive(true));
    expect(t.source()).toBe(before);
    expect(t.onUserSourceChange).not.toHaveBeenCalled();
  });

  it("reports an upload whose place was deleted while hidden, so the host can insert it again", async () => {
    await using fixture = createFixture();
    const t = hiddenUpload(fixture);
    // The words around the placeholder are deleted (it sat after "First").
    await act(() => t.outside((tr) => tr.delete(1, 7)));
    t.upload.resolve(PLOT);
    await act(() => t.upload.promise);
    await act(() => t.controller.setActive(true));
    expect(t.view.state.doc.textContent).toBe("paragraph.Second paragraph.");
    expect(t.placeholder()).toBeNull();
    const lost = t.onImageUploadFailure.mock.calls[0]?.[0];
    expect(lost).toBeInstanceOf(ScientMarkdownImageUploadLostError);
    expect((lost as ScientMarkdownImageUploadLostError).uploaded).toEqual(PLOT);
    expect((lost as ScientMarkdownImageUploadLostError).fileName).toBe("plot.png");

    // The host's "Insert" action puts it at the writer's selection, as its own undo step.
    await act(() =>
      t.view.dispatch(t.view.state.tr.setSelection(TextSelection.create(t.view.state.doc, 19))),
    );
    expect(t.controller.insertUploadedImage(PLOT)).toBe(true);
    expect(t.source()).toBe("paragraph.\n\nSecond![Plot](assets/plot.png) paragraph.\n");
  });

  it("drops a cancelled upload's placeholder and ignores its later result", async () => {
    await using fixture = createFixture();
    const t = hiddenUpload(fixture);
    const [pending] = t.onImageUploadsChange.mock.lastCall![0] as ReadonlyArray<{ id: string }>;
    expect(t.controller.cancelImageUpload(pending!.id)).toBe(true);
    expect(t.placeholder()).toBeNull();
    t.upload.resolve(PLOT);
    await act(() => t.upload.promise);
    await act(() => t.controller.setActive(true));
    expect(t.source()).toBe("First paragraph.\n\nSecond paragraph.\n");
    expect(t.onImageUploadFailure).not.toHaveBeenCalled();
  });

  it("reports a finished upload still waiting when its hidden view closes", async () => {
    await using fixture = createFixture();
    const t = hiddenUpload(fixture);
    t.upload.resolve(PLOT);
    await act(() => t.upload.promise);
    t.controller.destroy();
    expect(t.onImageUploadFailure.mock.calls[0]?.[0]).toBeInstanceOf(
      ScientMarkdownImageUploadLostError,
    );
  });
});

function createFixture() {
  const stack = new AsyncDisposableStack();
  return {
    stack,
    async [Symbol.asyncDispose]() {
      await act(async () => {
        await stack.disposeAsync();
      });
    },
  };
}
type Fixture = ReturnType<typeof createFixture>;
