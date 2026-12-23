import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import { ToastProvider, toastManager } from "~/components/ui/toast";

import { offerLostImage } from "./lostImageToast";
import type { UploadedImagePlacement } from "./uploadedImagePlacement";

const MARKDOWN = "![plot](assets/plot.png)";

/** A placement whose document state the test sets; `inserted` counts what went in. */
function placement(state: { insertable: boolean; renderedOpen: boolean }) {
  const inserted: string[] = [];
  const value: UploadedImagePlacement = {
    markdown: MARKDOWN,
    canInsert: () => state.insertable,
    renderedOpen: () => state.renderedOpen,
    insert: () => {
      if (!state.insertable) return false;
      inserted.push(MARKDOWN);
      return true;
    },
  };
  return { value, inserted };
}

const passThrough = ((message: string) => message) as unknown as Parameters<
  typeof offerLostImage
>[1];

describe("the toast for an image that lost its place", () => {
  it("inserts it on Insert, without touching the clipboard", async () => {
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    using add = vi.spyOn(toastManager, "add");
    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
    const lost = placement({ insertable: true, renderedOpen: true });
    offerLostImage(lost.value, passThrough);
    await expect.element(page.getByText("Image uploaded but not placed")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy Markdown" })).toBeVisible();
    // The image is in no document yet: no timer takes the choice away.
    expect(add.mock.calls[0]?.[0]).toMatchObject({ timeout: 0 });
    await userEvent.click(page.getByRole("button", { name: "Insert" }));
    expect(lost.inserted).toEqual([MARKDOWN]);
    await expect
      .poll(() => document.body.textContent)
      .not.toContain("Image uploaded but not placed");
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps both choices while Rendered is hidden, and copies only on Copy Markdown", async () => {
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
    const state = { insertable: false, renderedOpen: true };
    const lost = placement(state);
    offerLostImage(lost.value, passThrough);
    await expect
      .element(
        page.getByText("Show rendered markdown first, then insert it, or copy its Markdown."),
      )
      .toBeVisible();
    // Insert does nothing yet: the toast stays, nothing changes and nothing is copied.
    await userEvent.click(page.getByRole("button", { name: "Insert" }));
    expect(lost.inserted).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    // Its document's Rendered view is gone: Copy Markdown is the one choice left.
    state.renderedOpen = false;
    await userEvent.click(page.getByRole("button", { name: "Insert" }));
    await expect
      .element(page.getByText("Copy its Markdown and paste it where the image belongs."))
      .toBeVisible();
    expect(page.getByRole("button", { name: "Insert" }).elements()).toHaveLength(0);
    expect(write).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Copy Markdown" }));
    await expect.element(page.getByText("Image Markdown copied")).toBeVisible();
    expect(write).toHaveBeenCalledExactlyOnceWith(MARKDOWN);
    expect(lost.inserted).toEqual([]);
  });

  it("offers only Copy Markdown when no Rendered view of the document is open", async () => {
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
    offerLostImage(placement({ insertable: false, renderedOpen: false }).value, passThrough);
    await expect.element(page.getByRole("button", { name: "Copy Markdown" })).toBeVisible();
    expect(page.getByRole("button", { name: "Insert" }).elements()).toHaveLength(0);
    expect(write).not.toHaveBeenCalled();
  });

  it("says so when the clipboard refuses", async () => {
    using _write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("Denied"));
    // The fallback copy is refused as well.
    using _command = vi.spyOn(document, "execCommand").mockReturnValue(false);
    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
    offerLostImage(placement({ insertable: false, renderedOpen: false }).value, passThrough);
    await userEvent.click(page.getByRole("button", { name: "Copy Markdown" }));
    await expect.element(page.getByText("Couldn't copy the image Markdown.")).toBeVisible();
    expect(page.getByText("Image Markdown copied").elements()).toHaveLength(0);
  });
});
