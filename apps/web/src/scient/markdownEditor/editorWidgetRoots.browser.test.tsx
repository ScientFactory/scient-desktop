import { useDirection } from "@base-ui/react/direction-provider";
import { mSource, setLocale, useLocale } from "gt-react";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { I18nProvider } from "~/i18n/I18nProvider";
import { PSEUDO_RTL_STORAGE_KEY } from "~/scient/bidi/interfaceDirection";
import "../../index.css";
import {
  createEditorWidgetRoot,
  editorWidgetCount,
  ScientMarkdownWidgetOutlet,
  type EditorWidgetRoot,
} from "./editorWidgetRoots";
import { createScientMathNodeView } from "./nodes/mathNodeView";
import { scientMarkdownSchema } from "./prosemirror/schema";
import { ScientMarkdownEditorView } from "./prosemirror/view";
import { ScientMarkdownDocument } from "./ScientMarkdownDocument";

const FORMULAS = 32;

/** Every write of `<html lang>` or `<html dir>`, including writes of the value already there. */
function watchDocumentElement() {
  const records: Array<string | null> = [];
  const observer = new MutationObserver((list) => {
    for (const record of list) records.push(record.attributeName);
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["lang", "dir"],
  });
  return {
    take(): Array<string | null> {
      for (const record of observer.takeRecords()) records.push(record.attributeName);
      return records.splice(0);
    },
    [Symbol.dispose]: () => observer.disconnect(),
  };
}

function restoreDocument(): Disposable {
  const lang = document.documentElement.getAttribute("lang");
  const dir = document.documentElement.getAttribute("dir");
  return {
    [Symbol.dispose]() {
      localStorage.removeItem(PSEUDO_RTL_STORAGE_KEY);
      if (lang === null) document.documentElement.removeAttribute("lang");
      else document.documentElement.setAttribute("lang", lang);
      if (dir === null) document.documentElement.removeAttribute("dir");
      else document.documentElement.setAttribute("dir", dir);
    },
  };
}

/** React's errors and warnings, for tests that expect none. */
function watchConsoleErrors() {
  const error = vi.spyOn(console, "error");
  return {
    messages: () => error.mock.calls.map((call) => String(call[0]).slice(0, 160)),
    [Symbol.dispose]: () => error.mockRestore(),
  };
}

function newScope(): HTMLElement & Disposable {
  const scope = document.body.appendChild(document.createElement("div"));
  return Object.assign(scope, { [Symbol.dispose]: () => scope.remove() });
}

function documentController(source: string): ScientMarkdownEditorView & Disposable {
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "sha256:widgets",
    mode: "write",
    ariaLabel: "Widgets",
    onUserSourceChange: vi.fn(),
  });
  return Object.assign(controller, { [Symbol.dispose]: () => controller.destroy() });
}

/** Set right before the final unmount: StrictMode's replayed cleanup must not destroy it. */
const finalUnmount = { current: false };

/**
 * The editor as the app mounts it: the real document component, in StrictMode. Its owner
 * destroys the controller in an effect cleanup, inside React's commit, as a notebook cell does.
 */
function App({
  controller,
  mode = "write",
}: {
  readonly controller: ScientMarkdownEditorView | null;
  readonly mode?: "read" | "write";
}) {
  return (
    <StrictMode>
      <I18nProvider>
        {controller ? <Owner controller={controller} mode={mode} /> : null}
      </I18nProvider>
    </StrictMode>
  );
}

function Owner({
  controller,
  mode,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly mode: "read" | "write";
}) {
  useEffect(
    () => () => {
      if (finalUnmount.current) controller.destroy();
    },
    [controller],
  );
  return <ScientMarkdownDocument controller={controller} mode={mode} />;
}

function documentHost(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(".scient-markdown-document-host")!;
}

/** A ProseMirror editor with formula node views and no outlet: a root per widget, as before. */
function StandaloneFormulaEditor() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const doc = scientMarkdownSchema.nodes.doc!.create(
      null,
      scientMarkdownSchema.nodes.paragraph!.create(
        null,
        Array.from({ length: FORMULAS }, (_, index) =>
          scientMarkdownSchema.nodes.inline_math!.create({
            delimiter: "$",
            display: false,
            tex: `x_{${index}}`,
          }),
        ),
      ),
    );
    const view = new EditorView(hostRef.current!, {
      state: EditorState.create({ doc }),
      nodeViews: {
        inline_math: (node, nodeView, getPos) =>
          createScientMathNodeView(node, nodeView, getPos, () => mSource),
      },
    });
    return () => view.destroy();
  }, []);
  return <div ref={hostRef} data-testid="standalone-host" />;
}

