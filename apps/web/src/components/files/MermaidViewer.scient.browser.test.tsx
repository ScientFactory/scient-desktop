import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { shouldTypeToFocusComposer } from "../chat/composerFocusRedirect";
import MermaidViewer from "./MermaidViewer";

it("keeps Space and Shift+Space in a focused diagram while allowing ordinary typing", async () => {
  await using screen = await render(<MermaidViewer text="graph TD; A-->B" />);
  const surface = screen.container.querySelector<HTMLElement>("[tabindex]")!;
  surface.focus();
  const redirected: string[] = [];
  surface.addEventListener("keydown", (event) => {
    if (shouldTypeToFocusComposer(event)) redirected.push(event.key);
  });
  for (const [key, shiftKey] of [
    [" ", false],
    [" ", true],
    ["a", false],
  ] as const) {
    surface.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, shiftKey }));
  }
  expect(redirected).toEqual(["a"]);
});
