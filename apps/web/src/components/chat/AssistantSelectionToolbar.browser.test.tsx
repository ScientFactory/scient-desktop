import { render } from "../../../test/render";
import "../../index.css";

import { expect, it, vi } from "vite-plus/test";

import { SideChatCitationContext } from "~/scient/chat/sideChatCitation";
import { SelectionCitationToolbar } from "./AssistantSelectionToolbar";

it("offers both chats when the conversation has side chats", async () => {
  const viewport = document.createElement("div");
  viewport.style.cssText = "position:fixed;left:50px;top:50px;width:300px;height:400px";
  const sourceAnchor = {
    source: viewport,
    viewport,
    range: document.createRange(),
    resolveRects: () => [new DOMRect(200, 200, 40, 20)],
  };
  const citation = { text: "Selected text" };
  const onCite = vi.fn(() => true);
  await using _screen = await render(
    <SideChatCitationContext value={() => undefined}>
      <SelectionCitationToolbar
        viewport={viewport}
        capture={() => ({ citation, sourceAnchor })}
        onCite={onCite}
      />
    </SideChatCitationContext>,
    // The toolbar positions itself against its own viewport.
    { container: viewport, router: false },
  );
  viewport.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true }),
  );
  viewport.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  const action = (name: string) =>
    [...document.querySelectorAll("button")].find((button) => button.textContent === name);
  await expect.poll(() => action("Ask in side chat")).toBeDefined();
  expect(action("Ask in chat")).toBeDefined();
  action("Ask in side chat")!.click();
  expect(onCite).toHaveBeenCalledWith(citation, sourceAnchor, "side-chat");
});
