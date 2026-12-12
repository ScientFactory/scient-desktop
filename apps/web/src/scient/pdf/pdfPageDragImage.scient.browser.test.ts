// The count shown while several PDF pages are dragged is interface text, in the interface language.
import { expect, it, vi } from "vite-plus/test";

import { startPdfPageDragFollow } from "./pdfPageDragImage";

// Shows which text went through the interface catalog.
vi.mock("~/i18n/messages", () => ({ m: (message: string) => `[catalog] ${message}` }));

it("names the dragged page count through the interface catalog", async () => {
  const canvases = [document.createElement("canvas"), document.createElement("canvas")];
  for (const canvas of canvases) document.body.append(canvas);
  // A drag end removes the cards that follow the pointer.
  using _drag = {
    [Symbol.dispose]: () => {
      document.dispatchEvent(new DragEvent("dragend"));
      for (const canvas of canvases) canvas.remove();
    },
  };
  startPdfPageDragFollow({
    transfer: new DataTransfer(),
    canvases,
    count: 2,
    pointer: { x: 10, y: 10 },
  });
  await vi.waitFor(() =>
    expect(document.querySelector(".scient-pdf-page-drag-count")?.textContent).toMatch(
      /^\[catalog\] /,
    ),
  );
});
