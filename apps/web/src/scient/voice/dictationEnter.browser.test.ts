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

it.each([
  ["#own", true],
  ["#page", true],
  // A focused control keeps Enter, also one beside the field.
  ["#own-button", false],
  ["#button", false],
  ["#link", false],
  ["#other", false],
])("takes Enter from %s: %s", (selector, taken) => {
  using view = build(PAGE);
  expect(dictationTakesEnter(view.find(selector), view.find("#field"))).toBe(taken);
});

it("leaves Enter to an open dialog, unless the field is in it", () => {
  using view = build(`${PAGE}<div role="dialog">Open<form id="inside"></form></div>`);
  expect(dictationTakesEnter(document.body, view.find("#field"))).toBe(false);
  expect(dictationTakesEnter(document.body, view.find("#inside"))).toBe(true);
});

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
