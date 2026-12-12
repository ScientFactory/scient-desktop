import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";

import ChatMarkdown from "./ChatMarkdown";

const MESSAGE = [
  "שלום, יש להריץ `pnpm dev` בתיקייה.",
  "",
  "English line with `code`.",
  "",
  "```text",
  "שלום עולם.",
  "```",
  "",
  "```md",
  "# כותרת",
  "English line.",
  "```",
  "",
  "```ts",
  "const a = 1;",
  "```",
].join("\n");

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

// The interface rule for code (scient-interface-direction.css) skips elements under an
// explicit `dir`, so a Hebrew interface must not change how a conversation shows its code.
it("leaves every code element of a conversation to the conversation's own direction", async () => {
  using _direction = interfaceDirection("rtl");
  await using screen = await render(<ChatMarkdown cwd="/tmp/project" text={MESSAGE} />);
  await vi.waitFor(() =>
    expect(screen.container.querySelectorAll(".chat-markdown-shiki").length).toBe(3),
  );

  const codeElements = [...screen.container.querySelectorAll("pre, code, kbd, samp")];
  expect(codeElements.length).toBeGreaterThan(0);
  const undirected = codeElements.filter(
    (element) => element.closest("[dir]") === document.documentElement,
  );
  expect(undirected.map((element) => element.outerHTML.slice(0, 80))).toEqual([]);

  const hebrewBox = screen.container.querySelector(
    '.chat-markdown-codeblock[data-language="text"] pre',
  );
  expect(getComputedStyle(hebrewBox!).direction).toBe("rtl");
});
