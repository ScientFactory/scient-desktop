import "~/index.css";
import { act, render } from "../../../test/render";

import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ScientPdfReader } from "./ScientPdfReader";
import { attachmentPdfSource, workspacePdfSource } from "./pdfSource";
import {
  DEFAULT_KEYBOARD_PREFERENCES,
  KEYBOARD_PREFERENCES_KEY,
  reloadKeyboardPreferences,
  saveKeyboardPreferences,
} from "../keyboard/preferences";
import { shouldTypeToFocusComposer } from "../../components/chat/composerFocusRedirect";

const reader = vi.hoisted(() => ({
  state: {
    error: null,
    findCount: { current: 0, total: 0 },
    findPhase: "idle",
    outline: [],
    page: 1,
    pageCount: 1,
    passwordReason: null,
    phase: "ready",
    progress: null,
    rotation: 0,
    scanned: false,
    scale: 1,
  },
  presentation: null,
  runtimeRef: { current: null },
  setZoom: vi.fn(),
  setZoomMode: vi.fn(),
  prepareSearch: vi.fn(),
  closeSearch: vi.fn(),
  goToPage: vi.fn(),
  rotate: vi.fn(),
  setSearchQuery: vi.fn(),
  findAgain: vi.fn(),
  // The pages' scroller PDF.js gets: a child of the presentation layers, as in createPdfPresentationLayer.
  scrollers: new WeakMap<HTMLDivElement, HTMLDivElement>(),
}));
function presentedScroller(viewerElement: HTMLDivElement | null) {
  if (!viewerElement) return document.createElement("div");
  let scroller = reader.scrollers.get(viewerElement);
  if (!scroller) {
    scroller = document.createElement("div");
    scroller.className = "scient-pdf-viewer-container";
    const pages = document.createElement("div");
    pages.className = "pdfViewer";
    pages.innerHTML = Array.from(
      { length: 8 },
      (_, index) =>
        `<div class="page" data-page-number="${index + 1}" style="height: 600px"></div>`,
    ).join("");
    scroller.append(pages);
    viewerElement.append(scroller);
    reader.scrollers.set(viewerElement, scroller);
  }
  return scroller;
}
vi.mock("./useScientPdfReader", () => ({
  useScientPdfReader: (input: {
    documentKey: string;
    revisionId: string | null;
    sourceUrl: string;
    viewerElement: HTMLDivElement | null;
  }) => ({
    ...reader,
    presentationCurrent: true,
    presentation: {
      documentKey: input.documentKey,
      revisionId: input.revisionId,
      sourceUrl: input.sourceUrl,
      container: presentedScroller(input.viewerElement),
    },
  }),
}));
const source = workspacePdfSource({
  environmentId: EnvironmentId.make("keyboard-test"),
  fileName: "test.pdf",
  workspaceRoot: "/fixture",
  relativePath: "test.pdf",
});
const resolver = {
  useResolve: () => ({
    _tag: "Success" as const,
    url: "https://example.invalid/test.pdf",
    expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
    refresh: () => {},
  }),
};

function key(value: string, init: KeyboardEventInit = {}) {
  return new KeyboardEvent("keydown", {
    key: value,
    bubbles: true,
    cancelable: true,
    ...init,
  });
}

function mountReader(resources: DisposableStack, attachment = false) {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux");
  resources.defer(() => platform.mockRestore());
  resources.defer(() => reloadKeyboardPreferences());
  for (const key of [KEYBOARD_PREFERENCES_KEY, "scient.mathInputBindings.v1"]) {
    const previous = localStorage.getItem(key);
    resources.defer(() => {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    });
    localStorage.removeItem(key);
  }
  reloadKeyboardPreferences();
  vi.clearAllMocks();
  const container = document.createElement("div");
  container.style.cssText = "position: relative; width: 600px; height: 400px; display: flex;";
  // The source and resolver are supplied directly to the reader.
  const content = attachment ? (
    <div role="dialog" style={{ width: "100%" }}>
      <button type="button">Close</button>
      <div data-file-browser-panel>
        <button type="button">Files</button>
      </div>
      <ScientPdfReader
        source={attachmentPdfSource({
          environmentId: EnvironmentId.make("keyboard-test"),
          fileName: "draft.pdf",
          locator: { _tag: "draft", threadId: "thread-1", fileContextId: "file:local-1" },
        })}
        resolver={resolver}
      />
    </div>
  ) : (
    <ScientPdfReader source={source} resolver={resolver} />
  );
  return render(content, {
    container,
    router: false,
  });
}

