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

it("keeps the missing path and its candidate left to right in an RTL interface", async () => {
  const path = "/Users/me/.scient/notes.md";
  const candidate = ".scient/notes.md";
  await using screen = await render(
    <div dir="rtl" style={{ width: 600 }}>
      <FileReadFailure
        failure={null}
        reason="not_found"
        message={null}
        retrying={false}
        onRetry={vi.fn()}
        path={path}
        candidates={[candidate]}
        onOpenCandidate={vi.fn()}
      />
    </div>,
    // Only the direction of the file paths is under test.
    { router: false },
  );
  // The first character, a "/" or a ".", sits left of the letter that follows it.
  for (const text of [path, candidate]) {
    expect(characterLeft(screen.container, text, 0), text).toBeLessThan(
      characterLeft(screen.container, text, 1),
    );
  }
});
