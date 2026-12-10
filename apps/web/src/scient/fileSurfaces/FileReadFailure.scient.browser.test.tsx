// A missing file's path and the candidate files keep their left-to-right order in a
// right-to-left interface: the leading "/" stays before "Users", not at the line's end.
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { FileReadFailure } from "./FileReadFailure";

import "~/index.css";

/** Horizontal position of one character of the text node that holds `text`. */
function characterLeft(root: HTMLElement, text: string, offset: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent !== text) continue;
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range.getBoundingClientRect().left;
  }
  throw new Error(`no text node "${text}"`);
}

it.each([
  ["the missing path", "/Users/me/.scient/notes.md"],
  ["a candidate", ".scient/notes.md"],
])("keeps %s left to right in a right-to-left interface", async (_, text) => {
  await using screen = await render(
    <div dir="rtl" style={{ width: 600 }}>
      <FileReadFailure
        failure={null}
        reason="not_found"
        message={null}
        retrying={false}
        onRetry={vi.fn()}
        path="/Users/me/.scient/notes.md"
        candidates={[".scient/notes.md"]}
        onOpenCandidate={vi.fn()}
      />
    </div>,
    { router: false },
  );
  // The first character, a "/" or a ".", sits left of the letter that follows it.
  expect(characterLeft(screen.container, text, 0)).toBeLessThan(
    characterLeft(screen.container, text, 1),
  );
});
