// Text from outside the interface catalog (a device name, a server tagline, a desktop message) keeps its
// own reading direction in a Hebrew interface: its full stop stays at its end, a cut line loses its end,
// not its start, and the line still lines up with the interface on the right.
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { ownDirectionProps, workEntryLabelDirectionProps } from "./interfaceDirection";

function character(text: Text, index: number): DOMRect {
  const range = document.createRange();
  range.setStart(text, index);
  range.setEnd(text, index + 1);
  return range.getBoundingClientRect();
}

/** A right-to-left interface block holding one paragraph with the given text. */
function hebrewInterfaceParagraph(
  value: string,
  className = "",
  props: Record<string, string> = ownDirectionProps(value),
): Disposable & { p: HTMLElement } {
  document.documentElement.dir = "rtl";
  const host = document.createElement("div");
  host.style.cssText = "width: 220px; font: 15px sans-serif";
  const p = document.createElement("p");
  p.className = className;
  for (const [name, attribute] of Object.entries(props)) {
    p.setAttribute(name, attribute);
  }
  p.textContent = value;
  host.append(p);
  document.body.append(host);
  return {
    p,
    [Symbol.dispose]: () => {
      host.remove();
      document.documentElement.dir = "";
    },
  };
}

it("keeps an English sentence's full stop at its end, aligned with the interface", () => {
  using paragraph = hebrewInterfaceParagraph("Automatic updates are off.");
  const text = paragraph.p.firstChild as Text;
  const first = character(text, 0);
  const stop = character(text, text.length - 1);
  expect(stop.left).toBeGreaterThan(first.left);
  expect(Math.abs(stop.right - paragraph.p.getBoundingClientRect().right)).toBeLessThan(2);
});

it("cuts a long English tagline at its end, not its start", () => {
  using paragraph = hebrewInterfaceParagraph(
    "Drive a real browser: open, click and read pages",
    "truncate",
  );
  const text = paragraph.p.firstChild as Text;
  const box = paragraph.p.getBoundingClientRect();
  const first = character(text, 0);
  expect(first.left).toBeGreaterThanOrEqual(box.left - 1);
  expect(first.right).toBeLessThanOrEqual(box.right + 1);
});

it("leaves Hebrew text, even one starting with a Latin name, in the interface's direction", () => {
  expect(ownDirectionProps("Scient מחבר את הדפדפן.")).toEqual({});
  expect(ownDirectionProps(undefined)).toEqual({});
});

// An agent's command reads left to right like in a terminal, even when its first letter is Hebrew:
// "./שלום.sh --flag" must not turn into "sh --flag.שלום/.".
it("keeps a command that starts with a Hebrew letter in left-to-right order", () => {
  const command = "./שלום.sh --flag";
  using paragraph = hebrewInterfaceParagraph(
    command,
    "",
    workEntryLabelDirectionProps(command, true),
  );
  const text = paragraph.p.firstChild as Text;
  const dotSlash = character(text, 0);
  const flag = character(text, command.indexOf("-"));
  expect(dotSlash.left).toBeLessThan(flag.left);
});

// A work entry label in English (a server warning) cut to one line loses its end, not its start.
it("cuts an English work entry label at its end", () => {
  const label = "compaction: Compaction cannot create headroom, pausing automatic maintenance";
  using paragraph = hebrewInterfaceParagraph(
    label,
    "truncate",
    workEntryLabelDirectionProps(label, false),
  );
  const text = paragraph.p.firstChild as Text;
  const box = paragraph.p.getBoundingClientRect();
  const first = character(text, 0);
  expect(first.left).toBeGreaterThanOrEqual(box.left - 1);
  expect(first.right).toBeLessThanOrEqual(box.right + 1);
});

it("leaves a Hebrew work entry label in the interface's direction", () => {
  expect(workEntryLabelDirectionProps("קריאת הקובץ README.md", false)).toEqual({});
});