it("keeps both PDF zoom buttons in place as the percentage changes width", async () => {
  using resources = new DisposableStack();
  const previous = reader.state.scale;
  resources.defer(() => {
    reader.state.scale = previous;
  });
  reader.state.scale = 0.95;
  await using screen = await mountReader(resources);
  const positions = () => {
    const buttons = screen.container.querySelectorAll(".scient-pdf-action-zoom-step");
    expect(buttons).toHaveLength(2);
    return Array.from(buttons, (button) => {
      const bounds = button.getBoundingClientRect();
      expect(bounds.width).toBeGreaterThan(0);
      return bounds.left;
    });
  };
  const label = () => screen.container.querySelector(".scient-pdf-zoom-label")!.textContent;
  expect(label()).toBe("95%");
  const before = positions();
  reader.state.scale = 5;
  await screen.rerender(<ScientPdfReader source={source} resolver={resolver} />);
  expect(label()).toBe("500%");
  expect(positions()).toEqual(before);
});

it("stays in Fit when a zoom step would move a wide page in the wrong direction", async () => {
  using resources = new DisposableStack();
  const previous = reader.state.scale;
  resources.defer(() => {
    reader.state.scale = previous;
  });
  reader.state.scale = 0.1;
  await using screen = await mountReader(resources);
  const target = screen.container.querySelector<HTMLElement>(".scient-pdf-reader")!;
  await act(() => target.dispatchEvent(key("ArrowDown", { altKey: true })));
  screen.container.querySelector<HTMLButtonElement>('[aria-label^="Zoom out"]')!.click();
  expect(reader.setZoom).not.toHaveBeenCalled();
  await act(() => target.dispatchEvent(key("ArrowUp", { altKey: true })));
  expect(reader.setZoom).toHaveBeenCalledExactlyOnceWith(0.3);
});

it("uses document zoom without claiming application zoom and updates active bindings", async () => {
  using resources = new DisposableStack();
  await using screen = await mountReader(resources);

  const target = screen.container.querySelector<HTMLElement>(".scient-pdf-reader")!;
  const appZoom = key("=", { ctrlKey: true });
  target.dispatchEvent(appZoom);
  expect(appZoom.defaultPrevented).toBe(false);
  expect(reader.setZoom).not.toHaveBeenCalled();
  await act(() => target.dispatchEvent(key("ArrowUp", { altKey: true })));
  expect(reader.setZoom).toHaveBeenCalledExactlyOnceWith(1.05);
  await act(() =>
    saveKeyboardPreferences({
      ...DEFAULT_KEYBOARD_PREFERENCES,
      overrides: { "pdf.zoomIn": ["alt+q"] },
    }),
  );
  reader.setZoom.mockClear();
  await act(() => target.dispatchEvent(key("ArrowUp", { altKey: true })));
  expect(reader.setZoom).not.toHaveBeenCalled();
  await act(() => target.dispatchEvent(key("q", { altKey: true })));
  expect(reader.setZoom).toHaveBeenCalledExactlyOnceWith(1.05);
});
it("pages the focused PDF with Space and Shift+Space instead of typing into the composer", async () => {
  using resources = new DisposableStack();
  await using screen = await mountReader(resources);

  const mount = screen.container.querySelector<HTMLElement>(".scient-pdf-presentation-mount")!;
  const scroller = mount.querySelector<HTMLElement>(".scient-pdf-viewer-container")!;
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  const typedToComposer: boolean[] = [];
  const watch = (event: KeyboardEvent) => {
    if (event.key === " ") typedToComposer.push(shouldTypeToFocusComposer(event));
  };
  window.addEventListener("keydown", watch, true);
  using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", watch, true) };

  // Keyboard focus on the reader.
  mount.focus();
  await userEvent.keyboard(" ");
  await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));
  const paged = scroller.scrollTop;
  await userEvent.keyboard("{Shift>} {/Shift}");
  await vi.waitFor(() => expect(scroller.scrollTop).toBeLessThan(paged));

  // Focus from a click on a page.
  await userEvent.click(scroller.querySelector('.page[data-page-number="1"]')!);
  expect(mount.contains(document.activeElement)).toBe(true);
  const clicked = scroller.scrollTop;
  await userEvent.keyboard(" ");
  await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(clicked));
  const pagedAgain = scroller.scrollTop;
  await userEvent.keyboard("{Shift>} {/Shift}");
  await vi.waitFor(() => expect(scroller.scrollTop).toBeLessThan(pagedAgain));

  expect(typedToComposer).toEqual([false, false, false, false]);
});

