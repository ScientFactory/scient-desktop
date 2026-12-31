import { expect, it } from "vite-plus/test";

import { dictationTakesEnter, isEditingElsewhere } from "./dictationEnter";

function build(html: string) {
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = html;
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  return { find, [Symbol.dispose]: () => root.remove() };
}

const PAGE = `
  <form id="field"><textarea id="own"></textarea><button id="own-button">x</button></form>
  <p id="page">text</p><input id="other"><button id="button">x</button><a id="link" href="#">x</a>`;

const DIALOG = '<div role="dialog">Open<form id="inside"></form></div>';

it.each([
  ["#own", "#field", "", true],
  ["#page", "#field", "", true],
  // A focused control keeps Enter, also one beside the field.
  ["#own-button", "#field", "", false],
  ["#button", "#field", "", false],
  ["#link", "#field", "", false],
  ["#other", "#field", "", false],
  // A dialog keeps Enter unless it contains the recording field.
  ["body", "#field", DIALOG, false],
  ["body", "#inside", DIALOG, true],
] as const)(
  "takes Enter from %s for %s with overlay '%s': %s",
  (selector, field, overlay, taken) => {
    using view = build(PAGE + overlay);
    const target = selector === "body" ? document.body : view.find(selector);
    expect(dictationTakesEnter(target, view.find(field))).toBe(taken);
  },
);

it("knows when the person types in another editor", () => {
  using view = build(PAGE);
  const own = view.find("#own");
  own.focus();
  expect(isEditingElsewhere(own)).toBe(false);
  view.find("#button").focus();
  expect(isEditingElsewhere(own)).toBe(false);
  view.find("#other").focus();
  expect(isEditingElsewhere(own)).toBe(true);
});
