// Excerpts of a conversation shown in the interface (the thread map's preview) keep their own
// direction: French text reads left to right, with its punctuation in place, in a Hebrew interface.
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { TimelineMinimap } from "../../components/chat/TimelineMinimap";
import "../../index.css";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

it("shows a French message's preview left to right in a Hebrew interface", async () => {
  using _direction = interfaceDirection("rtl");
  await using screen = await render(
    <div style={{ position: "relative", width: 600, height: 400 }}>
      <TimelineMinimap
        hasPersistentGutter
        hitStrip={{ left: 0, width: 24 }}
        ref={null}
        items={[
          {
            id: "a",
            rowIndex: 0,
            userText: "salut !",
            assistantText: "Bonjour, que puis-je faire ?",
          },
          { id: "b", rowIndex: 1, userText: "שלום!", assistantText: "מה שלומך?" },
        ]}
        stripMap={new Map()}
        scrollNode={document.body}
        onSelect={() => {}}
      />
    </div>,
  );
  // The strip lives in its scroller; the preview stays where the minimap is rendered.
  document
    .querySelector<HTMLButtonElement>(
      '[data-testid="timeline-minimap"] button[aria-label]:not([disabled])',
    )!
    .focus();
  await expect.poll(() => screen.container.querySelector(".dropdown-glass")).not.toBeNull();
  const [user, assistant] = [...screen.container.querySelector(".dropdown-glass")!.children];
  expect([getComputedStyle(user!).direction, getComputedStyle(assistant!).direction]).toEqual([
    "ltr",
    "ltr",
  ]);
});
