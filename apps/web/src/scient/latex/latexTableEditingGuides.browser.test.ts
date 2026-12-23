import { expect, it, vi } from "vite-plus/test";
import { installLatexTableEditingGuides } from "./latexTableEditingGuides";

it("keeps unchanged table guides on scroll and refreshes them after a resize", async () => {
  const root = document.createElement("figure");
  root.style.cssText = "width:300px;margin:0";
  const viewport = document.createElement("div");
  viewport.className = "scient-latex-rich-table-scroll";
  const table = document.createElement("table");
  table.style.cssText = "width:100%;border-collapse:collapse";
  const row = table.insertRow();
  row.insertCell().textContent = "one";
  row.insertCell().textContent = "two";
  viewport.append(table);
  root.append(viewport);
  document.body.append(root);
  const dispose = installLatexTableEditingGuides(root);
  const svg = root.querySelector("svg")!;
  svg.style.position = "absolute";
  const path = svg.querySelector("path")!;
  const writes: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) writes.push(record.attributeName!);
  });
  try {
    await expect.poll(() => path.getAttribute("d")).toBeTruthy();
    const segments = path.getAttribute("d");
    observer.observe(svg, { subtree: true, attributeFilter: ["viewBox", "d"] });
    using measured = vi.spyOn(root, "getBoundingClientRect");
    viewport.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(measured).toHaveBeenCalled());
    writes.push(...observer.takeRecords().map((record) => record.attributeName!));
    expect(writes).toEqual([]);
    root.style.width = "400px";
    await expect.poll(() => svg.getAttribute("viewBox")).toContain("0 0 400 ");
    expect(path.getAttribute("d")).not.toEqual(segments);
    expect(writes).toContain("d");
  } finally {
    observer.disconnect();
    dispose();
    root.remove();
  }
});
