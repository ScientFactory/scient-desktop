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

const tagline = "Drive a real browser: open, click and read pages";
const warning = "compaction: Compaction cannot create headroom, pausing automatic maintenance";

it.each([
  ["tagline", tagline, ownDirectionProps(tagline)],
  ["work entry", warning, workEntryLabelDirectionProps(warning, false)],
] as const)("cuts an English %s at its end", (_kind, value, props) => {
  using paragraph = hebrewInterfaceParagraph(value, "truncate", props);
  const text = paragraph.p.firstChild as Text;
  const box = paragraph.p.getBoundingClientRect();
  const first = character(text, 0);
  expect(first.left).toBeGreaterThanOrEqual(box.left - 1);
  expect(first.right).toBeLessThanOrEqual(box.right + 1);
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

it.each([
  ["input", "rtl", "plaintext", "right"],
  ["input", "ltr", "normal", "start"],
  ["textarea", "rtl", "plaintext", "right"],
  ["textarea", "ltr", "normal", "start"],
] as const)("lets a %s take its text's direction (%s)", (tag, direction, bidi, align) => {
  document.documentElement.dir = direction;
  const field = document.createElement(tag);
  field.value = "http://192.168.1.20:3773/";
  document.body.append(field);
  using _cleanup = {
    [Symbol.dispose]: () => {
      field.remove();
      document.documentElement.removeAttribute("dir");
    },
  };
  const style = getComputedStyle(field);
  expect([style.unicodeBidi, style.textAlign]).toEqual([bidi, align]);
  if (tag === "input" && direction === "rtl") {
    field.dir = "ltr";
    expect(getComputedStyle(field).unicodeBidi).not.toBe("plaintext");
  }
});

/** Renders a widely tracked label under the given interface language until disposed. */
function label(lang: string) {
  document.documentElement.lang = lang;
  const node = document.createElement("span");
  node.className = "tracking-wide";
  node.textContent = "הגדרות";
  document.body.append(node);
  return {
    node,
    [Symbol.dispose]() {
      node.remove();
      document.documentElement.lang = "en";
    },
  };
}

// Hebrew letters read as joined shapes; added letter spacing pulls words apart.
it("drops added letter spacing in a Hebrew interface only", () => {
  {
    using english = label("en");
    expect(getComputedStyle(english.node).letterSpacing).not.toBe("normal");
  }
  using hebrew = label("he");
  expect(getComputedStyle(hebrew.node).letterSpacing).toBe("normal");
});
