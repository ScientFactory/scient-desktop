// Top-band controls keep clear of the window's own buttons, on whichever edge the system draws them.
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { removeLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { syncDocumentWindowControlsOverlayClass } from "~/lib/windowControlsOverlay";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

/** Width macOS's buttons take with their margin, as the overlay reports it. */
const BUTTONS_WIDTH = 92;

/** Stands in for Electron's overlay: buttons on one physical edge, the rest of the band free. */
function stubOverlay(side: "left" | "right"): () => void {
  const overlay = {
    visible: true,
    getTitlebarAreaRect: () =>
      new DOMRect(side === "left" ? BUTTONS_WIDTH : 0, 0, window.innerWidth - BUTTONS_WIDTH, 52),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(navigator, "windowControlsOverlay", { value: overlay, configurable: true });
  // The test browser has no overlay, so env(titlebar-area-*) is empty: give the width it would give.
  const root = document.documentElement;
  root.style.setProperty(`--workspace-native-controls-${side}`, `${BUTTONS_WIDTH}px`);
  const stopSync = syncDocumentWindowControlsOverlayClass();
  return () => {
    stopSync();
    root.style.removeProperty(`--workspace-native-controls-${side}`);
    Reflect.deleteProperty(navigator, "windowControlsOverlay");
    delete root.dataset.windowControlsSide;
    root.classList.remove("wco");
  };
}

/** Visible controls of the top band that sit under the buttons' edge. */
function controlsUnderButtons(side: "left" | "right"): string[] {
  const from = side === "left" ? 0 : window.innerWidth - BUTTONS_WIDTH;
  const to = side === "left" ? BUTTONS_WIDTH : window.innerWidth;
  return [...document.querySelectorAll<HTMLElement>("button, a[href], [role=tab]")]
    .filter((el) => {
      const box = el.getBoundingClientRect();
      if (box.width < 3 || box.top > 40 || box.bottom < 8) return false;
      const hit = document.elementFromPoint(
        (Math.max(box.left, 0) + Math.min(box.right, window.innerWidth)) / 2,
        box.top + box.height / 2,
      );
      // The element itself must be drawn there, not just a container that holds it.
      if (!hit || !(el === hit || el.contains(hit))) return false;
      return box.left < to && box.right > from;
    })
    .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName);
}

async function renderAt(path: string) {
  const thread = threadWithHistory("thread-window-controls", 1);
  const environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const route = path === "thread" ? `/${ENVIRONMENT_ID}/${thread.id}` : path;
  const router = getRouter(createMemoryHistory({ initialEntries: [route] }));
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  return { environment, app, thread };
}

/** Sets the page's reading direction for one test. */
function readingDirection(dir: "ltr" | "rtl"): Disposable {
  document.documentElement.dir = dir;
  return { [Symbol.dispose]: () => void (document.documentElement.dir = "") };
}

// Hebrew on a Mac: buttons on the left, the end edge. English on Windows: buttons on the right, the end edge.
// English on a Mac: buttons on the left, the start edge, where the sidebar toggle sits.
// Hebrew on Windows: buttons on the right, the start edge.
it.each([
  ["ltr", "left", "thread", "Toggle right panel"],
  ["ltr", "left", "/recordings", "Add recording"],
  ["rtl", "left", "thread", "Toggle right panel"],
  ["rtl", "left", "/recordings", "Add recording"],
  ["ltr", "right", "thread", "Toggle right panel"],
  ["ltr", "right", "/recordings", "Add recording"],
  ["rtl", "right", "thread", "Toggle right panel"],
  ["rtl", "right", "/recordings", "Add recording"],
] as const)(
  "keeps the %s page's top band clear of %s window buttons (%s)",
  async (dir, side, path, landmark) => {
    await page.viewport(930, 800);
    using _direction = readingDirection(dir);
    using _overlay = { [Symbol.dispose]: stubOverlay(side) };
    const { environment, app } = await renderAt(path);
    using _environment = environment;
    await using _app = app;
    document.documentElement.dir = dir;
    await expect.element(page.getByRole("button", { name: landmark, exact: true })).toBeVisible();
    await vi.waitFor(() => expect(controlsUnderButtons(side)).toEqual([]));
  },
);

it.each([
  [400, "ltr", "left", 52],
  [400, "rtl", "right", 52],
  [400, "ltr", null, 0],
  [930, "ltr", "left", 0],
  [930, "ltr", "right", 52],
] as const)(
  "places the workspace sheet at %ipx (%s, %s controls) with a %ipx inset",
  async (width, dir, side, inset) => {
    await page.viewport(width, 800);
    using _direction = readingDirection(dir);
    using _overlay = side && { [Symbol.dispose]: stubOverlay(side) };
    const { environment, app, thread } = await renderAt("thread");
    using _environment = environment;
    const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    using _panel = { [Symbol.dispose]: () => useRightPanelStore.getState().removeThread(ref) };
    await using _app = app;
    document.documentElement.dir = dir;
    const toggle = page.getByRole("button", { name: "Toggle main sidebar", exact: true });
    await expect.element(toggle).toBeVisible();
    const button = toggle.element().getBoundingClientRect();
    await act(() => useRightPanelStore.getState().openFile(ref, "Survey.pdf"));
    const sheet = page.getByRole("dialog", { name: "Workspace panel" });
    await expect.element(sheet).toBeVisible();
    const tab = sheet.element().querySelector("[data-active-tab='true']")!;
    expect(tab).toBeVisible();
    expect(tab).toHaveTextContent("Survey.pdf");
    const panel = sheet.element().getBoundingClientRect();
    expect(panel.top).toBe(inset);
    expect(panel.bottom).toBe(window.innerHeight);
    if (inset) expect(tab.getBoundingClientRect().top).toBeGreaterThanOrEqual(button.bottom);
  },
);

it.each([
  [400, "ltr"],
  [720, "ltr"],
  [400, "rtl"],
  [930, "ltr"],
  [930, "rtl"],
] as const)(
  "keeps the thread breadcrumb clear of the sidebar toggle at %ipx (%s)",
  async (width, dir) => {
    await page.viewport(width, 800);
    using _direction = readingDirection(dir);
    using _overlay = { [Symbol.dispose]: stubOverlay(dir === "ltr" ? "left" : "right") };
    // At desktop widths the collapsed icon rail takes part of the titlebar inset.
    const sidebarKey = "chat_thread_sidebar_open";
    if (width === 930) setLocalStorageItem(sidebarKey, false, Schema.Boolean);
    using _sidebar = { [Symbol.dispose]: () => removeLocalStorageItem(sidebarKey) };
    const { environment, app } = await renderAt("thread");
    using _environment = environment;
    await using _app = app;
    document.documentElement.dir = dir;
    const toggle = page.getByRole("button", { name: "Toggle main sidebar", exact: true });
    const breadcrumb = page.getByRole("navigation", { name: "Thread breadcrumb" });
    await expect.element(toggle).toBeVisible();
    await expect.element(breadcrumb).toBeVisible();
    if (width === 930)
      expect(document.querySelector("[data-sidebar-nav-rail-collapsed]")).toBeVisible();
    const button = toggle.element().getBoundingClientRect();
    const title = breadcrumb.element().getBoundingClientRect();
    if (dir === "ltr") expect(title.left).toBeGreaterThanOrEqual(button.right);
    else expect(title.right).toBeLessThanOrEqual(button.left);
  },
);
