import "~/index.css";

// SCIENT-FORK:START — tab drag right to left.
import { DirectionProvider } from "@base-ui/react/direction-provider";
// SCIENT-FORK:END
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import type { RightPanelSurface } from "~/rightPanelStore";
import { act, render } from "../../test/render";
import { RightPanelTabs, type RightPanelTabsProps } from "./RightPanelTabs";
import { subscribePreviewAction } from "./preview/previewActionBus";

const navigateHistory = vi.hoisted(() => vi.fn());
const showContextMenu = vi.hoisted(() => vi.fn());
vi.mock("../navigationHistory", () => ({ canNavigateHistory: () => true, navigateHistory }));
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () => ({ contextMenu: { show: showContextMenu } }) as never,
}));

const SIDE_CHAT_TITLE = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة (v2)";
vi.mock(import("../state/threads"), async (original) => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const sideChatShellAtom = EffectAtom.make(() => ({
    title: SIDE_CHAT_TITLE,
    lineage: { sideChat: true },
    runtime: null,
  }));
  const emptyShellAtom = EffectAtom.make(null);
  return {
    ...(await original()),
    environmentThreadShells: {
      quietThreadShellAtom: (ref: { readonly threadId: string }) =>
        ref.threadId === "side-chat-1" ? sideChatShellAtom : emptyShellAtom,
    } as never,
  };
});

const BROWSER_SURFACE: RightPanelSurface = {
  id: "browser:tab-1",
  kind: "preview",
  resourceId: "tab-1",
};
const DIFF_SURFACE: RightPanelSurface = { id: "diff", kind: "diff" };

function panel(
  activeSurface: RightPanelSurface,
  surfaces: RightPanelSurface[] = [BROWSER_SURFACE, DIFF_SURFACE],
  overrides: Partial<RightPanelTabsProps> = {},
) {
  const noop = () => {};
  const props: RightPanelTabsProps = {
    mode: "inline",
    keybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: true,
      isWeb: true,
      isDesktop: false,
    }),
    surfaces,
    environmentId: EnvironmentId.make("environment-local"),
    activeSurfaceId: activeSurface.id,
    pendingSurfaceIds: new Set(),
    previewSessions: {},
    desktopByTabId: {},
    terminalLabelsById: new Map(),
    onActivate: noop,
    onCloseSurface: noop,
    onCloseSelectedSurfaces: noop,
    onCloseOtherSurfaces: noop,
    onCloseSurfacesToRight: noop,
    onCloseAllSurfaces: noop,
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: noop,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    // SCIENT-FORK:START — Scient's sources and Compute tabs.
    onAddSources: noop,
    onAddCompute: noop,
    // SCIENT-FORK:END
    onAddDevice: noop,
    browserAvailable: true,
    terminalAvailable: true,
    diffAvailable: true,
    filesAvailable: true,
    pullRequestAvailable: true,
    pullRequestsAvailable: true,
    // SCIENT-FORK:START — Scient's sources and Compute tabs.
    sourcesAvailable: true,
    computeAvailable: true,
    // SCIENT-FORK:END
    deviceAvailable: true,
    children: (
      <div data-testid="surface-content">
        {/* Stands in for ServerBrowserSurface, whose page canvas handles thumb buttons itself. */}
        <canvas data-testid="page-canvas" onMouseUp={(event) => event.preventDefault()} />
        <InputGroup>
          <InputGroupInput aria-label="Address" />
          <InputGroupAddon data-testid="address-addon" align="inline-end" />
        </InputGroup>
      </div>
    ),
  };
  return <RightPanelTabs {...props} {...overrides} />;
}

// Chromium focuses on an uncancelled mousedown and runs history back/forward on an
// uncancelled button 3/4 mouseup.
function releaseThumbButton(
  target: Element,
  button: 3 | 4,
): { focusMoved: boolean; routerMoved: boolean } {
  const focused = document.activeElement;
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button });
  const up = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button });
  target.dispatchEvent(down);
  target.dispatchEvent(up);
  return {
    focusMoved: !down.defaultPrevented || document.activeElement !== focused,
    routerMoved: !up.defaultPrevented,
  };
}

const STAYS_PUT = { focusMoved: false, routerMoved: false };

