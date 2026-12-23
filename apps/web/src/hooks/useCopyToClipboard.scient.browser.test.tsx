import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { writeTextToClipboard } from "./useCopyToClipboard";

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
