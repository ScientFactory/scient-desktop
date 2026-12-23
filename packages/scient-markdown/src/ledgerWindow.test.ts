import { describe, expect, it } from "vite-plus/test";

import {
  dollarLookaheadOf,
  insideDollarLookahead,
  lineStartOf,
  markdownLineInsideDollarLookahead,
} from "./ledgerWindow.ts";

/** Whether the last line of `before + line` is read under an earlier `$` lookahead. */
function lastLineInside(before: string, line = "| a | b |") {
  return markdownLineInsideDollarLookahead(`${before}${line}\n`, before.length + 1);
}

describe("markdownLineInsideDollarLookahead", () => {
  it.each([
    ["no dollar", "Text.\n\n"],
    ["inline math closed on its line", "שלום $x+y$\n\n"],
    ["two maths on a line", "$a$ and $$b$$\n\n"],
    ["display math fences", "$$\nx\n$$\n\n"],
    ["indented display math fences", "   $$  \nx\n$$\t\n\n"],
    ["math on a line with a link", "[l](u) $x$ y\n\n"],
    ["math closed on the next line, closed again there", "a $b\nc$ d$\n\n"],
    ["a dollar only on the line itself", ""],
  ])("is settled after %s", (_name, before) => {
    expect(lastLineInside(before, "| a $ b |")).toBe(false);
  });

  it.each([
    ["an unclosed dollar", "\\$ open\n\n"],
    ["a dollar closed only after the line", "a $b\n\n"],
    // The close is the first run of its line, so it looks ahead in turn.
    ["math closed on a later line", "a $b\nc$ d\n\n"],
    ["math whose close starts a new run", "$$x$$ and $\n\n"],
    // The first `$` is code, so the second one opens.
    ["a dollar after one in code", "a `$` b $\n\nx\n\n"],
    ["a dollar fence with text after it", "$$ x\n\n"],
  ])("is pending after %s", (_name, before) => {
    expect(lastLineInside(before)).toBe(true);
  });

  it("holds the line that closes the lookahead, not the one after it", () => {
    const source = "a $b\nc$ d$\nnext\n";
    expect(markdownLineInsideDollarLookahead(source, source.indexOf("c$"))).toBe(true);
    expect(markdownLineInsideDollarLookahead(source, source.indexOf("next"))).toBe(false);
  });

  it("reads lines broken by CR LF and CR", () => {
    expect(lastLineInside("a $b$\r\n\r\n")).toBe(false);
    expect(lastLineInside("$$\rx\r$$\r\r")).toBe(false);
    expect(lastLineInside("a $b\r\n\r\n")).toBe(true);
  });

  it("agrees with the lookahead of the whole text on every line", () => {
    const pieces = ["$", "$$", "a", " ", "|", "`", "[l](u)", "<b>", "\n", "\n\n", "\r\n", "  $$\n"];
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let round = 0; round < 400; round += 1) {
      let source = "";
      for (let piece = 0; piece < 30; piece += 1) {
        source += pieces[Math.floor(random() * pieces.length)];
      }
      const whole = dollarLookaheadOf(source);
      for (let line = 0; line <= source.length; line += 1) {
        if (line !== lineStartOf(source, line)) continue;
        expect(markdownLineInsideDollarLookahead(source, line), JSON.stringify(source)).toBe(
          insideDollarLookahead(whole, source, line),
        );
      }
    }
  });
});
