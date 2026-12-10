import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { ClipboardApiUnavailableError, writeTextToClipboard } from "./useCopyToClipboard";

function withoutAsyncClipboard() {
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  return {
    [Symbol.dispose]() {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    },
  };
}

describe("clipboard fallback selection", () => {
  it.each(["refused", "threw"] as const)(
    "restores native document endpoints when copy is %s",
    async (failure) => {
      await using screen = await render(
        <p>
          <span>first words</span>
          <span>last words</span>
        </p>,
        { router: false },
      );
      using _clipboard = withoutAsyncClipboard();
      const first = screen.container.querySelectorAll("span")[0]!.firstChild!;
      const last = screen.container.querySelectorAll("span")[1]!.firstChild!;
      const selection = document.getSelection()!;
      selection.setBaseAndExtent(last, 4, first, 2);
      using _cleanup = { [Symbol.dispose]: () => selection.removeAllRanges() };
      const selected = selection.toString();
      expect(selected).toBe("rst wordslast");
      using _exec = vi.spyOn(document, "execCommand").mockImplementation(() => {
        if (failure === "threw") throw new Error("Copy refused");
        return false;
      });
      await expect(writeTextToClipboard("new source")).rejects.toBeInstanceOf(
        ClipboardApiUnavailableError,
      );
      expect(selection.toString()).toBe(selected);
      expect([
        selection.anchorNode,
        selection.anchorOffset,
        selection.focusNode,
        selection.focusOffset,
      ]).toEqual([last, 4, first, 2]);
      expect(document.querySelector('textarea[aria-hidden="true"]')).toBeNull();
    },
  );

  it("copies with a focused input that does not support text selection", async () => {
    await using screen = await render(
      <input type="number" aria-label="Count" defaultValue="12" />,
      { router: false },
    );
    using _clipboard = withoutAsyncClipboard();
    await screen.getByRole("spinbutton", { name: "Count" }).click();
    const input = screen.container.querySelector("input")!;
    using _exec = vi.spyOn(document, "execCommand").mockReturnValue(true);
    await expect(writeTextToClipboard("12")).resolves.toBe(true);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("12");
  });
});
