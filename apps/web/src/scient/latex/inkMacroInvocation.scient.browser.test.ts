import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import "./scient-latex.css";

it("mirrors caller edits and opens the same invocation from a computed display", async () => {
  const source = [
    "\\documentclass{article}",
    "\\newcommand{\\entry}[1]{\\paragraph{Topic #1.}Result #1.\\begin{equation}x=#1\\end{equation}}",
    "\\begin{document}",
    "\\entry{A}",
    "",
    "After.",
    "\\end{document}",
  ].join("\n");
  const f = createScientexSession(source);
  const host = document.createElement("div");
  host.style.cssText = "position:relative;width:640px;height:750px;overflow:auto";
  document.body.append(host);
  const inspected: number[] = [];
  const view = mountInk(host, f.paper, {
    scrollContainer: host,
    pageMetrics: {
      paperWidth: 620,
      paperHeight: 650,
      marginLeft: 36,
      marginRight: 36,
      marginTop: 36,
      marginBottom: 36,
      gap: 24,
      fontSize: 16,
    },
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    onInspectBlock: (index) => inspected.push(index),
    toolbar: false,
  });
  try {
    view.focus();
    await userEvent.keyboard("{Home}X");
    expect(f.source()).toBe(source.replace("{A}", "{XA}"));
    const row = (i: number) => host.querySelector<HTMLElement>('[data-block="' + i + '"]')!;
    expect(row(0).querySelector("[data-ink-field]")?.textContent).toBe("XA");
    expect(row(1).querySelector("[data-ink-field]")?.textContent).toBe("XA");
    expect(inspected).toHaveLength(0);
    expect(view.history(false)).toBe(true);
    expect(f.source()).toBe(source);
    expect(row(1).querySelector("[data-ink-field]")?.textContent).toBe("A");
    await userEvent.click(row(2).querySelector("math")!);
    expect(inspected).toEqual([2]);
    expect(f.blockSource(2)?.source).toBe("\\entry{A}");
    expect(f.source()).toBe(source);
  } finally {
    view.unmount();
    host.remove();
  }
});
