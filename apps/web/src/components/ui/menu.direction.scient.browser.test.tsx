import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "./menu";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

/** Where a switch item's thumb sits in its track: the side it touches, or "outside". */
function thumbSide(testId: string) {
  const track = document.querySelector(`[data-testid="${testId}"]`)!.lastElementChild!;
  const box = track.getBoundingClientRect();
  const thumb = track.firstElementChild!.getBoundingClientRect();
  if (thumb.left < box.left - 0.5 || thumb.right > box.right + 0.5) return "outside";
  return thumb.left - box.left < box.right - thumb.right ? "left" : "right";
}

// The menu's switch starts on the reading side and slides toward the other one when checked.
it.each([
  ["ltr", "left", "right"],
  ["rtl", "right", "left"],
] as const)("in a %s interface, a menu switch moves from %s to %s", async (direction, off, on) => {
  using _direction = interfaceDirection(direction);
  await using _screen = await render(
    <Menu open>
      <MenuTrigger>Options</MenuTrigger>
      <MenuPopup>
        <MenuCheckboxItem data-testid="off" variant="switch" checked={false}>
          Wrap lines
        </MenuCheckboxItem>
        <MenuCheckboxItem data-testid="on" variant="switch" checked>
          Show hidden files
        </MenuCheckboxItem>
      </MenuPopup>
    </Menu>,
  );
  await expect.poll(() => [thumbSide("off"), thumbSide("on")]).toEqual([off, on]);
});
