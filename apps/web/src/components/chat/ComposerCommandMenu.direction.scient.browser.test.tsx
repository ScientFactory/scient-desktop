// Command names in the composer's "/" menu keep their slash in front in a right-to-left
// interface: "/fork", not "fork/".
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ComposerCommandMenu } from "./ComposerCommandMenu";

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

it("keeps a command's slash before its name in a right-to-left interface", async () => {
  document.documentElement.dir = "rtl";
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  await using screen = await render(
    <div dir="rtl" style={{ width: 600 }}>
      <ComposerCommandMenu
        listId="test-suggestions"
        composerFormRef={{ current: null }}
        onDismiss={() => {}}
        items={[
          {
            id: "slash:fork",
            type: "slash-command",
            command: "fork",
            label: "/fork",
            description: "פיצול השיחה הזו",
          },
        ]}
        resolvedTheme="light"
        isLoading={false}
        triggerKind="slash-command"
        activeItemId="slash:fork"
        onHighlightedItemChange={() => {}}
        onSelect={() => {}}
      />
    </div>,
    { router: false },
  );
  await expect.poll(() => screen.container.textContent).toContain("/fork");
  expect(characterLeft(screen.container, "/fork", 0)).toBeLessThan(
    characterLeft(screen.container, "/fork", 1),
  );
});

it("cuts a long English description at its end in a right-to-left interface", async () => {
  document.documentElement.dir = "rtl";
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  const description = "Check every number in my abstract, text, tables and figure captions";
  await using screen = await render(
    <div dir="rtl" style={{ width: 300 }}>
      <ComposerCommandMenu
        listId="test-suggestions"
        composerFormRef={{ current: null }}
        onDismiss={() => {}}
        items={[
          { id: "slash:fork", type: "slash-command", command: "fork", label: "/fork", description },
        ]}
        resolvedTheme="light"
        isLoading={false}
        triggerKind="slash-command"
        activeItemId="slash:fork"
        onHighlightedItemChange={() => {}}
        onSelect={() => {}}
      />
    </div>,
    { router: false },
  );
  await expect.poll(() => screen.container.textContent).toContain(description);
  const walker = document.createTreeWalker(screen.container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && node.textContent !== description) node = walker.nextNode();
  const box = node!.parentElement!.getBoundingClientRect();
  const first = document.createRange();
  first.setStart(node!, 0);
  first.setEnd(node!, 1);
  const letter = first.getBoundingClientRect();
  // The first letter is inside the visible box, at its left.
  expect(letter.left).toBeGreaterThanOrEqual(box.left - 1);
  expect(letter.left).toBeLessThan(box.left + box.width / 2);
});