it("steps matches from the PDF search landmark with Enter or the find shortcuts", async () => {
  using resources = new DisposableStack();
  await using screen = await mountReader(resources);

  // Chat yields its branch shortcut to a focused search landmark.
  const search = screen.getByRole("search", { name: "Search PDF" }).getByRole("textbox");
  await search.fill("budget");
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(reader.findAgain).toHaveBeenLastCalledWith(true);
  await userEvent.keyboard("{Enter}");
  expect(reader.findAgain).toHaveBeenLastCalledWith(false);
  const mod = /Mac/.test(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${mod}>}{Shift>}g{/Shift}{/${mod}}`);
  expect(reader.findAgain).toHaveBeenLastCalledWith(true);
  await userEvent.keyboard(`{${mod}>}g{/${mod}}`);
  expect(reader.findAgain).toHaveBeenLastCalledWith(false);
  expect(reader.findAgain).toHaveBeenCalledTimes(4);
});

it("finds from the chat PDF header and hides stale matches while the next query loads", async () => {
  using resources = new DisposableStack();
  const previous = { findPhase: reader.state.findPhase, findCount: reader.state.findCount };
  resources.defer(() => Object.assign(reader.state, previous));
  reader.state.findPhase = "pending";
  reader.state.findCount = { current: 1, total: 4 };
  await using screen = await mountReader(resources, true);
  const [close, files] = screen.container.querySelectorAll("button");
  const treeFind = key("f", { ctrlKey: true });
  files!.dispatchEvent(treeFind);
  expect(treeFind.defaultPrevented).toBe(false);
  close!.focus();
  const find = key("f", { ctrlKey: true });
  await act(() => close!.dispatchEvent(find));
  expect(find.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(
    screen.container.querySelector('input[aria-label="Search PDF"]'),
  );
  const input = screen.container.querySelector('input[aria-label="Search PDF"]')!;
  const checkRow = (status: string, disabled: boolean) => {
    expect(screen.container.querySelector(".scient-reader-search-count")?.textContent).toBe(status);
    const next = screen.container.querySelector<HTMLButtonElement>('[aria-label="Next result"]')!;
    expect(next.disabled).toBe(disabled);
    const field = input.getBoundingClientRect();
    const arrow = next.getBoundingClientRect();
    expect(arrow.top).toBeLessThan(field.bottom);
    expect(arrow.bottom).toBeGreaterThan(field.top);
  };
  await userEvent.keyboard("southern");
  checkRow("Searching…", true);
  reader.state.findPhase = "found";
  reader.state.findCount = { current: 123, total: 456 };
  await userEvent.keyboard("{Backspace}");
  checkRow("123/456", false);
});
