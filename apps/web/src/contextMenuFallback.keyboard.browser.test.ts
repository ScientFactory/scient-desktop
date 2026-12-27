import { expect, it, vi } from "vite-plus/test";
import {
  dismissContextMenu,
  isContextMenuOpen,
  showContextMenuFallback,
} from "./contextMenuFallback";

const items = [
  { id: "heading", label: "Thread actions", header: true },
  { id: "disabled", label: "Unavailable", disabled: true },
  { id: "rename", label: "Rename" },
  { id: "pin", label: "Pinned", checked: true, separatorBefore: true },
  {
    id: "copy",
    label: "Copy",
    children: [
      { id: "copy-unavailable", label: "Unavailable copy", disabled: true },
      { id: "path", label: "Path" },
      { id: "branch", label: "Branch" },
    ],
  },
];

function setup() {
  const origin = document.createElement("button");
  origin.textContent = "Selected thread";
  document.body.append(origin);
  origin.focus();
  return {
    origin,
    [Symbol.dispose]() {
      dismissContextMenu();
      origin.remove();
    },
  };
}

function press(key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(event);
  return event;
}

const label = () => document.activeElement?.textContent;

it("opens and cancels one submenu level at a time, then returns to the thread", async () => {
  using fixture = setup();
  const result = showContextMenuFallback(items);
  press("End");
  const parent = document.activeElement;
  press("ArrowRight");
  expect(label()).toBe("Path");
  press("ArrowLeft");
  expect(document.activeElement).toBe(parent);
  press("Enter");
  expect(label()).toBe("Path");
  press("Escape");
  expect(document.activeElement).toBe(parent);
  expect(isContextMenuOpen()).toBe(true);
  press("Escape");
  expect(document.activeElement).toBe(fixture.origin);
  await expect(result).resolves.toBeNull();
});

it("activates the focused action with Space or Enter", async () => {
  using _fixture = setup();
  const first = showContextMenuFallback(items);
  press(" ");
  await expect(first).resolves.toBe("rename");
  const second = showContextMenuFallback(items);
  press("Enter");
  await expect(second).resolves.toBe("rename");
  // Chromium sends mouseenter without a mousemove when a menu opens under a still pointer.
  const third = showContextMenuFallback([...items, { id: "delete", label: "Delete" }]);
  press("Home");
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "Delete")!
    .dispatchEvent(new MouseEvent("mouseenter"));
  press("Enter");
  await expect(third).resolves.toBe("rename");
});

// SCIENT-FORK:START — menus right to left; need this file's setup, press and items.
function rightToLeft() {
  document.documentElement.dir = "rtl";
  return { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
}

const openMenus = () => [...document.querySelectorAll<HTMLElement>("[data-context-menu]")];

it("opens a submenu with ArrowLeft and closes it with ArrowRight right to left", () => {
  using _direction = rightToLeft();
  using _fixture = setup();
  void showContextMenuFallback(items);
  press("End");
  const parent = document.activeElement;
  press("ArrowRight");
  expect(document.activeElement).toBe(parent);
  press("ArrowLeft");
  expect(label()).toBe("Path");
  press("ArrowRight");
  expect(document.activeElement).toBe(parent);
});

it("lays a right-to-left menu out from the pointer toward the left, submenus further left", async () => {
  using _direction = rightToLeft();
  using _fixture = setup();
  const pointerX = window.innerWidth - 20;
  void showContextMenuFallback(items, { x: pointerX, y: 20 });
  const [root] = openMenus();
  await vi.waitFor(() => expect(Math.round(root!.getBoundingClientRect().right)).toBe(pointerX));

  press("End");
  press("ArrowLeft");
  const [, submenu] = openMenus();
  await vi.waitFor(() =>
    expect(submenu!.getBoundingClientRect().right).toBeLessThanOrEqual(
      root!.getBoundingClientRect().left,
    ),
  );

  const row = [...root!.querySelectorAll("button")].find(
    (button) => button.textContent === "Copy",
  )!;
  expect(getComputedStyle(row).textAlign).toBe("start");
  expect(getComputedStyle(row.querySelector("[data-context-menu-chevron]")!).scale).toBe("-1 1");
});

it("opens a right-to-left submenu on the right when the left has no room", async () => {
  using _direction = rightToLeft();
  using _fixture = setup();
  void showContextMenuFallback(items, { x: 150, y: 20 });
  const [root] = openMenus();
  await vi.waitFor(() => expect(Math.round(root!.getBoundingClientRect().right)).toBe(150));
  press("End");
  press("ArrowLeft");
  const [, submenu] = openMenus();
  await vi.waitFor(() =>
    expect(submenu!.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      root!.getBoundingClientRect().right,
    ),
  );
});
// SCIENT-FORK:END
