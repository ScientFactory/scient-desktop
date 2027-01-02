import { expect, it } from "vite-plus/test";
import { commands, userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import "./scient-latex.css";

function mounted(body: string, style: Record<string, string> = {}) {
  const session = createScientexSession(
    "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}",
  );
  const host = document.createElement("div");
  host.style.cssText = "height:560px;width:720px";
  for (const [name, value] of Object.entries(style)) host.style.setProperty(name, value);
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  view.focus();
  const input = host.querySelector<HTMLTextAreaElement>("[data-ink-writing]")!;
  return {
    input,
    view,
    source: session.source,
    initial: session.source(),
    at() {
      const { block, field, caret } = view.readSelection().active!;
      return [block, field, caret];
    },
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

const edge = (end: boolean, shift = false) => {
  const keys = navigator.platform.startsWith("Mac")
    ? "{Meta>}{Arrow" + (end ? "Down" : "Up") + "}{/Meta}"
    : "{Control>}{" + (end ? "End" : "Home") + "}{/Control}";
  return shift ? "{Shift>}" + keys + "{/Shift}" : keys;
};

it("keeps the column when Down and Up cross a shorter paragraph", async () => {
  using f = mounted("Alpha beta gamma\n\nHi\n\nAlpha beta gamma");
  await userEvent.keyboard("{ArrowRight>9/}{ArrowDown}");
  expect(f.at()).toEqual([1, 0, 2]);
  await userEvent.keyboard("{ArrowDown}");
  expect(f.at()).toEqual([2, 0, 9]);
  await userEvent.keyboard("{ArrowUp>2/}");
  expect(f.at()).toEqual([0, 0, 9]);
  // A horizontal move picks a new column.
  await userEvent.keyboard("{ArrowDown}{ArrowLeft}{ArrowDown}");
  expect(f.at()[2]).toBeLessThan(4);
  expect(f.source()).toBe(f.initial);
});

it("walks through a heading, list, table and formulas in both directions", async () => {
  using f = mounted(
    [
      "First.",
      "\\section{Heading}",
      "\\begin{itemize}\\item One\\item Two\\end{itemize}",
      "\\begin{tabular}{ll}A & B\\\\C & D\\end{tabular}",
      "\\[x+1\\]",
      "\\begin{equation}y+2\\end{equation}",
      "Last.",
    ].join("\n\n"),
  );
  async function walk(key: string) {
    const visited: number[] = [f.at()[0]!];
    for (let step = 0; step < 20; step++) {
      const before = String(f.at());
      await userEvent.keyboard(key);
      if (String(f.at()) === before) break;
      const block = f.at()[0]!;
      if (visited.at(-1) !== block) visited.push(block);
    }
    return visited;
  }
  const down = await walk("{ArrowDown}");
  expect(f.input.value).toBe("Last.");
  // Every block is reached once, in order.
  expect(down).toEqual(Array.from({ length: down.at(-1)! + 1 }, (_, i) => i));
  expect(down.length).toBeGreaterThanOrEqual(7);
  expect(await walk("{ArrowUp}")).toEqual(down.toReversed());
  expect(f.input.value).toBe("First.");
  expect(f.source()).toBe(f.initial);
});

it.each(["\\[\\frac{abc}{d}\\]", "\\begin{equation}\\frac{abc}{d}\\end{equation}"])(
  "enters %s from beside it at the nearest row",
  async (display) => {
    using f = mounted("Up\n\n" + display + "\n\nOn");
    await userEvent.keyboard("{ArrowDown}");
    expect(f.input.value).toBe("abc");
    await userEvent.keyboard("{ArrowDown}");
    expect(f.input.value).toBe("d");
    await userEvent.keyboard("{ArrowDown}");
    expect(f.input.value).toBe("On");
    await userEvent.keyboard("{ArrowUp}");
    expect(f.input.value).toBe("d");
    expect(f.source()).toBe(f.initial);
  },
);

it("extends a selection of several paragraphs by line and to the document edge", async () => {
  using f = mounted("Alpha\n\nBeta gamma\n\nDelta");
  const selected = () => f.view.readSelection().selectedText;
  await userEvent.keyboard("{ArrowRight>2/}{Shift>}{ArrowDown}{/Shift}");
  expect(selected()).toBe("pha\n\nBe");
  await userEvent.keyboard("{Shift>}{End}{/Shift}");
  expect(selected()).toBe("pha\n\nBeta gamma");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  expect(selected()).toBe("pha\n\n");
  await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
  expect(selected()).toBe("Al");
  await userEvent.keyboard("{ArrowRight}" + edge(true, true));
  expect(selected()).toBe("pha\n\nBeta gamma\n\nDelta");
  await userEvent.keyboard(edge(false));
  expect(f.at()).toEqual([0, 0, 0]);
  await userEvent.keyboard(edge(true));
  expect(f.at()).toEqual([2, 0, 5]);
  expect(f.source()).toBe(f.initial);
});

it("extends to the platform's last vertical stop across paragraph boundaries", async () => {
  using f = mounted("Head words\n\nMiddle\n\nTail words");
  await userEvent.keyboard("{ArrowRight>3/}{Shift>}{ArrowDown>5/}{/Shift}");
  const mac = navigator.platform.startsWith("Mac");
  const selected = () => f.view.readSelection().selectedText;
  if (mac) expect(selected()).toBe("d words\n\nMiddle\n\nTail words");
  else expect(selected()).toMatch(/^d words\n\nMiddle\n\nTail/u);
  await userEvent.keyboard(edge(true) + "{ArrowLeft>3/}{Shift>}{ArrowUp>5/}{/Shift}");
  if (mac) expect(selected()).toBe("Head words\n\nMiddle\n\nTail wo");
  else expect(selected()).toContain("\n\nMiddle\n\nTail wo");
  expect(f.source()).toBe(f.initial);
});

it("uses the painted line for Home and End in a styled, wrapped list item", async () => {
  const tail = " then more words".repeat(28);
  using f = mounted("\\begin{itemize}\\item Short \\textbf{bold}" + tail + "\\end{itemize}");
  await userEvent.keyboard("{End}");
  const [block, field, end] = f.at();
  expect([block, field]).toEqual([0, 2]);
  expect(end).toBeGreaterThan(0);
  expect(end).toBeLessThan(tail.length);
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  expect(f.view.readSelection().selectedText).toBe("Short bold" + tail.slice(0, end));
  expect(f.source()).toBe(f.initial);
});

it.each([
  ["English", "Characterization of heterogeneous microstructures requires considerable effort. "],
  [
    "Hebrew",
    "\u05de\u05d7\u05e7\u05e8 \u05d1\u05d9\u05d5\u05dc\u05d5\u05d2\u05d9 \u05e2\u05dd \u05de\u05d3\u05d9\u05d3\u05d5\u05ea \u05e8\u05d1\u05d5\u05ea 2027. ",
  ],
])("moves by the lines the focused text field shows (%s)", async (_, sentence) => {
  // The focused field is drawn over its row with the shipped paper settings.
  // Lines measured in the row must be those the browser wraps in the field.
  using f = mounted(sentence.repeat(20).trim(), {
    "--scient-latex-text-align": "justify",
    "--ink-word-spacing": "-.06em",
    "--ink-letter-spacing": "-.008em",
    "--ink-prose-padding": "0px",
  });
  async function walk(step: () => unknown) {
    const offsets: number[] = [];
    for (let line = 0; line < 30; line++) {
      await step();
      const caret = f.at()[2]!;
      if (caret === offsets.at(-1)) break;
      offsets.push(caret);
    }
    return offsets;
  }
  const native = (direction: string) => () =>
    document.getSelection()!.modify("move", direction, "line");
  const start = Math.min(40, sentence.length / 2);
  f.input.setSelectionRange(start, start);
  const down = await walk(native("forward"));
  const up = await walk(native("backward"));
  expect(down.length).toBeGreaterThan(5);
  f.input.setSelectionRange(start, start);
  expect(await walk(() => userEvent.keyboard("{ArrowDown}"))).toEqual(down);
  expect(await walk(() => userEvent.keyboard("{ArrowUp}"))).toEqual(up);
});

it.each([
  ["plain", "Alpha beta."],
  ["mixed", "Alpha $x$ beta."],
  ["heading", "\\section{Alpha beta.}"],
])("composes with a real input method in %s text and undoes it at once", async (_, body) => {
  using f = mounted(body);
  await userEvent.keyboard("{ArrowRight>2/}");
  await commands.composeText(["\u306b", "\u306b\u307b"], "\u65e5\u672c");
  expect(f.source()).toBe(f.initial.replace("Al", "Al\u65e5\u672c"));
  expect(f.view.state()).toBe("clean");
  await userEvent.keyboard("!");
  expect(f.source()).toBe(f.initial.replace("Al", "Al\u65e5\u672c!"));
  expect(f.view.history(false)).toBe(true);
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it.each([
  ["after", "{/Shift}"],
  ["before", ""],
])("composes over two paragraphs %s Shift is released", async (_, release) => {
  using f = mounted("Alpha\n\nBeta");
  await userEvent.keyboard("{ArrowRight>2/}{Shift>}{ArrowDown}" + release);
  await commands.composeText(["\u306b"], "\u65e5");
  if (!release) await userEvent.keyboard("{/Shift}");
  expect(f.source()).toBe(f.initial.replace("Alpha\n\nBeta", "Al\u65e5ta"));
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});
