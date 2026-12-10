import { DirectionProvider } from "@base-ui/react/direction-provider";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import "../../index.css";
import { render } from "../../../test/render";
import { ChatCanvas } from "./ChatCanvas";
import { useChatCanvas } from "./ChatCanvasContext";
import { createChatCanvasStore } from "./canvasStore";
function Probe({ _fixture }: { _fixture: _Fixture }) {
  const current = useChatCanvas();
  useLayoutEffect(() => {
    _fixture.publishCanvas(current);
  }, [_fixture, current]);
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
  const canvas = (_fixture: _Fixture, direction: "ltr" | "rtl") => (
    <DirectionProvider direction={direction}>
      <div style={{ display: "flex", width: 1200, height: 1000 }}>
        <ChatCanvas
          store={_fixture.store}
          rightPanelOpen={false}
          threadRef={null}
          preview={preview}
          composerOverlayElement={null}
          detailsCardTopInset={0}
        >
          <Probe _fixture={_fixture} />
        </ChatCanvas>
      </div>
    </DirectionProvider>
  );
  const layoutOf = (_fixture: _Fixture) =>
    JSON.stringify({ lane: _fixture.canvas?.lane, layout: _fixture.canvas?.layout });
  // As in the app, the document and Base UI's provider carry the same direction.
  const setDocumentDirection = (direction: "ltr" | "rtl") => {
    document.documentElement.dir = direction;
  };
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  const rendered = async (direction: "ltr" | "rtl") => {
    setDocumentDirection(direction);
    await using _fixture = _createFixture();
    await using _screen = await render(canvas(_fixture, direction));
    return layoutOf(_fixture);
  };
  const leftToRight = await rendered("ltr");
  const rightToLeft = await rendered("rtl");
  expect(rightToLeft).not.toBe(leftToRight);

  setDocumentDirection("ltr");
  await using _fixture = _createFixture();
  await using screen = await render(canvas(_fixture, "ltr"));
  setDocumentDirection("rtl");
  await screen.rerender(canvas(_fixture, "rtl"));
  await vi.waitFor(() => expect(layoutOf(_fixture)).toBe(rightToLeft));
});
// SCIENT-FORK:END

function _createFixture() {
  let _published_canvas = undefined! as ReturnType<typeof useChatCanvas>;
  const stack = new AsyncDisposableStack();
  const store = createChatCanvasStore();
  return {
    store,
    get canvas() {
      return _published_canvas;
    },
    publishCanvas(next: typeof _published_canvas) {
      _published_canvas = next;
    },
    stack,
    async [Symbol.asyncDispose]() {
      await stack.disposeAsync();
    },
  };
}

type _Fixture = ReturnType<typeof _createFixture>;
