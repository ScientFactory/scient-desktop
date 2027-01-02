import { mountInk } from "@scientfactory/ink";
import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";
import "./scient-latex.css";

function mounted(body: string) {
  const host = document.createElement("div");
  host.style.cssText = "height:540px;width:720px";
  document.body.append(host);
  const session = createScientexSession(
    `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`,
  );
  const view = mountInk(host, session.paper, {
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
  });
  const rects = (elements: Iterable<Element>) =>
    Array.from(elements, (element) => element.getBoundingClientRect());
  return {
    view,
    marks: (kind: "active" | "match") =>
      rects(host.querySelectorAll(`[data-scient-markdown-search-match="${kind}"]`)),
    fields: (block: number) =>
      rects(host.querySelectorAll(`[data-block="${block}"] [data-ink-field]`)),
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

it("marks every styled part of the active phrase and moves between phrases", () => {
  using f = mounted(
    "Alpha \\emph{beta} gamma\n\nשלום \\emph{beta} עולם\n\nAlpha \\emph{beta} gamma",
  );
  expect(f.view.find("alpha beta gamma").total).toBe(2);
  const covers = (marks: DOMRect[], block: number) => {
    const fields = f.fields(block);
    expect(marks).toHaveLength(fields.length);
    for (const [i, mark] of marks.entries()) {
      expect(mark.left).toBeCloseTo(fields[i]!.left, 0);
      expect(mark.right).toBeCloseTo(fields[i]!.right, 0);
      expect(mark.top).toBeCloseTo(fields[i]!.top, 0);
    }
  };
  covers(f.marks("active"), 0);
  covers(f.marks("match"), 2);
  expect(f.view.navigateFind(1).activeIndex).toBe(1);
  covers(f.marks("active"), 2);
  expect(f.view.find("שלום beta עולם").total).toBe(1);
  covers(f.marks("active"), 1);
  f.view.clearFind();
  expect(f.marks("active")).toHaveLength(0);
});

it("draws marks only for rows near the viewport and reaches a distant phrase", () => {
  using f = mounted(Array<string>(400).fill("one \\emph{two}\nthree").join("\n\n"));
  expect(f.view.find("one two three").total).toBe(400);
  expect(f.marks("match").length).toBeLessThan(400);
  expect(f.view.navigateFind(-1).activeIndex).toBe(399);
  expect(f.marks("active")).toHaveLength(3);
});
