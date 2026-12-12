// File trees in a right-to-left interface: a Latin file name, split into parts so it can be
// cut in its middle, still reads left to right ("salut.md", not "md salut."), and a folded
// folder's chevron points toward the reading direction.
import { FileTree } from "@pierre/trees";
import { expect, it, vi } from "vite-plus/test";

import { PIERRE_TREE_UNSAFE_CSS } from "./pierre-tree-theme";

/** Mounts a tree with the app's styles inside a right-to-left page, for one test. */
async function mountRightToLeftTree(
  paths: string[],
  { direction = "rtl", initialExpansion = "open" as "open" | "closed" } = {},
) {
  const host = document.createElement("div");
  host.dir = direction;
  host.style.cssText = "width:240px;height:200px;font:16px Arial,sans-serif";
  document.body.append(host);
  const tree = new FileTree({
    paths,
    initialExpansion,
    search: false,
    unsafeCSS: PIERRE_TREE_UNSAFE_CSS,
  });
  tree.render({ containerWrapper: host });
  await vi.waitFor(() =>
    expect(
      host
        .querySelector("file-tree-container")
        ?.shadowRoot?.querySelector("button[data-type='item']"),
    ).toBeTruthy(),
  );
  return {
    shadow: host.querySelector("file-tree-container")!.shadowRoot!,
    [Symbol.dispose]: () => {
      tree.cleanUp();
      host.remove();
    },
  };
}

it.each(["salut.md", ".scient/", "data-grid-test.csv"])(
  "keeps the parts of %s in reading order in a right-to-left interface",
  async (path) => {
    using mounted = await mountRightToLeftTree([path]);
    const parts = [
      ...mounted.shadow.querySelectorAll<HTMLElement>("[data-truncate-content='visible']"),
    ];
    const byPosition = parts.toSorted(
      (a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left,
    );
    expect(byPosition.map((part) => part.textContent).join("")).toBe(path.replace(/\/$/, ""));
  },
);

it.each([
  ["ltr", 1],
  ["rtl", -1],
] as const)(
  "points a folded folder's chevron along the reading direction (%s)",
  async (direction, sign) => {
    using mounted = await mountRightToLeftTree(["papers/one.pdf"], {
      direction,
      initialExpansion: "closed",
    });
    const chevron = mounted.shadow.querySelector<SVGElement>(
      "[aria-expanded='false'] [data-icon-name='file-tree-icon-chevron']",
    )!;
    const style = getComputedStyle(chevron);
    const [scaleX = 1, scaleY = scaleX] =
      style.scale === "none" ? [] : style.scale.split(" ").map(Number);
    const matrix = new DOMMatrix()
      .scale(scaleX, scaleY)
      .multiply(new DOMMatrix(style.transform === "none" ? undefined : style.transform));
    // The drawn chevron points down; where its tip ends up after the transforms.
    const tip = matrix.transformPoint({ x: 0, y: 1 }).x - matrix.transformPoint({ x: 0, y: 0 }).x;
    expect(Math.sign(Math.round(tip))).toBe(sign);
  },
);
