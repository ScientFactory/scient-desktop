import "./documentReaderControls.css";

import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render, render as _fixtureRender, type Screen } from "../../../test/render";

import { ReaderSearchField } from "./DocumentReaderControls";
import { FontControls } from "./FontControls";
import { InsertMenu, type InsertMenuAction, type InsertMenuLayout } from "./InsertMenu";

describe("ReaderSearchField", () => {
  // regression: a scanned PDF showed a standing banner over the page; its note now waits for a search.

  it("keeps the query editable beside match counts and recognition progress in a narrow reader", async () => {
    await using screen = await render(
      <div className="scient-document-controls" style={{ width: 120 }}>
        <div style={{ display: "flex" }}>
          <ReaderSearchField
            label="PDF"
            query="Verapamil"
            current={32}
            total={34}
            notFound={false}
            status={{ label: "Reading 12/40", description: "12 pages read" }}
            focusRequest={1}
            onQuery={vi.fn()}
            onNavigate={vi.fn()}
            onClear={vi.fn()}
          />
        </div>
      </div>,
      { router: false },
    );
    const input = screen.container.querySelector("input")!;
    expect(input.getBoundingClientRect().width).toBeGreaterThan(30);
    await screen.getByRole("textbox", { name: "Search PDF" }).fill("Calcium");
    const field = screen.container.querySelector(".scient-reader-search-box")!;
    for (const button of field.querySelectorAll("button")) {
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(
        field.getBoundingClientRect().right,
      );
    }
  });

  it("says why nothing was found only after Enter finds nothing", async () => {
    await using screen = await render(
      <ReaderSearchField
        label="Document"
        query="heart"
        current={0}
        total={0}
        notFound
        notFoundNote="This PDF's pages are images."
        focusRequest={1}
        onQuery={vi.fn()}
        onNavigate={vi.fn()}
        onClear={vi.fn()}
      />,
      { router: false },
    );
    const input = screen.container.querySelector("input")!;
    const note = () =>
      [...document.querySelectorAll('[role="status"]')].find(
        (element) => element.textContent === "This PDF's pages are images.",
      );
    expect(note()).toBeUndefined();
    await act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await vi.waitFor(() => expect(note()).toBeDefined());
    // Focus stays in the field, so typing goes on.
    expect(document.activeElement).toBe(input);
    await act(() => input.blur());
    await vi.waitFor(() => expect(note()).toBeUndefined());
  });
});

// The font list stays open after a choice, so another font can be tried.
describe("the font list", () => {
  it("stays open after a choice, so another font can be tried", async () => {
    const families: Array<string | null> = [];
    await using screen = await render(
      <FontControls
        family={null}
        size={12}
        disabled={false}
        onFamily={(family) => families.push(family)}
        onSize={() => {}}
        onStep={() => {}}
      />,
      { router: false },
    );
    await userEvent.click(screen.getByRole("button", { name: "Default font" }));
    const list = screen.getByRole("listbox", { name: "Font" });
    await expect.element(list).toBeVisible();
    await userEvent.click(screen.getByRole("option", { name: "Georgia" }));
    await expect.element(list).toBeVisible();
    await userEvent.click(screen.getByRole("option", { name: "Arial" }));
    expect(families).toEqual(["Georgia", "Arial"]);
    await expect.element(list).toBeVisible();
  });
});

// Checks the size field's preset list: it opens from the field itself and stays open after a choice.
describe("the size field's presets", () => {
  it("opens on a click in the field and stays open after a choice, so another can be tried", async () => {
    const sizes: Array<number | null> = [];
    await using screen = await render(
      <FontControls
        family={null}
        size={12}
        disabled={false}
        onFamily={() => {}}
        onSize={(size) => sizes.push(size)}
        onStep={() => {}}
      />,
      { router: false },
    );
    expect(screen.container.querySelector('[aria-label="Font size"]')).toBeNull();
    await userEvent.click(screen.getByRole("textbox", { name: "Font size in points" }));
    const list = screen.getByRole("listbox", { name: "Font size" });
    await expect.element(list).toBeVisible();
    const selected = list.element().querySelectorAll('[aria-selected="true"]');
    expect([...selected].map((option) => option.firstChild?.textContent)).toEqual(["12"]);
    await userEvent.click(screen.getByRole("option", { name: "18", exact: true }));
    await expect.element(list).toBeVisible();
    await userEvent.click(screen.getByRole("option", { name: "24", exact: true }));
    expect(sizes).toEqual([18, 24]);
    await expect.element(list).toBeVisible();
  });

  it("sends every button step to the per-run rule, even when the field shows one size", async () => {
    const sizes: Array<number | null> = [];
    const steps: number[] = [];
    await using screen = await render(
      <FontControls
        family={null}
        size={12}
        disabled={false}
        onFamily={() => {}}
        onSize={(size) => sizes.push(size)}
        onStep={(step) => steps.push(step)}
      />,
      { router: false },
    );
    await userEvent.click(screen.getByRole("button", { name: "Larger" }));
    await userEvent.click(screen.getByRole("button", { name: "Smaller" }));
    await userEvent.keyboard("{Shift>}");
    await userEvent.click(screen.getByRole("button", { name: "Larger" }));
    await userEvent.keyboard("{/Shift}");
    expect(steps).toEqual([1, -1, 10]);
    expect(sizes).toEqual([]);
  });
});

describe("the shared Insert menu", () => {
  const ran: string[] = [];
  const actions: readonly InsertMenuAction[] = [
    {
      id: "figure",
      label: "Figure",
      description: "An image with a caption",
      run: () => ran.push("figure"),
    },
    { id: "footnote", label: "Footnote", run: () => ran.push("footnote") },
    {
      id: "citation",
      label: "Citation",
      run: () => ran.push("citation"),
      disabledReason: "No bibliography.",
    },
  ];
  const layout: InsertMenuLayout = (item) => (
    <>
      {item("figure")}
      {item("footnote")}
      {item("citation")}
    </>
  );
  const items = () =>
    [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
      (item) => item.textContent?.trim() ?? "",
    );
  async function _setupFixture0(_fixture: _Fixture) {
    ran.length = 0;
    _fixture.host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, _fixture.host));
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _clearOwnedDOM(_fixture);
    vi.unstubAllGlobals();
  }

  async function open(_fixture: _Fixture) {
    await act(
      async () => await _fixture.root0.rerender(<InsertMenu actions={actions} layout={layout} />),
    );
    await act(async () =>
      _fixture.host.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')!.click(),
    );
  }

  it("shows the editor's arrangement, with no search field", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await open(_fixture);
    expect(items()).toEqual(["Figure", "Footnote", "Citation"]);
    expect(document.body.querySelector("input")).toBeNull();
  });

  it("runs an item, but never one that is unavailable", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await open(_fixture);
    const citation = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Citation",
    )!;
    await act(async () => citation.click());
    expect(ran).toEqual([]);
    const footnote = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Footnote",
    )!;
    await act(async () => footnote.click());
    await vi.waitFor(() => expect(ran).toEqual(["footnote"]));
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      _ownedDOM: [] as Node[],

      host: undefined! as HTMLDivElement,
      stack,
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

  function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
    _fixture._ownedDOM.push(node);
    _fixture.stack.defer(() => {
      node.parentNode?.removeChild(node);
    });
    return node;
  }
  function _clearOwnedDOM(_fixture: _Fixture) {
    for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
  }
});
