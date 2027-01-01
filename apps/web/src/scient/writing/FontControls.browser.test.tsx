import "../../index.css";

import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";

import { OwnerWindowContext } from "~/lib/ownerWindow";

import { act, render } from "../../../test/render";
import { FontControls } from "./FontControls";

// Elements and events of a pop-out are not instances of this window's classes.
it("measures the selected text and steps its size in a thread pop-out", async () => {
  const popout = window.open("about:blank", "", "popup,width=480,height=320");
  if (popout === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popout.close() };
  const { body } = popout.document;
  body.innerHTML = '<p>Text <span style="font-size: 32px">large</span></p><div></div>';
  // A selection of the whole element is anchored in the element itself, not in its text.
  popout.getSelection()!.selectAllChildren(body.querySelector("span")!);
  const onSize = vi.fn();
  const onStep = vi.fn();
  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popout}>
        <FontControls
          family={null}
          size={null}
          disabled={false}
          onFamily={() => undefined}
          onSize={onSize}
          onStep={onStep}
        />
      </OwnerWindowContext>,
      body.querySelector("div")!,
    ),
    { router: false },
  );
  const field = body.querySelector<HTMLInputElement>("[data-font-size-input]")!;
  expect(field.value).toBe("24");

  await act(() => field.focus());
  const { KeyboardEvent } = popout as typeof window;
  await act(() => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
  });
  await act(() => field.blur());
  expect(onStep.mock.calls).toEqual([[1]]);
  expect(onSize).not.toHaveBeenCalled();
});
