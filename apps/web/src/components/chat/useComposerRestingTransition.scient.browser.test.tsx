// While the composer folds into its resting row, its footer is pinned to the end of the line,
// where the send controls sit: the right edge left to right, the left edge right to left.
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useComposerRestingTransition } from "./useComposerRestingTransition";

function Composer(props: { collapsed: boolean }) {
  const restingControlsRef = useRef<HTMLDivElement>(null);
  const ref = useComposerRestingTransition(
    props.collapsed,
    restingControlsRef,
    () => {},
    true,
    60_000,
  );
  return (
    <div ref={ref} style={{ position: "relative", width: 300 }}>
      <div data-chat-composer-surface="true">
        <div style={{ height: props.collapsed ? 24 : 96 }} />
        <div data-chat-composer-footer="true" style={{ width: 80 }}>
          footer
        </div>
      </div>
    </div>
  );
}

it.each([
  { dir: "ltr", edge: "right" },
  { dir: "rtl", edge: "left" },
] as const)("pins the folding footer to the end of the line ($dir)", async ({ dir, edge }) => {
  document.documentElement.dir = dir;
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  await using screen = await render(<Composer collapsed={false} />);
  await screen.rerender(<Composer collapsed />);

  const composer = screen.container.firstElementChild!.getBoundingClientRect();
  const footer = screen.container.querySelector("[data-chat-composer-footer]")!;
  await vi.waitFor(() => expect(getComputedStyle(footer).position).toBe("absolute"));
  const box = footer.getBoundingClientRect();
  const gapToEdge = edge === "right" ? composer.right - box.right : box.left - composer.left;
  expect(gapToEdge).toBe(1);
});
