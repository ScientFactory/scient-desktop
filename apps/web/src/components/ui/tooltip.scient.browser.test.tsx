// A code tooltip (a path, an id, a version) reads left to right in a right-to-left interface: the
// leading "/" of a path stays before "Users", not at the line's end.
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./tooltip";

import "~/index.css";

it("keeps a code tooltip left to right in a right-to-left interface", async () => {
  document.documentElement.dir = "rtl";
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  const path = "/Users/me/notes.md";
  await using _screen = await render(
    <Tooltip open>
      <TooltipTrigger render={<span />}>notes.md</TooltipTrigger>
      <TooltipPopup variant="code">{path}</TooltipPopup>
    </Tooltip>,
    { router: false },
  );
  const node = await vi.waitFor(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (text.textContent === path) return text;
    }
    throw new Error("tooltip not shown");
  });
  const left = (offset: number) => {
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range.getBoundingClientRect().left;
  };
  // The leading "/" sits left of the "U" that follows it.
  expect(left(0)).toBeLessThan(left(1));
});
