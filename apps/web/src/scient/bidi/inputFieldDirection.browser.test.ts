// Text fields in a right-to-left interface: an address, a port, a path or a command typed in Latin
// letters reads left to right ("http://host:3773/", not "/http://host:3773"), and the field still
// lines up with the interface on the right. Hebrew and empty fields keep the interface direction.
import { expect, it } from "vite-plus/test";

import "~/index.css";

it.each([
  ["input", "rtl", "plaintext", "right"],
  ["input", "ltr", "normal", "start"],
  ["textarea", "rtl", "plaintext", "right"],
  ["textarea", "ltr", "normal", "start"],
] as const)("lets a %s take its text's direction (%s)", (tag, direction, bidi, align) => {
  document.documentElement.dir = direction;
  const field = document.createElement(tag);
  field.value = "http://192.168.1.20:3773/";
  document.body.append(field);
  using _cleanup = {
    [Symbol.dispose]: () => {
      field.remove();
      document.documentElement.removeAttribute("dir");
    },
  };
  const style = getComputedStyle(field);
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
