import { act, render } from "../../test/render";
import { createRef } from "react";

import { expect, it, vi } from "vite-plus/test";
import { CommandPaletteContent } from "./CommandPaletteContent";

it("keeps autofocus and delivers Enter to the caller's input ownership guard after remount", async () => {
  const ref = createRef<HTMLInputElement>();
  const submit = vi.fn();
  const palette = (key: string) => (
    <CommandPaletteContent
      key={key}
      inputProps={{ ref, placeholder: "Project path" }}
      containerProps={{
        onKeyDownCapture: (event) => {
          if (event.target !== ref.current || event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          submit();
        },
      }}
    >
      {null}
    </CommandPaletteContent>
  );
  // Both mounts share an input owner outside the router.
  await using screen = await render(palette("first"), { router: false });
  async function pressEnter() {
    const input = screen.container.querySelector("input")!;
    expect(ref.current).toBe(input);
    await expect.poll(() => document.activeElement).toBe(input);
    await act(() =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    );
  }
  await pressEnter();
  await screen.rerender(palette("replacement"));
  await pressEnter();
  expect(submit).toHaveBeenCalledTimes(2);
  await screen.rerender(null);
  expect(ref.current).toBeNull();
});
