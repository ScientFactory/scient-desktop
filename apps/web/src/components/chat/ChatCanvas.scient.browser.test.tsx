import { DirectionProvider } from "@base-ui/react/direction-provider";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import "../../index.css";
import { render } from "../../../test/render";
import { ChatCanvas } from "./ChatCanvas";
import { useChatCanvas } from "./ChatCanvasContext";
import { createChatCanvasStore } from "./canvasStore";

function createFixture() {
  let canvas: ReturnType<typeof useChatCanvas> = null;
  return {
    store: createChatCanvasStore(),
    get canvas() {
      return canvas;
    },
    publish(next: ReturnType<typeof useChatCanvas>) {
      canvas = next;
    },
  };
}

type Fixture = ReturnType<typeof createFixture>;

function Probe({ fixture }: { fixture: Fixture }) {
  const current = useChatCanvas();
  useLayoutEffect(() => {
    fixture.publish(current);
  }, [fixture, current]);
  return null;
}
// SCIENT-FORK:START — the chat lane's padding is logical, so right to left it is measured at the
// start edge too; a physical read gave 0 and widened the lane beside a floating preview.
it.each(["ltr", "rtl"] as const)("measures the chat lane's start padding (%s)", async (dir) => {
  const store = createChatCanvasStore();
  await using _screen = await render(
    <div dir={dir} style={{ display: "flex", width: 1800, height: 1000 }}>
      <ChatCanvas
        store={store}
        rightPanelOpen={false}
        threadRef={null}
        preview={null}
        composerOverlayElement={null}
        detailsCardTopInset={0}
      >
        {null}
      </ChatCanvas>
    </div>,
  );
  const lanePadding = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.75;
  await vi.waitFor(() => {
    expect(store.getState().measurements.padding).toBeGreaterThanOrEqual(lanePadding);
  });
});
// SCIENT-FORK:END

// SCIENT-FORK:START — a language switch lays the canvas out again at once, with nothing else
// changed: the chat lane makes room for the floating preview on the mirrored side.
it("lays the canvas out again when the interface direction changes", async () => {
  const preview = {
    key: "browser:one",
    width: 240,
    source: { width: 240, height: 365 },
    position: { x: 100, y: 12 },
  };
  // Narrow enough that the chat lane must make room for the preview: a wide canvas keeps chat
  // centered beside it in both directions.
  const canvas = (fixture: Fixture, direction: "ltr" | "rtl") => (
    <DirectionProvider direction={direction}>
      <div style={{ display: "flex", width: 1200, height: 1000 }}>
        <ChatCanvas
          store={fixture.store}
          rightPanelOpen={false}
          threadRef={null}
          preview={preview}
          composerOverlayElement={null}
          detailsCardTopInset={0}
        >
          <Probe fixture={fixture} />
        </ChatCanvas>
      </div>
    </DirectionProvider>
  );
  const layoutOf = (fixture: Fixture) =>
    JSON.stringify({ lane: fixture.canvas?.lane, layout: fixture.canvas?.layout });
  // As in the app, the document and Base UI's provider carry the same direction.
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  const reference = createFixture();
  document.documentElement.dir = "rtl";
  let rightToLeft: string;
  {
    await using _screen = await render(canvas(reference, "rtl"));
    rightToLeft = layoutOf(reference);
  }

  const fixture = createFixture();
  document.documentElement.dir = "ltr";
  await using screen = await render(canvas(fixture, "ltr"));
  expect(rightToLeft).not.toBe(layoutOf(fixture));
  document.documentElement.dir = "rtl";
  await screen.rerender(canvas(fixture, "rtl"));
  await vi.waitFor(() => expect(layoutOf(fixture)).toBe(rightToLeft));
});
// SCIENT-FORK:END