describe("right panel thumb buttons", () => {
  it("go back and forward in the active browser tab instead of the app router", async () => {
    const actions: string[] = [];
    using _subscription = { [Symbol.dispose]: subscribePreviewAction((a) => actions.push(a)) };
    await using screen = await render(panel(BROWSER_SURFACE));
    const tabStrip = screen.container.querySelector("[data-right-panel-tabbar]")!;
    const content = screen.getByTestId("surface-content").element();

    expect(releaseThumbButton(tabStrip, 3)).toEqual(STAYS_PUT);
    expect(releaseThumbButton(content, 4)).toEqual(STAYS_PUT);
    // The address addon focuses its input on press; a thumb press must leave focus alone.
    expect(releaseThumbButton(screen.getByTestId("address-addon").element(), 3)).toEqual(STAYS_PUT);
    expect(actions).toEqual(["back", "forward", "back"]);

    // The page canvas already went back in the tab; the panel must not go back a second time.
    releaseThumbButton(screen.getByTestId("page-canvas").element(), 3);
    expect(actions).toEqual(["back", "forward", "back"]);
  });
});

async function pressModT() {
  const event = new KeyboardEvent("keydown", {
    key: "t",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => {
    document.body.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("add surface launcher", () => {
  it("opens the surface the arrow keys moved to, also from an unavailable one", async () => {
    const onAddTerminal = vi.fn();
    const onAddFiles = vi.fn();
    await using screen = await render(
      panel(DIFF_SURFACE, [], {
        open: true,
        activeSurfaceId: null,
        children: null,
        browserAvailable: false,
        onAddTerminal,
        onAddFiles,
      }),
    );
    const launcher = screen.getByRole("group", { name: "Open a surface" });
    launcher.element().focus();
    // SCIENT-FORK:START — Collections precedes Browser in this launcher.
    await userEvent.keyboard("{Tab}");
    await expect.element(launcher.getByRole("button", { name: /^Collections/ })).toHaveFocus();
    // SCIENT-FORK:END
    await userEvent.keyboard("{Tab}");
    await expect.element(launcher.getByRole("button", { name: /^Browser/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(launcher.getByRole("button", { name: /^Terminal/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onAddTerminal).not.toHaveBeenCalled();
    expect(onAddFiles).toHaveBeenCalledTimes(1);
  });

  it("keeps menu focus and surface shortcuts working when Mod+T is pressed again while the Add menu is open", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const onAddFiles = vi.fn();
    await using _screen = await render(
      <RightPanelTabs
        {...(panel(DIFF_SURFACE).props as RightPanelTabsProps)}
        open
        surfaces={[]}
        activeSurfaceId={null}
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        onAddFiles={onAddFiles}
      >
        {null}
      </RightPanelTabs>,
    );

    expect(await pressModT()).toBe(true);
    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    await vi.waitFor(() => {
      expect(menu.element().contains(document.activeElement)).toBe(true);
    });

    expect(await pressModT()).toBe(true);
    await expect.element(menu).toBeVisible();
    await vi.waitFor(() => {
      expect(menu.element().contains(document.activeElement)).toBe(true);
    });

    await userEvent.keyboard("f");
    await vi.waitFor(() => {
      expect(onAddFiles).toHaveBeenCalledTimes(1);
    });
    await expect.element(menu).not.toBeInTheDocument();
  });
});

describe("preview file tab context menu", () => {
  it("offers Keep open on preview file tabs and omits it on kept file tabs", async () => {
    showContextMenu.mockReset();
    const previewFile: RightPanelSurface = {
      id: "file:src/preview.ts",
      kind: "file",
      relativePath: "src/preview.ts",
      revealLine: null,
      revealRequestId: 1,
      tabMode: "preview",
    };
    const keptFile: RightPanelSurface = {
      id: "file:src/kept.ts",
      kind: "file",
      relativePath: "src/kept.ts",
      revealLine: null,
      revealRequestId: 2,
    };
    const onKeepFile = vi.fn();
    await using screen = await render(
      <RightPanelTabs
        {...(panel(previewFile).props as RightPanelTabsProps)}
        surfaces={[previewFile, keptFile]}
        activeSurfaceId={previewFile.id}
        onKeepFile={onKeepFile}
      >
        {null}
      </RightPanelTabs>,
    );

    showContextMenu.mockResolvedValueOnce("keep-open");
    await act(async () => {
      screen
        .getByRole("button", { name: "preview.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(onKeepFile).toHaveBeenCalledWith("src/preview.ts");
    });
    const previewItems = showContextMenu.mock.calls[0]?.[0] as Array<{ id: string; label: string }>;
    expect(previewItems).toContainEqual({ id: "keep-open", label: "Keep open" });

    showContextMenu.mockResolvedValueOnce(null);
    await act(async () => {
      screen
        .getByRole("button", { name: "kept.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(showContextMenu).toHaveBeenCalledTimes(2);
    });
    const keptItems = showContextMenu.mock.calls[1]?.[0] as Array<{ id: string; label: string }>;
    expect(keptItems.some((item) => item.id === "keep-open")).toBe(false);
  });
});

describe("side chat tab", () => {
  it("lays a right-to-left title out right to left in its tooltip", async () => {
    const sideChat: RightPanelSurface = {
      id: "thread:side-chat-1",
      kind: "thread",
      threadId: ThreadId.make("side-chat-1"),
    };
    await using screen = await render(panel(sideChat, [sideChat, DIFF_SURFACE]));
    await screen.getByText(SIDE_CHAT_TITLE, { exact: true }).hover();
    await vi.waitFor(() => {
      expect(page.getByText(SIDE_CHAT_TITLE, { exact: true }).all()).toHaveLength(2);
    });
    const tooltipTitle = page.getByText(SIDE_CHAT_TITLE, { exact: true }).last();
    await expect.element(tooltipTitle).toBeVisible();
    expect(tooltipTitle.element().closest("button")).toBeNull();
    expect(tooltipTitle.element().getAttribute("dir")).toBe("rtl");
  });
});

// SCIENT-FORK:START — tab drag right to left; needs this file's panel helpers.
// Right to left the first tab is the rightmost one. Tabs a drag passes over slide right by the width
// of what is dragged plus the gap, into the place it left; tabs of unequal width show a wrong slide.
describe("tab drag, right to left", () => {
  async function renderRightToLeft(
    onMoveSurfaces: NonNullable<RightPanelTabsProps["onMoveSurfaces"]>,
  ) {
    // Keep all tabs visible. Scrolling to a tab mid-drag can slide it away before hover.
    await using fixture = new AsyncDisposableStack();
    const viewport = { width: innerWidth, height: innerHeight };
    fixture.defer(() => page.viewport(viewport.width, viewport.height));
    await page.viewport(1280, 800);
    const direction = document.documentElement.getAttribute("dir");
    fixture.defer(() => {
      if (direction === null) document.documentElement.removeAttribute("dir");
      else document.documentElement.dir = direction;
    });
    document.documentElement.dir = "rtl";
    const files: RightPanelSurface = { id: "files", kind: "files" };
    const linkedItems: RightPanelSurface = { id: "pull-requests", kind: "pull-requests" };
    const screen = fixture.use(
      await render(
        <DirectionProvider direction="rtl">
          <RightPanelTabs
            {...(panel(DIFF_SURFACE).props as RightPanelTabsProps)}
            surfaces={[DIFF_SURFACE, files, linkedItems]}
            onMoveSurfaces={onMoveSurfaces}
          >
            {null}
          </RightPanelTabs>
        </DirectionProvider>,
      ),
    );
    const tab = (name: string) => screen.getByRole("button", { name, exact: true });
    const box = (name: string) => tab(name).element().closest("[data-active-tab]")!;
    const rect = (name: string) => box(name).getBoundingClientRect();
    const restingRects = {
      diff: rect("Diff"),
      files: rect("Files"),
      linked: rect("Linked items"),
    };
    const resources = fixture.move();
    return {
      tab,
      restingRects,
      gap: restingRects.diff.left - restingRects.files.right,
      shiftOf: (name: string) => new DOMMatrix(getComputedStyle(box(name)).transform).m41,
      [Symbol.asyncDispose]: () => resources.disposeAsync(),
    };
  }

  async function drag(from: ReturnType<typeof page.getByRole>, to: typeof from, check: () => void) {
    await userEvent.hover(from);
    await commands.pointerDown();
    try {
      await userEvent.hover(from, { position: { x: 1, y: 5 } });
      await userEvent.hover(to, { force: true });
      await vi.waitFor(check);
    } finally {
      await commands.pointerUp();
    }
  }

  it("slides passed tabs right by the dragged tab's width", async () => {
    const onMoveSurfaces = vi.fn();
    await using strip = await renderRightToLeft(onMoveSurfaces);
    const { diff, files, linked } = strip.restingRects;
    expect(diff.left).toBeGreaterThan(files.left);
    expect(files.width).not.toBeCloseTo(diff.width, 0);
    expect(linked.width).not.toBeCloseTo(files.width, 0);

    await drag(strip.tab("Diff"), strip.tab("Linked items"), () => {
      expect(strip.shiftOf("Files")).toBeCloseTo(diff.width + strip.gap, 0);
      expect(strip.shiftOf("Linked items")).toBeCloseTo(diff.width + strip.gap, 0);
    });
    expect(onMoveSurfaces).toHaveBeenCalledExactlyOnceWith(["diff"], "pull-requests");
  });

  it("slides a passed tab right by the width of a dragged selection", async () => {
    const onMoveSurfaces = vi.fn();
    await using strip = await renderRightToLeft(onMoveSurfaces);
    const { diff, files } = strip.restingRects;
    await userEvent.click(strip.tab("Files"), { modifiers: ["Shift"] });
    await expect.element(strip.tab("Diff")).toHaveAttribute("aria-pressed", "true");

    await drag(strip.tab("Files"), strip.tab("Linked items"), () => {
      expect(strip.shiftOf("Linked items")).toBeCloseTo(diff.right - files.left + strip.gap, 0);
    });
    expect(onMoveSurfaces).toHaveBeenCalledExactlyOnceWith(["diff", "files"], "pull-requests");
  });
});

// The window's panel controls sit at its end edge, past the window buttons there (macOS keeps them
// on the left). The tab strip keeps the same room for the controls in both directions.
it("leaves room for the panel controls past the window buttons, right to left", async () => {
  const endPadding = async (direction: "ltr" | "rtl") => {
    document.documentElement.dir = direction;
    await using screen = await render(panel(DIFF_SURFACE));
    const strip = getComputedStyle(screen.container.querySelector("[data-right-panel-tabbar]")!);
    return parseFloat(direction === "rtl" ? strip.paddingLeft : strip.paddingRight);
  };
  const root = document.documentElement.style;
  root.setProperty("--workspace-controls-left", "90px");
  try {
    const leftToRight = await endPadding("ltr");
    const rightToLeft = await endPadding("rtl");
    // Left to right the controls stand 0.75rem from the edge; right to left, 90px.
    const inset = parseFloat(getComputedStyle(document.body).fontSize) * 0.75;
    expect(rightToLeft).toBeCloseTo(leftToRight - inset + 90, 0);
  } finally {
    root.removeProperty("--workspace-controls-left");
    document.documentElement.removeAttribute("dir");
  }
});
// SCIENT-FORK:END

// regression: #19079
it("closes the tab even when the pointer moves past the drag threshold", async () => {
  const onCloseSurface = vi.fn();
  const onMoveSurfaces = vi.fn();
  await using screen = await render(
    panel(BROWSER_SURFACE, undefined, { onCloseSurface, onMoveSurfaces }),
  );
  const close = screen.getByRole("button", { name: "Close Diff" }).element();
  const pointer = (type: string, clientX: number) =>
    close.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerType: "mouse",
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
      }),
    );
  await act(() => {
    pointer("pointerdown", 100);
    pointer("pointermove", 20);
    pointer("pointerup", 20);
    close.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(onMoveSurfaces).not.toHaveBeenCalled();
  expect(onCloseSurface).toHaveBeenCalledExactlyOnceWith(DIFF_SURFACE);
});

// regression: #67674
it("activates the tab when a stray move interrupts a press that never left it", async () => {
  const onActivate = vi.fn();
  const onMoveSurfaces = vi.fn();
  await using screen = await render(
    panel(BROWSER_SURFACE, undefined, { onActivate, onMoveSurfaces }),
  );
  const tab = screen.getByRole("button", { name: "Diff", exact: true }).element();
  const { x, y } = tab.getBoundingClientRect();
  const pointer = (type: string, clientX: number, clientY: number) =>
    tab.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerType: "mouse",
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
        clientY,
      }),
    );
  // macOS fullscreen on a secondary display reports one move offset by that display's position.
  await act(() => pointer("pointerdown", x + 5, y + 5));
  await act(() => pointer("pointermove", x + 245, y + 905));
  await act(() => {
    pointer("pointerup", x + 5, y + 5);
    tab.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(onMoveSurfaces).not.toHaveBeenCalled();
  expect(onActivate).toHaveBeenCalledOnce();
});

it("reorders the tab when the final move already reports the button released", async () => {
  const onMoveSurfaces = vi.fn();
  await using screen = await render(panel(BROWSER_SURFACE, undefined, { onMoveSurfaces }));
  const tab = screen.getByRole("button", { name: "Diff", exact: true }).element();
  const target = screen.getByRole("button", { name: "Browser", exact: true }).element();
  const { x, y } = tab.getBoundingClientRect();
  const end = target.getBoundingClientRect().x;
  const pointer = (type: string, clientX: number, buttons: number) =>
    act(() => {
      tab.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          pointerType: "mouse",
          buttons,
          clientX,
          clientY: y + 5,
        }),
      );
    });
  await pointer("pointerdown", x + 5, 1);
  await pointer("pointermove", x - 5, 1);
  await pointer("pointermove", x - 15, 1);
  await pointer("pointermove", end, 1);
  await pointer("pointermove", end, 0);
  await pointer("pointerup", end, 0);
  expect(onMoveSurfaces).toHaveBeenCalledExactlyOnceWith([DIFF_SURFACE.id], BROWSER_SURFACE.id);
});
