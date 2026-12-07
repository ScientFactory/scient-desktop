// One-line fields in a right-to-left interface: an address, a port or a path typed in Latin
// letters reads left to right ("http://host:3773/", not "/http://host:3773"), and the field still
// lines up with the interface on the right. Hebrew and empty fields keep the interface direction.
import { expect, it } from "vite-plus/test";

import "~/index.css";

it.each([
  ["rtl", "plaintext", "right"],
  ["ltr", "normal", "start"],
] as const)("lets a one-line field take its text's direction (%s)", (direction, bidi, align) => {
  document.documentElement.dir = direction;
  const input = document.createElement("input");
  input.value = "http://192.168.1.20:3773/";
  document.body.append(input);
  using _cleanup = {
    [Symbol.dispose]: () => {
      input.remove();
      document.documentElement.removeAttribute("dir");
    },
  };
  const style = getComputedStyle(input);
  expect([style.unicodeBidi, style.textAlign]).toEqual([bidi, align]);
});

it("leaves a field with its own direction alone", () => {
  document.documentElement.dir = "rtl";
  const input = document.createElement("input");
  input.dir = "ltr";
  document.body.append(input);
  using _cleanup = {
    [Symbol.dispose]: () => {
      input.remove();
      document.documentElement.removeAttribute("dir");
    },
  };
  expect(getComputedStyle(input).unicodeBidi).not.toBe("plaintext");
});
