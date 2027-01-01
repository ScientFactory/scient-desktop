import { expect, it, vi } from "vite-plus/test";
import "../../index.css";
import { render } from "../../../test/render";
import { ChatCanvas } from "./ChatCanvas";
import { createChatCanvasStore } from "./canvasStore";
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
