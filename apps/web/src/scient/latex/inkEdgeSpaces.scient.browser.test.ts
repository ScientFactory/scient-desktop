import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import "./scient-latex.css";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";

const table =
  "\\begin{table}\n\\caption{Plain}\n" +
  "\\begin{tabular}{lr}\nTarget & 1 \\\\\nLast & 2 \\\\\n\\end{tabular}\n\\end{table}";
const list = "\\begin{itemize}\n\\item Item\n\\item Last\n\\end{itemize}";

it.each([
  ["Target", table],
  ["Plain", table],
  ["Item", list],
])("types words after %s with the keyboard", async (word, body) => {
  const source = "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}";
  const doc = createScientexSession(source);
  const host = document.createElement("div");
  host.style.cssText = "height:560px;width:720px";
  document.body.append(host);
  const view = mountInk(host, doc.paper, {
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  try {
    view.goToBlock(0);
    view.focus();
    const input = host.querySelector<HTMLTextAreaElement>("[data-ink-writing]")!;
    for (let i = 0; i < 8 && input.value !== word; i++) await userEvent.keyboard("{Tab}");
    expect(input.value).toBe(word);
    await userEvent.keyboard("{End} ");
    expect(input.value).toBe(word + " ");
    expect(input.selectionEnd).toBe(word.length + 1);
    await userEvent.keyboard("two words");
    expect(doc.source()).toBe(source.replace(word, word + " two words"));
    expect(host.textContent).not.toContain("Refused");
    expect(view.history(false)).toBe(true);
    expect(doc.source()).toBe(source);
    expect(doc.paper.canUndo).toBe(false);
    expect(view.history(true)).toBe(true);
    expect(doc.source()).toBe(source.replace(word, word + " two words"));
  } finally {
    view.unmount();
    host.remove();
  }
});
