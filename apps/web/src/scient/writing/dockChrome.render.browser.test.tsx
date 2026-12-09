import "../../index.css";

import { render as _fixtureRender, type Screen, act } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";

import { DockCommandItem as MenuItem, DockOverflowRow } from "./dockChrome";

describe("DockOverflowRow", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    while (_fixture.root0.length > 0) {
      const root = _fixture.root0.pop();
      if (root) await act(async () => await root.unmount());
    }
    _clearOwnedDOM(_fixture);
    vi.restoreAllMocks();
  }

  it("opens grouped actions after narrow-width overflow without losing menu context", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const host = document.createElement("div");
    nativeDockLayout(_fixture, host, 120, 80, 80, 50);
    document.body.append(_ownDOM(_fixture, host));
    const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
    _fixture.root0.push(root);
    const actions = {
      undo: vi.fn(),
      heading: vi.fn(),
      table: vi.fn(),
    };

    await act(
      async () =>
        await root.rerender(
          <DockOverflowRow
            label="Document actions"
            expanded
            onExpandedChange={vi.fn()}
            groups={[
              {
                id: "history",
                priority: 30,
                estimatedWidth: 80,
                bar: <button type="button">Undo</button>,
                overflowLabel: "History",
                overflow: <MenuItem onClick={actions.undo}>Undo</MenuItem>,
              },
              {
                id: "style",
                priority: 20,
                estimatedWidth: 80,
                bar: <button type="button">Heading</button>,
                overflowLabel: "Style",
                overflow: <MenuItem onClick={actions.heading}>Heading</MenuItem>,
              },
              {
                id: "insert",
                priority: 10,
                estimatedWidth: 80,
                bar: <button type="button">Table</button>,
                overflowLabel: "Insert",
                overflow: <MenuItem onClick={actions.table}>Table</MenuItem>,
              },
            ]}
          />,
        ),
    );

    for (const [label, action] of Object.entries(actions)) {
      const trigger = host.querySelector<HTMLButtonElement>("[aria-label='More actions']");
      expect(trigger).not.toBeNull();
      await act(() => trigger!.click());

      const groupLabels = Array.from(
        document.body.querySelectorAll("[data-slot='menu-label']"),
        (node) => node.textContent?.trim(),
      );
      expect(groupLabels).toHaveLength(3);
      expect(groupLabels).toEqual(expect.arrayContaining(["History", "Style", "Insert"]));
      const item = Array.from(
        document.body.querySelectorAll<HTMLElement>("[data-slot='menu-item']"),
      ).find((candidate) => candidate.textContent?.toLocaleLowerCase() === label);
      expect(item).not.toBeNull();
      await act(() => item!.click());
      expect(action).toHaveBeenCalledOnce();
    }
    await expect
      .poll(() =>
        Array.from(document.body.querySelectorAll("[data-slot='menu-label']"), (node) =>
          node.textContent?.trim(),
        ),
      )
      .toEqual([]);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],

    stack,
    cleanup,
    root0: [] as Screen[],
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

function nativeDockLayout(
  _fixture: _Fixture,
  host: HTMLElement,
  width: number,
  expanded: number,
  compact: number,
  reserved: number,
) {
  host.dataset.nativeDockFixture = "true";
  host.style.width = width + "px";
  host.style.setProperty("--native-dock-expanded", expanded + "px");
  host.style.setProperty("--native-dock-compact", compact + "px");
  host.style.setProperty("--native-dock-reserved", reserved + "px");
  const scope = "[data-native-dock-fixture]";
  const style = document.createElement("style");
  style.textContent =
    scope +
    " [data-dock-group]{width:var(--native-dock-expanded);flex-shrink:0}" +
    scope +
    " [data-dock-compact-labels] [data-dock-group]{width:var(--native-dock-compact)}" +
    scope +
    " [data-dock-reserved]{width:var(--native-dock-reserved);flex-shrink:0}";
  document.body.append(_ownDOM(_fixture, style));
}
