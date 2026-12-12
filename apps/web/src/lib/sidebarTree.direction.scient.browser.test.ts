import { expect, it, vi } from "vite-plus/test";
import { installSidebarTree } from "./sidebarTree";

/** A right-to-left sidebar with one collapsed project and its thread, until disposed. */
function rightToLeftTree() {
  const root = document.createElement("div");
  root.dir = "rtl";
  document.body.append(root);
  const project = document.createElement("button");
  project.dataset.sidebarRow = "project";
  project.setAttribute("aria-expanded", "false");
  const thread = document.createElement("button");
  thread.dataset.sidebarRow = "thread";
  thread.dataset.sidebarParent = "project";
  root.append(project, thread);
  const dispose = installSidebarTree(root);
  return {
    project,
    thread,
    [Symbol.dispose]() {
      dispose();
      root.remove();
    },
  };
}

const press = (target: HTMLElement, key: string) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

// Right to left, the tree opens toward the left: ArrowLeft expands, ArrowRight goes back up.
it("expands with ArrowLeft and returns to the parent with ArrowRight in a right-to-left sidebar", () => {
  using tree = rightToLeftTree();
  const expand = vi.fn();
  tree.project.addEventListener("click", expand);
  tree.project.focus();
  press(tree.project, "ArrowLeft");
  expect(expand).toHaveBeenCalledOnce();

  tree.thread.focus();
  press(tree.thread, "ArrowRight");
  expect(document.activeElement).toBe(tree.project);
});
