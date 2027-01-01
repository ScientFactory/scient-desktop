import type { EditorView } from "@tiptap/pm/view";
import { expect, it } from "vite-plus/test";
import { navigateToEquation } from "./latexEquationReferences";

function listingOnPage(environment: string) {
  const element = document.createElement("div");
  element.className = "scient-latex-simple-preview";
  element.dataset.environment = environment;
  document.body.append(element);
  return { element, [Symbol.dispose]: () => element.remove() };
}

it.each(["lstlisting", "minted", "lstinputlisting"])(
  "a listing reference reaches the %s it names",
  (environment) => {
    using listing = listingOnPage(environment);
    const view = { nodeDOM: () => listing.element } as unknown as EditorView;
    navigateToEquation(view, { position: 0, row: 0, number: "1", kind: "listing" });
    expect(listing.element.hasAttribute("data-reference-highlight")).toBe(true);
  },
);

it("a listing reference reaches the included listing it names", () => {
  using listing = listingOnPage("lstinputlisting");
  const view = { nodeDOM: () => listing.element } as unknown as EditorView;
  navigateToEquation(view, { position: 0, row: 0, number: "1", kind: "listing" });
  expect(listing.element.hasAttribute("data-reference-highlight")).toBe(true);
});
