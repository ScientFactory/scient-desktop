import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";
import { Switch } from "./switch";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

/** Where the thumb sits in its track: the side it touches, or "outside". */
function thumbSide(testId: string) {
  const track = document.querySelector(`[data-testid="${testId}"]`)!;
  const box = track.getBoundingClientRect();
  const thumb = track.querySelector('[data-slot="switch-thumb"]')!.getBoundingClientRect();
  if (thumb.left < box.left - 0.5 || thumb.right > box.right + 0.5) return "outside";
  return thumb.left - box.left < box.right - thumb.right ? "left" : "right";
}

// The thumb starts on the reading side and slides toward the other one when checked.
it.each([
  ["ltr", "left", "right"],
  ["rtl", "right", "left"],
] as const)("in a %s interface, the thumb moves from %s to %s", async (direction, off, on) => {
  using _direction = interfaceDirection(direction);
  await using _screen = await render(
    <>
      <Switch data-testid="off" checked={false} />
      <Switch data-testid="on" checked />
    </>,
  );
  expect([thumbSide("off"), thumbSide("on")]).toEqual([off, on]);
});