describe("editor widget roots", () => {
  it("renders every kind of widget in ScientMarkdownDocument without writing to <html>", async () => {
    using _document = restoreDocument();
    await setLocale("en");
    const formulas = Array.from({ length: FORMULAS }, (_, index) => `$x_{${index}}^2$`).join(" ");
    const source = [
      "# Widgets",
      "",
      formulas,
      "",
      "$$\nb^2\n$$",
      "",
      "```ts\nconst answer = 42;\n```",
      "",
      "```mermaid\nflowchart LR\n  A --> B\n```",
      "",
      "![Diagram](missing.png)",
      "",
      "<div>raw block</div>",
      "",
    ].join("\n");
    using controller = documentController(source);
    await using screen = await render(<App controller={null} />, { locale: false });
    using html = watchDocumentElement();
    using errors = watchConsoleErrors();

    await screen.rerender(<App controller={controller} />);
    const host = documentHost(screen.container);
    await expect.poll(() => host.querySelectorAll(".katex").length).toBe(FORMULAS + 1);
    const toolbars = '[role="toolbar"][aria-label="Code block actions"]';
    // The ts and mermaid code blocks, and the raw block.
    await expect.poll(() => host.querySelectorAll(toolbars).length).toBe(3);
    await expect
      .poll(() => host.querySelector(".scient-markdown-image-chrome")?.childElementCount ?? 0)
      .toBeGreaterThan(0);
    await expect
      .poll(() => host.querySelector(".scient-markdown-editable-rich-fence") !== null)
      .toBe(true);
    // Every widget renders through the outlet, none in a root of its own.
    expect(editorWidgetCount(host)).toBe(
      host.querySelectorAll("[data-scient-markdown-widget-root]").length,
    );
    expect(html.take()).toEqual([]);

    await screen.rerender(<App controller={controller} mode="read" />);
    await screen.rerender(<App controller={controller} mode="write" />);
    await act(() => controller.replaceUserSource(source.replace("x_{0}", "y_{0}")));
    await expect.poll(() => host.textContent).toContain("y");
    expect(html.take()).toEqual([]);

    // Teardown inside React's commit: no React warning per widget.
    finalUnmount.current = true;
    using _final = { [Symbol.dispose]: () => (finalUnmount.current = false) };
    await screen.rerender(<App controller={null} />);
    await expect.poll(() => editorWidgetCount(host)).toBe(0);
    expect(html.take()).toEqual([]);
    expect(errors.messages()).toEqual([]);
  });

  it("detects the writes a root per formula makes, outside an outlet", async () => {
    using _document = restoreDocument();
    await setLocale("en");
    await using screen = await render(<App controller={null} />, { locale: false });
    using html = watchDocumentElement();
    await screen.rerender(
      <I18nProvider>
        <StandaloneFormulaEditor />
      </I18nProvider>,
    );
    const host = screen.container.querySelector('[data-testid="standalone-host"]')!;
    await expect.poll(() => host.querySelectorAll(".katex").length).toBe(FORMULAS);
    // GT's `<html lang dir>` and the interface direction's `dir`, for each formula's provider.
    expect(html.take().length).toBeGreaterThanOrEqual(2 * FORMULAS);
  });

  it("opens the Mermaid source with focus and hands it back when the fence becomes plain", async () => {
    await setLocale("en");
    const mermaid = "```mermaid\nflowchart LR\n  A --> B\n```";
    const source = `# Diagram\n\n${mermaid}\n`;
    using controller = documentController(source);
    using errors = watchConsoleErrors();
    await using screen = await render(<App controller={controller} />, { locale: false });
    const host = documentHost(screen.container);
    await expect
      .poll(() => host.querySelector(".scient-markdown-editable-rich-fence") !== null)
      .toBe(true);

    await screen.getByRole("button", { name: "More diagram actions" }).click();
    // The menu renders in a portal of its own, outside the test container.
    await page.getByRole("menuitem", { name: "Edit source" }).click();
    await expect.poll(() => host.querySelector(".is-inline-rich-source") !== null).toBe(true);
    await expect
      .poll(() => document.activeElement?.closest(".scient-markdown-code-editor") ?? null)
      .toBe(host.querySelector(".scient-markdown-code-editor"));

    // The fence stops being rich: its widget unmounts and its cleanup hands the source editor
    // back at once, before the node view writes the plain code into the rendered element.
    await act(() => controller.replaceUserSource(source.replace(mermaid, "```text\nplain\n```")));
    await expect.poll(() => host.querySelector("[data-scient-markdown-rich-fence]")).toBeNull();
    const plain = host.querySelector<HTMLElement>(".scient-markdown-code-block")!;
    const editorHost = plain.querySelector<HTMLElement>(".scient-markdown-code-editor")!;
    expect(editorHost.parentElement).toBe(plain);
    expect(editorHost.hidden).toBe(false);
    expect(editorHost.classList.contains("is-inline-rich-source")).toBe(false);
    expect(errors.messages()).toEqual([]);
  });

  it("follows the app's locale and direction, and only the app writes them on a change", async () => {
    using _document = restoreDocument();
    await setLocale("en");
    using scope = newScope();
    function Probe() {
      return <output>{`${useLocale()} ${useDirection()}`}</output>;
    }
    await using screen = await render(
      <I18nProvider>
        <ScientMarkdownWidgetOutlet scopeRef={{ current: scope }} />
      </I18nProvider>,
      { locale: false },
    );
    using html = watchDocumentElement();

    // What the app alone writes for a change of locale, with no widget mounted.
    await act(() => setLocale("he"));
    await expect.poll(() => document.documentElement.dir).toBe("rtl");
    await act(() => setLocale("en"));
    await expect.poll(() => document.documentElement.dir).toBe("ltr");
    const appWrites = html.take();
    expect(appWrites.length).toBeGreaterThan(0);

    const containers = Array.from({ length: FORMULAS }, () =>
      scope.appendChild(document.createElement("span")),
    );
    const roots = containers.map((container) => createEditorWidgetRoot(scope, container));
    await act(() => {
      for (const root of roots) root.render(<Probe />);
    });
    expect(editorWidgetCount(scope)).toBe(FORMULAS);
    expect(new Set(containers.map((container) => container.textContent))).toEqual(
      new Set(["en ltr"]),
    );
    expect(html.take()).toEqual([]);

    await act(() => setLocale("he"));
    await expect.poll(() => containers[0]!.textContent).toBe("he rtl");
    expect(new Set(containers.map((container) => container.textContent))).toEqual(
      new Set(["he rtl"]),
    );
    await act(() => setLocale("en"));
    await expect.poll(() => containers[0]!.textContent).toBe("en ltr");
    expect(html.take()).toEqual(appWrites);

    for (const root of roots) root.unmount();
    expect(scope.textContent).toBe("");
    expect(editorWidgetCount(scope)).toBe(0);
    await screen.unmount();
    expect(html.take()).toEqual([]);
  });

  it("gives widgets the development pseudo-locale's direction from the app", async () => {
    using _document = restoreDocument();
    await setLocale("en");
    localStorage.setItem(PSEUDO_RTL_STORAGE_KEY, "1");
    using scope = newScope();
    await using _screen = await render(
      <I18nProvider>
        <ScientMarkdownWidgetOutlet scopeRef={{ current: scope }} />
      </I18nProvider>,
      { locale: false },
    );
    const container = scope.appendChild(document.createElement("span"));
    const root = createEditorWidgetRoot(scope, container);
    function Probe() {
      return <output>{useDirection()}</output>;
    }
    await act(() => root.render(<Probe />));
    expect(container.textContent).toBe("rtl");
    root.unmount();
  });

  it("unmounts like a root: content and cleanups go at once, and a failure stays in its widget", async () => {
    await setLocale("en");
    using scope = newScope();
    await using _screen = await render(
      <I18nProvider>
        <ScientMarkdownWidgetOutlet scopeRef={{ current: scope }} />
      </I18nProvider>,
      { locale: false },
    );

    const cleanups: string[] = [];
    function Widget({ name }: { readonly name: string }) {
      useLayoutEffect(() => () => void cleanups.push(name), [name]);
      return <b>{name}</b>;
    }
    function Broken(): never {
      throw new Error("widget failed");
    }

    const container = scope.appendChild(document.createElement("span"));
    container.textContent = "stand-in";
    const root = createEditorWidgetRoot(scope, container);
    const brokenContainer = scope.appendChild(document.createElement("span"));
    const broken = createEditorWidgetRoot(scope, brokenContainer);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    using _console = { [Symbol.dispose]: () => consoleError.mockRestore() };
    await act(() => {
      root.render(<Widget name="first" />);
      broken.render(<Broken />);
    });
    // The new root replaced the stand-in, and the broken sibling did not take it down.
    expect(container.textContent).toBe("first");
    expect(brokenContainer.textContent).toBe("");

    await act(() => root.render(<Widget name="second" />));
    expect(container.textContent).toBe("second");
    expect(cleanups).toEqual(["first"]);

    // Outside React's work, as from a ProseMirror transaction, unmount is synchronous.
    root.unmount();
    expect(container.innerHTML).toBe("");
    expect(cleanups).toEqual(["first", "second"]);
    expect(() => root.render(<Widget name="third" />)).toThrow();
    broken.unmount();
    expect(editorWidgetCount(scope)).toBe(0);
  });

  it("releases a widget from inside React's commit without a DOM error", async () => {
    await setLocale("en");
    using scope = newScope();
    const scopeRef = { current: scope };
    const released = scope.appendChild(document.createElement("span"));
    const sibling = scope.appendChild(document.createElement("span"));
    let releasedRoot: EditorWidgetRoot | null = null;
    const cleanups: string[] = [];
    function Widget({ name }: { readonly name: string }) {
      useLayoutEffect(() => () => void cleanups.push(name), [name]);
      return <i>{name}</i>;
    }
    // A ProseMirror update run from a React effect: React defers the unmount it cannot flush,
    // and the node view puts its stand-in into the container at once.
    function Release() {
      useLayoutEffect(() => {
        releasedRoot!.unmount();
        released.replaceChildren(document.createTextNode("stand-in"));
      }, []);
      return null;
    }
    await using screen = await render(
      <I18nProvider>
        <ScientMarkdownWidgetOutlet scopeRef={scopeRef} />
      </I18nProvider>,
      { locale: false },
    );
    // Created once the outlet has registered its scope, as node views are.
    releasedRoot = createEditorWidgetRoot(scope, released);
    const siblingRoot = createEditorWidgetRoot(scope, sibling);
    await act(() => {
      releasedRoot!.render(<Widget name="typeset" />);
      siblingRoot.render(<Widget name="sibling" />);
    });
    expect(released.textContent).toBe("typeset");
    expect(editorWidgetCount(scope)).toBe(2);

    using errors = watchConsoleErrors();
    await screen.rerender(
      <I18nProvider>
        <ScientMarkdownWidgetOutlet scopeRef={scopeRef} />
        <Release />
      </I18nProvider>,
    );
    expect(released.textContent).toBe("stand-in");
    expect(cleanups).toEqual(["typeset"]);
    expect(editorWidgetCount(scope)).toBe(1);
    // React's own notice that it could not flush inside its commit; no DOM error.
    expect(errors.messages()).toEqual([
      expect.stringContaining("flushSync was called from inside"),
    ]);
    await act(() => siblingRoot.render(<Widget name="still here" />));
    expect(sibling.textContent).toBe("still here");
    siblingRoot.unmount();
    expect(editorWidgetCount(scope)).toBe(0);
  });

  it("shows an editor's widgets again when its outlet remounts", async () => {
    await setLocale("en");
    using scope = newScope();
    const scopeRef = { current: scope };
    function Host() {
      const [generation, setGeneration] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setGeneration(generation + 1)}>
            remount
          </button>
          <ScientMarkdownWidgetOutlet key={generation} scopeRef={scopeRef} />
        </>
      );
    }
    await using screen = await render(
      <I18nProvider>
        <Host />
      </I18nProvider>,
      { locale: false },
    );
    const container = scope.appendChild(document.createElement("span"));
    const root = createEditorWidgetRoot(scope, container);
    await act(() => root.render(<i>kept</i>));
    expect(container.textContent).toBe("kept");
    await screen.getByRole("button").click();
    await expect.poll(() => container.textContent).toBe("kept");
    root.unmount();
    expect(container.textContent).toBe("");
    expect(editorWidgetCount(scope)).toBe(0);
  });
});
